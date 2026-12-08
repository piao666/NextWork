/**
 * show_widget 出图委派的主进程装配：把 WidgetRenderService 接上真实依赖
 * （会话库、模型调用、设计规范文本）。纯逻辑与回落/计数规则见
 * libs/agentEngine/widgetRenderRouting.ts 与 widgetRenderService.ts。
 */

import fs from 'fs';
import path from 'path';

import { createDistillationModelClient } from './agentDistillation/modelClient';
import {
  buildWidgetRenderSystemPrompt,
  buildWidgetRenderSystemPromptFromGuidelines,
  matchVisualizationGuideIds,
  resolveWidgetThinkingPolicy,
  widgetRenderNeedsThinking,
} from './libs/agentEngine/turnCapabilityPrompt';
import { buildWidgetGuidelines, type ModuleCache } from './libs/agentEngine/widgetGuidelines';
import { parseWidgetModule } from './libs/agentEngine/widgetRenderRouting';
import type { WidgetRenderGenerate } from './libs/agentEngine/widgetRenderService';
import { WidgetRenderService } from './libs/agentEngine/widgetRenderService';
import { resolveCoworkSessionIdByOpenClawSessionKey } from './libs/openclawLocalSessionResolver';

/**
 * 出图输出上限（含思考 token）。2026-11-20 实测：flash 开思考画 Transformer 全架构，
 * 16384 被思考全部用完、SVG 没写完就截断（finish_reason=length，三次都是）。
 * 抬到 32768（网关实测 max_tokens=32768 正常返回，见 openclawConfigSync 的
 * OPENCLAW_LOBSTERAI_COMPLETIONS_DEFAULT_MAX_TOKENS）。模型自己声明了更小的
 * maxTokens 时以模型为准。
 */
const WIDGET_RENDER_MAX_OUTPUT_TOKENS = 32_768;
/**
 * 单个模型的出图超时。16384 token 开思考实测约 100 秒，翻倍到 32768 预计 3–4 分钟，
 * 给 300 秒。必须同时传给模型客户端（timeoutMs）——客户端自己默认 120 秒，之前只在
 * 服务层设了 140 秒没传进去，回落的 qwen 每次 120 秒就被内层掐断。
 * 两个模型加起来要小于插件回调超时（openclawConfigSync 的
 * WIDGET_RENDER_BRIDGE_TIMEOUT_MS = 660 秒）。
 */
export const WIDGET_RENDER_ATTEMPT_TIMEOUT_MS = 300_000;
/**
 * 开思考那一轮的超时。2026-11-22 实测 28 次成功的开思考出图里 90% 在 150 秒内完成，
 * 而截断的 5 次都是 166 秒以上才报错。
 *
 * 2026-12-07 由 150 秒放宽到 300 秒：诊断包 319ae601 里首次出图开思考在 150 秒被中止，
 * 关思考重试才成功；到点即中止会把本能在 150–300 秒内画完的图提前掐掉，所以改为
 * 与不开思考的单次上限一致。超过 300 秒仍未出图时，仍按原逻辑同模型关思考重试。
 * 非流式请求拿不到「思考 token 已超 N」的中途信号，只能靠超时止损。
 */
export const WIDGET_RENDER_THINKING_ATTEMPT_TIMEOUT_MS = 300_000;
/**
 * 一次出图（全部候选 + 几何修复）的总时限。2026-11-26 诊断包 d7c2e1c6：退款流程图一次出图
 * 走了 645 秒（flash 开思考 150 + qwen 开思考 150 + qwen 关思考 285 + 修复 60），离插件回调
 * 上限 660 秒只差 15 秒，用户以为卡死。6 分钟够 flash 开思考 150 秒 + 关思考重来 + 修复，
 * 再给回落模型留一次机会；到点 block，让主模型如实告诉用户。
 */
