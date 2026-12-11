/**
 * 要求台账守卫核心（P2.0a/2.0b，纯函数可单测）。
 *
 * 信任模型：before_tool_call hook 的 ctx.sessionKey / ctx.workspaceDir 来自网关
 * 可信上下文（非模型参数）。本核心决定：
 *  - requirements_* 工具：缺失身份 → block（fail-closed）；模型自填 sessionKey/cwd
 *    与可信上下文不一致 → block（伪造）；一致或缺省 → 覆写注入可信身份（mutate）。
 *  - exec 解析 office 源文件：仅审计（monitor-only），硬拦截待 extractionIntent
 *    信号接线后另行反例验证（规划 v2 §2.0a，不提前宣称硬约束）。
 * 审计落 <cwd>/.office-requirements/guard-audit.jsonl，供绕过监测器消费。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface GuardToolEvent {
  toolName: string;
  params?: { arguments?: Record<string, unknown>; command?: unknown; cmd?: unknown };
}

export interface GuardCtx {
  sessionKey?: string;
  workspaceDir?: string;
  skillCommand?: { skillName?: string };
}

export interface GuardAuditEntry {
  at: number;
  kind: 'requirements' | 'exec-office-parse';
  toolName: string;
  sessionKey?: string;
  cwd?: string;
  taskId?: string;
  taskExists?: boolean;
  decision: 'allow' | 'mutate' | 'block';
  reason?: string;
}

export interface GuardDecision {
  action: 'allow' | 'mutate' | 'block';
  params?: GuardToolEvent['params'];
  blockReason?: string;
  audit?: GuardAuditEntry;
}

export const REQUIREMENTS_TOOL_PREFIX = 'requirements_';

/** office 源文件解析命令启发式（monitor 口径；误报由人工复核，不自动处罚）。 */
export const OFFICE_SOURCE_PARSE_RE =
  /(zipfile|pymupdf|fitz|pdfplumber|pypdf|jszip|python-docx|docx2txt|unzip)[\s\S]{0,200}?\.(docx|pdf)|\.(docx|pdf)[\s\S]{0,120}?(zipfile|pymupdf|fitz|pdfplumber|pypdf|jszip)/i;

export function commandOf(params: GuardToolEvent['params']): string {
  const raw = params?.command ?? params?.cmd;
  return typeof raw === 'string' ? raw : '';
}

export function taskExistsIn(cwd: string): boolean {
  try {
    const root = path.join(cwd, '.office-requirements');
    return fs.readdirSync(root).some(name =>
      /^req-[0-9a-f]{8}$/.test(name) && fs.existsSync(path.join(root, name, 'current.json')));
  } catch {
    return false;
  }
}

export function decideGuard(event: GuardToolEvent, ctx: GuardCtx): GuardDecision {
  const args = (event.params?.arguments ?? {}) as Record<string, unknown>;
  if (event.toolName.startsWith(REQUIREMENTS_TOOL_PREFIX)) {
    if (!ctx.sessionKey || !ctx.workspaceDir) {
      return {
        action: 'block',
        blockReason: 'requirements tools require a trusted session identity (missing sessionKey/workspaceDir in hook context)',
        audit: { at: Date.now(), kind: 'requirements', toolName: event.toolName, decision: 'block', reason: 'missing-identity' },
      };
    }
    const claimedKey = typeof args.sessionKey === 'string' ? args.sessionKey : undefined;
    const claimedCwd = typeof args.cwd === 'string' ? args.cwd : undefined;
    if (claimedKey && claimedKey !== ctx.sessionKey) {
      return {
        action: 'block',
        blockReason: 'model-supplied sessionKey does not match the trusted session identity',
        audit: { at: Date.now(), kind: 'requirements', toolName: event.toolName, sessionKey: ctx.sessionKey, cwd: ctx.workspaceDir, decision: 'block', reason: 'forged-sessionKey' },
      };
    }
    if (claimedCwd && path.resolve(claimedCwd) !== path.resolve(ctx.workspaceDir)) {
      return {
        action: 'block',
        blockReason: 'model-supplied cwd does not match the trusted session working directory',
        audit: { at: Date.now(), kind: 'requirements', toolName: event.toolName, sessionKey: ctx.sessionKey, cwd: ctx.workspaceDir, decision: 'block', reason: 'forged-cwd' },
      };
    }
    return {
      action: 'mutate',
      params: { ...event.params, arguments: { ...args, sessionKey: ctx.sessionKey, cwd: ctx.workspaceDir } },
      audit: {
        at: Date.now(), kind: 'requirements', toolName: event.toolName,
        sessionKey: ctx.sessionKey, cwd: ctx.workspaceDir,
        taskId: typeof args.taskId === 'string' ? args.taskId : undefined,
        decision: 'mutate',
      },
    };
  }
  if (event.toolName === 'exec') {
    const command = commandOf(event.params);
    if (OFFICE_SOURCE_PARSE_RE.test(command)) {
      return {
        action: 'allow', // monitor-only：硬拦截待 extractionIntent 信号（规划 v2）
        audit: {
          at: Date.now(), kind: 'exec-office-parse', toolName: event.toolName,
          sessionKey: ctx.sessionKey, cwd: ctx.workspaceDir,
          taskExists: ctx.workspaceDir ? taskExistsIn(ctx.workspaceDir) : undefined,
          decision: 'allow',
        },
      };
    }
  }
  return { action: 'allow' };
}

export function appendAudit(cwd: string | undefined, entry: GuardAuditEntry): void {
  // ctx 可能缺 workspaceDir：落全局 fallback 审计，保证"hook 是否触发"可观测
  const targets = cwd ? [path.join(cwd, '.office-requirements')] : [];
  targets.push(path.join(os.tmpdir(), 'requirements-guard-audit'));
  for (const dir of targets) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'guard-audit.jsonl'), `${JSON.stringify(entry)}\n`);
    } catch {
      // 审计失败不阻断工具调用（监测补偿控制，非安全关键）
    }
  }
}