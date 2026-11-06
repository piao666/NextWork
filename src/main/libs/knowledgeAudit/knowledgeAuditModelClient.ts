/**
 * 模型结构化裁决客户端（开发方案 §10.4/§14.7）。
 *
 * 入云前本地知识审计的第二意见来源：把一对结构化事实（含证据摘录、文件名、
 * 生效时间，绝不发送整篇文档）交给 NextWork 已配置的模型，要求其只输出
 * 一个 JSON 对象，映射为 ModelJudgeVerdict。
 *
 * 复用约定：
 * - 模型配置由外部注入（getModelConfig），本文件不解析任何配置；
 * - apiKey 为空 = 走本地 token 代理，不发送 Authorization 头
 *   （同 directCoworkClassify 的 token-proxy 调用纪律）；
 * - 请求体带 enable_thinking: false、temperature: 0、stream: false；
 * - 超时/网络错误按 maxRetries 重试；HTTP >= 400 不重试；
 * - 任何失败（配置缺失、超时、HTTP 错误、非 JSON、校验不过）返回 null，
 *   永不 reject，由调用方降级到规则裁决；
 * - 日志只输出短原因与状态码，绝不记录 apiKey 或证据正文。
 */

import { z } from 'zod';

import {
  type KnowledgeJudgeRecommendation,
  KnowledgeJudgeRecommendation as Recommendation,
  type KnowledgeRelationType,
  KnowledgeRelationType as Relation,
} from '../../../shared/knowledgeAudit/constants';

// ---------------------------------------------------------------------------
// 公开类型（契约签名，勿改）
// ---------------------------------------------------------------------------

export interface KnowledgeAuditModelConfig {
  /** OpenAI 兼容基址（已含 /v1 或由实现归一化）。 */
  baseUrl: string;
  /** 空 = 走本地 token 代理（不发送 Authorization 头）。 */
  apiKey: string;
  model: string;
}

export interface ModelJudgeSide {
  fileName: string;
  subject: string;
  predicate: string;
  value: string;
  scope?: string[];
  effectiveFrom?: string;
  effectiveTo?: string;
  /** 原文证据片段（每条 ≤300 字符，最多 3 条）。 */
  evidenceTexts: string[];
}

export interface ModelJudgeInput {
  left: ModelJudgeSide;
  right: ModelJudgeSide;
}

export interface ModelJudgeVerdict {
  relationType: KnowledgeRelationType;
  confidence: number;
  scopeOverlap: boolean;
  timeOverlap: TimeOverlapAnswer;
  reason: string;
  recommendation: KnowledgeJudgeRecommendation;
}

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** time_overlap 模型输出的三值枚举（yes/no/uncertain）。 */
const TimeOverlapAnswer = {
  Yes: 'yes',
  No: 'no',
  Uncertain: 'uncertain',
} as const;
type TimeOverlapAnswer = (typeof TimeOverlapAnswer)[keyof typeof TimeOverlapAnswer];

/** 模型 relation_type 合法值（取自共享常量成员，禁止裸字面量）。 */
const MODEL_RELATION_TYPES = [
  Relation.SameFact,
  Relation.Supports,
  Relation.Complements,
  Relation.Related,
  Relation.Contradicts,
  Relation.Supersedes,
  Relation.Uncertain,
] as const;

/** 模型 recommended_action 合法值。 */
const MODEL_RECOMMENDED_ACTIONS = [
  Recommendation.None,
  Recommendation.RequestConfirmation,
  Recommendation.SuggestSupersedes,
] as const;

/** 模型 time_overlap 合法值。 */
const MODEL_TIME_OVERLAPS = [
  TimeOverlapAnswer.Yes,
  TimeOverlapAnswer.No,
  TimeOverlapAnswer.Uncertain,
] as const;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 1;

/** 用户消息总长度上限（超出时截断，开发方案 §10.4：绝不发送整篇文档）。 */
const MAX_USER_MESSAGE_CHARS = 6_000;
/** 单侧证据条数上限。 */
const MAX_EVIDENCE_TEXTS = 3;
/** 单条证据字符上限。 */
const MAX_EVIDENCE_TEXT_CHARS = 300;

const LOG_TAG = '[KnowledgeAuditModel]';

// ---------------------------------------------------------------------------
// 系统提示词（中文、精简，要求只输出一个 JSON 对象）
// ---------------------------------------------------------------------------