export const WIDGET_RENDER_BUDGET_MS = 360_000;
const VISUALIZATION_GUIDE_SKILL_ID = 'visualization-guide';
/** 出图思考策略开关：`structure-off` = 架构 / 流程图也关思考；不设或其他值 = 现状。 */
const WIDGET_THINKING_POLICY_ENV = 'NEXTWORK_WIDGET_THINKING_POLICY';
/** 出图配色的兜底策略：`unify` = 按规范统一改色（旧行为，灰度回退用）；不设 = 只补缺失。 */
const WIDGET_COLOR_MODE_ENV = 'NEXTWORK_WIDGET_COLOR_MODE';
/** 出图思考档位，见 createGenerate 里的说明。 */
const WIDGET_RENDER_REASONING_EFFORT = 'low' as const;

type SqlDatabase = {
  prepare: (sql: string) => { get: (...params: unknown[]) => unknown };
};

export type WidgetRenderRuntimeDeps = {
  getDatabase: () => SqlDatabase;
  /** 本轮原模型：活动 turn 的模型 → 会话手选 → agent 默认。 */
  getFallbackModel: (sessionId: string) => string | null;
  /** 技能目录候选（userData/SKILLs、应用内置 SKILLs），按顺序找 visualization-guide。 */
  getSkillsRoots: () => string[];
  /**
   * 规范目录候选（`resources/widget-guidelines`），按顺序找 `_core.md`。
   * 缺省时退回旧的 visualization-guide 全文 + 常驻设计规范。
   */
  getGuidelinesRoots?: () => string[];
  log?: (message: string) => void;
};

const readVisualizationGuide = (roots: string[]): string | null => {
  for (const root of roots) {
    try {
      const text = fs.readFileSync(path.join(root, VISUALIZATION_GUIDE_SKILL_ID, 'SKILL.md'), 'utf8');
      if (text.trim()) return text;
    } catch {
      // 该根目录没有这个技能，试下一个。
    }
  }
  return null;
};

/** 找到第一个含 `_core.md` 的规范目录（2026-12-03：规范正文改用 resources/widget-guidelines）。 */
const resolveGuidelinesDir = (roots: string[] | undefined): string | null => {
  for (const root of roots ?? []) {
    try {
      if (fs.statSync(path.join(root, '_core.md')).isFile()) return root;
    } catch {
      // 该目录没有规范文件，试下一个。
    }
  }
  return null;
};

const createGenerate = (): WidgetRenderGenerate => {
  const client = createDistillationModelClient(() => undefined);
  return async ({ modelRef, system, input, signal, thinking }) => client({
    system,
    input,
    signal,
    selectedModel: modelRef,
    maxOutputTokens: WIDGET_RENDER_MAX_OUTPUT_TOKENS,
    outputTokenCeiling: WIDGET_RENDER_MAX_OUTPUT_TOKENS,
    timeoutMs: WIDGET_RENDER_ATTEMPT_TIMEOUT_MS,
    // 结构图（架构 / 流程 / 状态机）要开思考：设计规范要求先逐个列出节点坐标、再核对
    // 每条线的端点，关了思考复杂图的连线接不上（见 requestPolicy.modelRequestThinking）。
    // 纯数据图只套坐标，关思考（见 widgetRenderNeedsThinking）。
    enableThinking: thinking,
    // 开思考时必须给档位：不给时 deepseek-v4 按默认强度思考、吃满 32768 token，单张图
    // 76–200 秒、约五分之一被截断（2026-11-21 实测 14 张）。low 先算坐标够用；
    // 剩下的「端点差几像素」由 widgetConnectorSnap 程序修正。
    ...(thinking ? { reasoningEffort: WIDGET_RENDER_REASONING_EFFORT } : {}),
  });
};

