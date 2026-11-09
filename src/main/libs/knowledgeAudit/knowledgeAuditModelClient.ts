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
  KNOWLEDGE_AUDIT_MODEL_CONCURRENCY,
  type KnowledgeJudgeRecommendation,
  KnowledgeJudgeRecommendation as Recommendation,
  type KnowledgeRelationType,
  KnowledgeRelationType as Relation,
} from '../../../shared/knowledgeAudit/constants';
import { mapLimit } from './concurrency';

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

/** 单组（一对事实）判决请求的输出上限。 */
const SINGLE_JUDGE_MAX_TOKENS = 512;
/** 批量判决请求的输出上限（一次最多 MAX_JUDGE_BATCH_PAIRS 组）。 */
const BATCH_JUDGE_MAX_TOKENS = 2_048;
/** 批量请求一次最多包含的事实对数量。 */
const MAX_JUDGE_BATCH_PAIRS = 5;
/** 批量请求用户消息的累计字符上限（超出即切到下一批）。 */
const MAX_JUDGE_BATCH_INPUT_CHARS = 12_000;

const LOG_TAG = '[KnowledgeAuditModel]';

// ---------------------------------------------------------------------------
// 系统提示词（中文、精简，要求只输出一个 JSON 对象）
// ---------------------------------------------------------------------------

/** 关系判定要点（单组与批量共用）。 */
const JUDGE_CRITERIA = '判定要点：取值或极性冲突且范围与时间重叠判 contradicts；新文档是旧知识的版本演进判 supersedes；同一事实判 same_fact；佐证或补充判 supports/complements；仅主题相关判 related；范围、时间或证据不足判 uncertain。';

const MODEL_JUDGE_SYSTEM_PROMPT = [
  '你是企业知识库上传前的知识关系判定器。输入是两条来自不同文档的结构化事实，各含文件名、主语、谓词、取值、适用范围、生效时间与证据摘录。',
  '只输出一个 JSON 对象，除该对象外不得输出任何文字、解释或 Markdown 代码块。',
  `键必须精确为：relation_type（${MODEL_RELATION_TYPES.join('/')} 之一）、confidence（0 到 1 的小数）、scope_overlap（布尔值，适用范围是否重叠）、time_overlap（${MODEL_TIME_OVERLAPS.join('/')}，生效时间是否重叠或无法判断）、reason（一句话中文说明）、recommended_action（${MODEL_RECOMMENDED_ACTIONS.join('/')} 之一）。`,
  JUDGE_CRITERIA,
  '禁止编造证据中没有的信息；证据不足时下调 confidence。',
].join('\n');

/** 用户消息收尾指令。 */
const JUDGE_USER_TAIL = '请判断两条知识的关系，只输出 JSON 对象。';

/** 批量判决系统提示词：一次判断多组事实，按组序号回收结果。 */
const MODEL_JUDGE_BATCH_SYSTEM_PROMPT = [
  '你是企业知识库上传前的知识关系判定器。输入是若干组事实（每组两条，来自不同文档，各含文件名、主语、谓词、取值、适用范围、生效时间与证据摘录），每组前带组序号。',
  '只输出一个 JSON 对象，除该对象外不得输出任何文字、解释或 Markdown 代码块。',
  `键必须精确为 results：数组，每组恰好一个元素，元素含 index（该组序号，整数）、relation_type（${MODEL_RELATION_TYPES.join('/')} 之一）、confidence（0 到 1 的小数）、scope_overlap（布尔值）、time_overlap（${MODEL_TIME_OVERLAPS.join('/')}）、reason（一句话中文说明）、recommended_action（${MODEL_RECOMMENDED_ACTIONS.join('/')} 之一）。`,
  JUDGE_CRITERIA,
  '禁止编造证据中没有的信息；证据不足时下调 confidence。',
].join('\n');

/** 批量判决用户消息收尾指令。 */
const JUDGE_BATCH_USER_TAIL = '请逐组判断每组两条知识的关系，只输出包含 results 的 JSON 对象。';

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