const MODEL_JUDGE_SYSTEM_PROMPT = [
  '你是企业知识库上传前的知识关系判定器。输入是两条来自不同文档的结构化事实，各含文件名、主语、谓词、取值、适用范围、生效时间与证据摘录。',
  '只输出一个 JSON 对象，除该对象外不得输出任何文字、解释或 Markdown 代码块。',
  `键必须精确为：relation_type（${MODEL_RELATION_TYPES.join('/')} 之一）、confidence（0 到 1 的小数）、scope_overlap（布尔值，适用范围是否重叠）、time_overlap（${MODEL_TIME_OVERLAPS.join('/')}，生效时间是否重叠或无法判断）、reason（一句话中文说明）、recommended_action（${MODEL_RECOMMENDED_ACTIONS.join('/')} 之一）。`,
  '判定要点：取值或极性冲突且范围与时间重叠判 contradicts；新文档是旧知识的版本演进判 supersedes；同一事实判 same_fact；佐证或补充判 supports/complements；仅主题相关判 related；范围、时间或证据不足判 uncertain。',
  '禁止编造证据中没有的信息；证据不足时下调 confidence。',
].join('\n');

/** 用户消息收尾指令。 */
const JUDGE_USER_TAIL = '请判断两条知识的关系，只输出 JSON 对象。';

// ---------------------------------------------------------------------------
// 响应解析（纯函数）
// ---------------------------------------------------------------------------

const MODEL_JUDGE_RESPONSE_SCHEMA = z.object({
  relation_type: z.enum(MODEL_RELATION_TYPES),
  confidence: z.number().min(0).max(1),
  scope_overlap: z.boolean(),
  time_overlap: z.enum(MODEL_TIME_OVERLAPS),
  reason: z.string(),
  // 缺省时按“需要用户确认”处理（宁停勿错）。
  recommended_action: z.enum(MODEL_RECOMMENDED_ACTIONS).default(Recommendation.RequestConfirmation),
});

/**
 * 容错解析：提取首个 JSON 对象并校验；任何失败返回 null（纯函数，便于测试）。
 *
 * 容忍 ```json 围栏与前置思考文本（首个 `{` 起做括号配平，镜像
 * directCoworkClassify 的 extractFirstJsonObject 思路）；提取出的片段
 * JSON.parse 失败、zod 校验不过（枚举值非法、confidence 越界等）一律 null。
 */
export function parseModelJudgeResponse(rawText: string): ModelJudgeVerdict | null {
  const extracted = extractFirstJsonObject(rawText);
  if (extracted === null) return null;
  const parsed = MODEL_JUDGE_RESPONSE_SCHEMA.safeParse(extracted);
  if (!parsed.success) return null;
  const data = parsed.data;
  return {
    relationType: data.relation_type,
    confidence: data.confidence,
    scopeOverlap: data.scope_overlap,
    timeOverlap: data.time_overlap,
    reason: data.reason,
    recommendation: data.recommended_action,
  };
}

/**
 * 首个配平 JSON 对象提取（字符串感知的括号计数）。
 * 无 `{`、未闭合、或片段 JSON.parse 失败 → null。
 */
function extractFirstJsonObject(text: string): unknown | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 客户端
// ---------------------------------------------------------------------------

/** 单次请求结果：成功 / 不可重试失败 / 可重试失败（超时、网络错误）。 */
type AttemptResult =
  | { kind: 'verdict'; verdict: ModelJudgeVerdict }
  | { kind: 'fatal' }
  | { kind: 'retryable' };

export class KnowledgeAuditModelClient {
  private readonly getModelConfig: () =>
    | KnowledgeAuditModelConfig
    | null
    | Promise<KnowledgeAuditModelConfig | null>;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(deps: {
    getModelConfig: () => KnowledgeAuditModelConfig | null | Promise<KnowledgeAuditModelConfig | null>;
    fetchFn?: typeof fetch;
    /** default 10_000 */
    timeoutMs?: number;
    /** default 1（仅超时/网络错误重试，HTTP 4xx 不重试） */
    maxRetries?: number;
  }) {
    this.getModelConfig = deps.getModelConfig;
    this.fetchFn = deps.fetchFn ?? fetch;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = Math.max(0, deps.maxRetries ?? DEFAULT_MAX_RETRIES);
  }

  /**
   * 判定一对知识的关系。配置缺失、超时重试耗尽、HTTP >= 400、
   * 响应不可解析或校验失败 → null；永不 reject。
   */
  async judgeRelation(input: ModelJudgeInput): Promise<ModelJudgeVerdict | null> {
    let config: KnowledgeAuditModelConfig | null;
    try {
      config = await this.getModelConfig();
    } catch (err) {
      console.warn(`${LOG_TAG} getModelConfig failed`, err);
      return null;
    }
    if (!config) return null;

    const url = buildChatCompletionsUrl(config.baseUrl);
    const body = JSON.stringify({
      model: config.model,
      stream: false,
      temperature: 0,
      max_tokens: 512,
      // 关思考：只要一个 ~100 token 的 JSON（同 directCoworkClassify 纪律，
      // 认不出该字段的网关会静默忽略）。
      enable_thinking: false,
      messages: [
        { role: 'system', content: MODEL_JUDGE_SYSTEM_PROMPT },
        { role: 'user', content: buildUserMessage(input) },
      ],
    });
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    // 空 apiKey = 本地 token 代理：不发送 Authorization 头。
    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }

    const maxAttempts = 1 + this.maxRetries;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const result = await this.attemptRequest(url, headers, body, attempt);
      if (result.kind === 'verdict') return result.verdict;
      if (result.kind === 'fatal') return null;
    }
    console.warn(`${LOG_TAG} judge failed after ${maxAttempts} attempts (timeout or network error)`);
    return null;
  }

  private async attemptRequest(
    url: string,
    headers: Record<string, string>,
    body: string,
    attempt: number,
  ): Promise<AttemptResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      if (!response.ok || response.status >= 400) {
        // HTTP 错误（含 4xx/5xx）不重试。
        console.warn(`${LOG_TAG} HTTP ${response.status} on attempt ${attempt}, no retry`);
        return { kind: 'fatal' };
      }
      const rawText = await response.text();
      const verdict = parseModelJudgeResponse(extractModelContentText(rawText));
      if (!verdict) {
        console.warn(`${LOG_TAG} unparsable model response on attempt ${attempt}`);
        return { kind: 'fatal' };
      }
      return { kind: 'verdict', verdict };
    } catch (err) {
      // 超时 / 网络错误 → 可重试；只记录错误名，不记录请求体。
      const name = (err as { name?: string })?.name ?? 'unknown';
      console.warn(`${LOG_TAG} request error (${name}) on attempt ${attempt}`);
      return { kind: 'retryable' };
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------------------------------------------------------------------------
// URL 归一化与消息构造（本地助手，不 import im/）
// ---------------------------------------------------------------------------

/**
 * OpenAI 兼容 chat/completions URL 归一化（镜像
 * imChatHandler.buildOpenAICompatibleChatCompletionsUrl 的通用分支）：
 * 去尾部斜杠；已以 /chat/completions 结尾则原样；以 /v1 结尾则补
 * /chat/completions；否则补 /v1/chat/completions。
 */
function buildChatCompletionsUrl(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, '');
  if (!normalized) return '/v1/chat/completions';
  if (normalized.endsWith('/chat/completions')) return normalized;
  if (normalized.endsWith('/v1')) return `${normalized}/chat/completions`;
  return `${normalized}/v1/chat/completions`;
}

/**
 * 从 chat/completions 响应正文中取出模型输出文本。
 * 标准信封（choices[0].message.content）优先；content 为空时退回
 * reasoning_content；正文不是信封 JSON 时按模型输出原文处理
 * （便于测试与非标准网关）。取不到时返回原文，交由上层容错解析。
 */
function extractModelContentText(rawResponseText: string): string {
  try {
    const envelope = JSON.parse(rawResponseText) as {
      choices?: Array<{
        message?: {
          content?: unknown;
          reasoning_content?: unknown;
        };
      }>;
    };
    const message = envelope?.choices?.[0]?.message;
    if (typeof message?.content === 'string' && message.content.length > 0) {
      return message.content;
    }
    if (
      typeof message?.content !== 'string'
      && typeof message?.reasoning_content === 'string'
      && message.reasoning_content.length > 0
    ) {
      return message.reasoning_content;
    }
  } catch {
    // 非 JSON 信封 → 原文即模型输出
  }
  return rawResponseText;
}

/**
 * 构造用户消息：只含两条事实、证据摘录、文件名与生效时间
 * （§10.4：绝不发送整篇文档）。证据先按“每条 ≤300 字符、最多 3 条”截断，
 * 总长超过 6000 字符时再硬截断（截掉的必然是证据等尾部内容）。
 */
function buildUserMessage(input: ModelJudgeInput): string {
  const message = [
    formatJudgeSide('新知识', input.left),
    formatJudgeSide('已有知识', input.right),
    JUDGE_USER_TAIL,
  ].join('\n\n');
  if (message.length <= MAX_USER_MESSAGE_CHARS) return message;
  return message.slice(0, MAX_USER_MESSAGE_CHARS);
}

function formatJudgeSide(label: string, side: ModelJudgeSide): string {
  const lines: string[] = [];
  lines.push(`【${label}】`);
  lines.push(`文件名：${side.fileName}`);
  lines.push(`事实：${side.subject} 的 ${side.predicate} 为 ${side.value}`);
  if (side.scope && side.scope.length > 0) {
    lines.push(`适用范围：${side.scope.join('、')}`);
  }
  const effective = [side.effectiveFrom, side.effectiveTo].filter(
    (part): part is string => typeof part === 'string' && part.length > 0,
  );
  if (effective.length > 0) {
    lines.push(`生效时间：${effective.join(' 至 ')}`);
  }
  const evidence = side.evidenceTexts
    .slice(0, MAX_EVIDENCE_TEXTS)
    .map((text) => `- ${text.slice(0, MAX_EVIDENCE_TEXT_CHARS)}`);
  if (evidence.length > 0) {
    lines.push(`证据摘录：\n${evidence.join('\n')}`);
  }
  return lines.join('\n');
}