export const createWidgetRenderRuntime = (deps: WidgetRenderRuntimeDeps): WidgetRenderService => {
  let cachedGuide: string | null | undefined;
  const cachedSystemPrompts = new Map<string, string>();
  const guidelineCache: ModuleCache = new Map();
  let guidelinesDir: string | null | undefined;
  const resolveDir = (): string | null => {
    if (guidelinesDir === undefined) guidelinesDir = resolveGuidelinesDir(deps.getGuidelinesRoots?.());
    return guidelinesDir;
  };
  return new WidgetRenderService({
    generate: createGenerate(),
    resolveSession: (sessionKey) => {
      const db = deps.getDatabase();
      const sessionId = resolveCoworkSessionIdByOpenClawSessionKey(db as never, sessionKey);
      if (!sessionId) return null;
      const row = db
        .prepare(
          "SELECT id FROM cowork_messages WHERE session_id = ? AND type = 'user' "
          + 'ORDER BY created_at DESC, sequence DESC LIMIT 1',
        )
        .get(sessionId) as { id?: string } | undefined;
      return { sessionId, userMessageId: row?.id ?? null };
    },
    getFallbackModel: deps.getFallbackModel,
    // 每次出图现读环境变量：A/B 实验切换开关只需重启应用，不用重新打包。
    shouldThink: hint => widgetRenderNeedsThinking(
      hint,
      resolveWidgetThinkingPolicy(process.env[WIDGET_THINKING_POLICY_ENV]),
    ),
    getSystemPrompt: (hint) => {
      // 2026-12-03：优先用 resources/widget-guidelines 的模块化规范（_core + 本图型模块）。
      // 每张图按「模块: …」行取一份，同一模块共用缓存。
      const moduleKey = `m:${parseWidgetModule(hint ?? '') ?? 'none'}`;
      const cachedModulePrompt = cachedSystemPrompts.get(moduleKey);
      if (cachedModulePrompt) return cachedModulePrompt;
      const dir = resolveDir();
      if (dir) {
        const { text, modules, missing } = buildWidgetGuidelines({
          dir,
          module: parseWidgetModule(hint ?? ''),
          cache: guidelineCache,
        });
        if (missing.length) {
          deps.log?.(`[WidgetRender] guideline modules missing under ${dir}: ${missing.join(', ')}`);
        }
        const prompt = buildWidgetRenderSystemPromptFromGuidelines(text, hint);
        deps.log?.(`[WidgetRender] system prompt from guidelines (${modules.join('+')}, ${prompt.length} chars).`);
        cachedSystemPrompts.set(moduleKey, prompt);
        return prompt;
      }
      // 规范目录不在（老安装包 / 开发环境），退回原来的 visualization-guide 全文。
      // 同一图型共用一份 system prompt：技能文件只读一次，章节按图型挑一次。
      const key = matchVisualizationGuideIds(hint).join(',') || 'base';
      const cached = cachedSystemPrompts.get(key);
      if (cached) return cached;
      if (cachedGuide == null) {
        cachedGuide = readVisualizationGuide(deps.getSkillsRoots());
      }
      const prompt = buildWidgetRenderSystemPrompt(cachedGuide, hint);
      if (cachedGuide) cachedSystemPrompts.set(key, prompt);
      return prompt;
    },
    log: deps.log ?? ((message) => console.log(message)),
    attemptTimeoutMs: WIDGET_RENDER_ATTEMPT_TIMEOUT_MS,
    thinkingAttemptTimeoutMs: WIDGET_RENDER_THINKING_ATTEMPT_TIMEOUT_MS,
    renderBudgetMs: WIDGET_RENDER_BUDGET_MS,
    // 2026-12-03：色板改由 resources/widget-guidelines 的规范交给模型，默认只补缺失颜色、
    // 不覆盖模型按色卡写的配色。灰度回退：NEXTWORK_WIDGET_COLOR_MODE=unify。
    unifyColorsByDefault: process.env[WIDGET_COLOR_MODE_ENV]?.trim().toLowerCase() === 'unify',
  });
};