/** 批量判决响应：results 里的 index 标识对应哪一组。 */
const MODEL_JUDGE_BATCH_RESPONSE_SCHEMA = z.object({
  results: z
    .array(
      z.object({
        index: z.number(),
        relation_type: z.enum(MODEL_RELATION_TYPES),
        confidence: z.number().min(0).max(1),
        scope_overlap: z.boolean(),
        time_overlap: z.enum(MODEL_TIME_OVERLAPS),
        reason: z.string(),
        recommended_action: z.enum(MODEL_RECOMMENDED_ACTIONS).default(Recommendation.RequestConfirmation),
      }),
    )
    .default([]),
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
 * 容错解析批量判决响应为按下标对齐的结果数组：合法的 index 写回，缺失、越界或
 * 重复的 index 一律保留 null（由调用方降级到规则结果）。纯函数，便于测试。
 */
export function parseModelJudgeBatchResponse(
  rawText: string,
  expected: number,
): Array<ModelJudgeVerdict | null> {
  const verdicts: Array<ModelJudgeVerdict | null> = new Array(expected).fill(null);
  const extracted = extractFirstJsonObject(rawText);
  if (extracted === null) return verdicts;
  const parsed = MODEL_JUDGE_BATCH_RESPONSE_SCHEMA.safeParse(extracted);
  if (!parsed.success) return verdicts;
  for (const item of parsed.data.results) {
    if (!Number.isInteger(item.index) || item.index < 0 || item.index >= expected) continue;
    if (verdicts[item.index] !== null) continue; // 重复 index 只取第一条。
    verdicts[item.index] = {
      relationType: item.relation_type,
      confidence: item.confidence,
      scopeOverlap: item.scope_overlap,
      timeOverlap: item.time_overlap,
      reason: item.reason,
      recommendation: item.recommended_action,
    };
  }
  return verdicts;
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

/** 单次请求结果：拿到模型输出正文 / 不可重试失败 / 可重试失败（超时、网络错误）。 */
type AttemptResult =
  | { kind: 'content'; text: string }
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
    const text = await this.requestCompletion(
      MODEL_JUDGE_SYSTEM_PROMPT,
      buildUserMessage(input),
      SINGLE_JUDGE_MAX_TOKENS,
    );
    if (text === null) return null;
    const verdict = parseModelJudgeResponse(text);
    if (!verdict) {
      console.warn(`${LOG_TAG} unparsable model response`);
    }
    return verdict;
  }

  /**
   * 批量判定多对知识的关系：按事实对数量与字符预算分组，组间按受限并发发出，
   * 结果与输入同序同长。任何一组拿不到可解析结论时该项为 null，由调用方保留
   * 规则结果（§18 诚实降级）。单对输入直接走 judgeRelation，避免额外开销。
   */
  async judgeRelations(inputs: ModelJudgeInput[]): Promise<Array<ModelJudgeVerdict | null>> {
    if (inputs.length === 0) return [];
    if (inputs.length === 1) return [await this.judgeRelation(inputs[0])];

    const groups = groupJudgeInputs(inputs);
    const verdicts: Array<ModelJudgeVerdict | null> = new Array(inputs.length).fill(null);
    let startIndex = 0;
    const jobs = groups.map((group) => {
      const start = startIndex;
      startIndex += group.length;
      return { startIndex: start, inputs: group };
    });
    await mapLimit(jobs, KNOWLEDGE_AUDIT_MODEL_CONCURRENCY, async (job) => {
      const batchVerdicts = await this.judgeGroup(job.inputs);
      batchVerdicts.forEach((verdict, index) => {
        verdicts[job.startIndex + index] = verdict;
      });
    });
    return verdicts;
  }

  /** 判定一组事实（一次请求）；拿不到可解析结论时返回与 inputs 等长的 null 数组。 */
  private async judgeGroup(inputs: ModelJudgeInput[]): Promise<Array<ModelJudgeVerdict | null>> {
    const text = await this.requestCompletion(
      MODEL_JUDGE_BATCH_SYSTEM_PROMPT,
      buildBatchUserMessage(inputs),
      BATCH_JUDGE_MAX_TOKENS,
    );
    if (text === null) return new Array<ModelJudgeVerdict | null>(inputs.length).fill(null);
    const verdicts = parseModelJudgeBatchResponse(text, inputs.length);
    const resolved = verdicts.filter((verdict) => verdict !== null).length;
    if (resolved < inputs.length) {
      console.warn(`${LOG_TAG} batch judge resolved ${resolved}/${inputs.length} pairs`);
    }
    return verdicts;
  }

  /** 发一次 chat/completions 请求并返回模型输出正文；失败（含重试耗尽）返回 null。 */
  private async requestCompletion(
    system: string,
    user: string,
    maxTokens: number,
  ): Promise<string | null> {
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
      max_tokens: maxTokens,
      // 关思考：只要一个精简的 JSON（同 directCoworkClassify 纪律，
      // 认不出该字段的网关会静默忽略）。
      enable_thinking: false,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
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
      if (result.kind === 'content') return result.text;
      if (result.kind === 'fatal') return null;
    }
    console.warn(`${LOG_TAG} request failed after ${maxAttempts} attempts (timeout or network error)`);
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
      return { kind: 'content', text: extractModelContentText(rawText) };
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

/** 一组（一对事实）的正文块：新知识与已有知识两条（不带组序号）。 */
function formatJudgePair(input: ModelJudgeInput): string {
  return [
    formatJudgeSide('新知识', input.left),
    formatJudgeSide('已有知识', input.right),
  ].join('\n\n');
}

/**
 * 构造批量判决用户消息：每组带 `【组 i】` 序号（i 从 0 起，与响应的 index 对应），
 * 组间空行分隔。总长受分组预算约束（见 groupJudgeInputs）。
 */
function buildBatchUserMessage(inputs: ModelJudgeInput[]): string {
  const parts = inputs.map((input, index) => `【组 ${index}】\n${formatJudgePair(input)}`);
  parts.push(JUDGE_BATCH_USER_TAIL);
  return parts.join('\n\n');
}

/**
 * 把事实对按数量与字符预算分组：单组至多 MAX_JUDGE_BATCH_PAIRS 对，累计字符
 * 超过 MAX_JUDGE_BATCH_INPUT_CHARS 即切下一组。单对超长时它独占一组（由消息
 * 构造侧的证据截断兜底），不会把别的对挤出去。
 */
function groupJudgeInputs(inputs: ModelJudgeInput[]): ModelJudgeInput[][] {
  const groups: ModelJudgeInput[][] = [];
  let current: ModelJudgeInput[] = [];
  let currentChars = 0;
  for (const input of inputs) {
    const chars = formatJudgePair(input).length;
    if (
      current.length > 0
      && (current.length >= MAX_JUDGE_BATCH_PAIRS
        || currentChars + chars > MAX_JUDGE_BATCH_INPUT_CHARS)
    ) {
      groups.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(input);
    currentChars += chars;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}
