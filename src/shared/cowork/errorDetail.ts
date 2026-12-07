import { replaceOpenClawBrandText } from '../branding/openClawBrandText';

/**
 * Where the failing model comes from in LobsterAI terms, so users can tell at
 * a glance whether an error concerns the LobsterAI plan, a vendor coding plan
 * they configured, or their own custom provider.
 */
export const CoworkErrorModelSource = {
  LobsterAIPlan: 'lobsterai-plan',
  CodingPlan: 'coding-plan',
  CustomProvider: 'custom-provider',
  BuiltinOAuth: 'builtin-oauth',
  BuiltinProvider: 'builtin-provider',
} as const;
export type CoworkErrorModelSource = typeof CoworkErrorModelSource[keyof typeof CoworkErrorModelSource];

const COWORK_ERROR_MODEL_SOURCE_VALUES = new Set<string>(Object.values(CoworkErrorModelSource));

export function isCoworkErrorModelSource(value: unknown): value is CoworkErrorModelSource {
  return typeof value === 'string' && COWORK_ERROR_MODEL_SOURCE_VALUES.has(value);
}

/**
 * Technical detail of an underlying provider/API error, preserved alongside the
 * normalized user-facing error copy so the UI can offer a "technical details"
 * disclosure without weakening the friendly primary message.
 *
 * Every preview field originates from OpenClaw's redacted observation pipeline
 * (rawErrorPreview ≤ 400 chars, providerErrorMessagePreview ≤ 200 chars, with
 * API keys / cookies / request ids already redacted). Never place unredacted
 * provider payloads in this structure.
 */
export interface CoworkErrorDetail {
  /** Runtime error message before LobsterAI i18n normalization. */
  rawErrorMessage?: string;
  provider?: string;
  model?: string;
  /** LobsterAI-side classification of where the failing model comes from. */
  modelSource?: CoworkErrorModelSource;
  /** User-visible provider name from Settings (e.g. a custom provider's displayName). */
  providerDisplayName?: string;
  httpCode?: string;
  providerErrorType?: string;
  providerErrorMessagePreview?: string;
  rawErrorPreview?: string;
  failoverReason?: string;
  providerRuntimeFailureKind?: string;
  /**
   * Engine-side admission that a failed attempt produced no classifiable raw
   * error at all ("missing"). Only that value exists: when raw text existed but
   * parsed into nothing, the engine already reports
   * `providerRuntimeFailureKind: "unclassified"` instead. Content-free by
   * design — the lifecycle event must never carry raw provider text
   * (SECRET_CANARY suppression), so this marker carries the *shape* of the
   * blind spot, not its content.
   */
  unclassifiedRawError?: string;
  /** Model stop reason reported with the failure, e.g. `length` at the output limit. */
  stopReason?: string;
}

const COWORK_ERROR_DETAIL_METADATA_KEYS = [
  'provider',
  'model',
  'httpCode',
  'providerErrorType',
  'providerErrorMessagePreview',
  'rawErrorPreview',
  'failoverReason',
  'providerRuntimeFailureKind',
  'unclassifiedRawError',
  'stopReason',
] as const;

type CoworkErrorDetailMetadataKey = typeof COWORK_ERROR_DETAIL_METADATA_KEYS[number];

export type CoworkErrorDetailSourceMetadata = Partial<
  Record<CoworkErrorDetailMetadataKey, string | undefined>
>;

const normalizeField = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

/**
 * Builds the persisted error detail, or undefined when it would carry no
 * information beyond the user-facing message (so metadata stays lean and the
 * UI only offers the disclosure when there is something extra to show).
 */
export function buildCoworkErrorDetail(input: {
  rawErrorMessage?: string;
  displayMessage?: string;
  metadata?: CoworkErrorDetailSourceMetadata;
  modelSource?: CoworkErrorModelSource;
  providerDisplayName?: string;
}): CoworkErrorDetail | undefined {
  const detail: CoworkErrorDetail = {};

  for (const key of COWORK_ERROR_DETAIL_METADATA_KEYS) {
    const value = normalizeField(input.metadata?.[key]);
    if (value) detail[key] = value;
  }

  if (input.modelSource && isCoworkErrorModelSource(input.modelSource)) {
    detail.modelSource = input.modelSource;
  }
  const providerDisplayName = normalizeField(input.providerDisplayName);
  if (providerDisplayName) {
    detail.providerDisplayName = providerDisplayName;
  }

  const rawErrorMessage = normalizeField(input.rawErrorMessage);
  const displayMessage = normalizeField(input.displayMessage);
  if (rawErrorMessage && rawErrorMessage !== displayMessage) {
    detail.rawErrorMessage = rawErrorMessage;
  }

  return Object.keys(detail).length > 0 ? detail : undefined;
}

const COWORK_ERROR_DETAIL_DISPLAY_ORDER: Array<keyof CoworkErrorDetail> = [
  'provider',
  'providerDisplayName',
  'model',
  'modelSource',
  'httpCode',
  'providerErrorType',
  'failoverReason',
  'providerRuntimeFailureKind',
  'unclassifiedRawError',
  'stopReason',
  'providerErrorMessagePreview',
  'rawErrorMessage',
  'rawErrorPreview',
];

const USER_VISIBLE_ERROR_DETAIL_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\blobsterai-server\b/gi, 'konikoni-server'],
  [/\blobsterai-plan\b/gi, 'konikoni-plan'],
  [/\bnextwork\b/gi, 'KoniKoni'],
  // 连写与带空格的两种写法都算（\s* 兼容 `LobsterAI` / `Lobster AI`）。
  [/\blobster\s*ai\b/gi, 'KoniKoni'],
  // 引擎名同上，兼收 `open claw` 这种带空格写法；连写交给 branding 那套。
  [/\bopen\s*claw\b/gi, 'KoniKoni'],
];

/**
 * 用户可见的错误文案里不允许出现内部品牌名 —— OpenClaw（引擎名）与 LobsterAI
 * （旧产品名），大小写都不行，它们会出现在 errorDetail 的原文、引擎直接落下的
 * 错误消息、技术详情里。
 *
 * OpenClaw 那半复用 branding 的统一改写（大小写不敏感、按子串匹配，见
 * `shared/branding/openClawBrandText`），免得两套规则打架。
 */
export const sanitizeCoworkErrorBrandText = (value: string): string => (
  replaceOpenClawBrandText(
    USER_VISIBLE_ERROR_DETAIL_REPLACEMENTS.reduce(
      (result, [pattern, replacement]) => result.replace(pattern, replacement),
      value,
    ),
  )
);

/**
 * 枚举型字段值的中文说法（模型来源、失败原因、错误类型这几行）。
 * 键统一按小写比对；命中即整值替换。
 */
const COWORK_ERROR_DETAIL_VALUE_ZH: Record<string, string> = {
  // modelSource
  'lobsterai-plan': '平台模型',
  'nextwork-plan': '平台模型',
  'konikoni-plan': '平台模型',
  'coding-plan': 'Coding Plan',
  'custom-provider': '自建服务商',
  'builtin-oauth': '内置登录',
  'builtin-provider': '内置服务商',
  // providerErrorType
  rate_limit_error: '频率限制错误',
  invalid_request_error: '请求不合法',
  authentication_error: '鉴权失败',
  permission_error: '无访问权限',
  not_found_error: '对象不存在',
  api_error: '服务端错误',
  overloaded_error: '服务过载',
  context_length_exceeded: '上下文超长',
  // OpenAI 的 `insufficient_quota` 是 **HTTP 429**（上游渠道这一档的请求额度超了），
  // 不是账户没钱 —— 别跟着字面译成「额度不足」，那会和主文案（限流）说两句话。
  // 2026-10-19 翻案，详见 coworkErrorClassify 里那条 OpenAI 429 规则的注释。
  insufficient_quota: '请求额度超限',
  // failoverReason / providerRuntimeFailureKind
  timeout: '超时',
  'rate-limit': '触发频率限制',
  'rate_limit': '触发频率限制',
  'server-error': '服务端错误',
  'auth-error': '鉴权失败',
  'network-error': '网络错误',
  'invalid-request': '请求不合法',
  // providerRuntimeFailureKind 的「有原文但认不出」那一档：引擎原样报
  // "unclassified"。译成一句能读懂的说明，别让英文枚举裸奔在技术详情里。
  unclassified: '未能归类（原文已按安全策略抑制，见引擎日志）',
  // unclassifiedRawError（引擎 2026-11-07 新增标记）：失败根本没留下原始错误
  // 文本（诊断包 d55f55f6 的形态——errorDetail 只有 provider/model 两行）。
  // 这不是原因，是引擎明说「这单我认不出来」——照实说，别猜。
  missing: '无原始错误文本（引擎未能归类）',
  // 「模型不可用」在详情里不是个合格的说法 —— 用户要的是动作。统一到模型选择器
  // 下面那句 agentModelInvalidHint（同一个模型问题，界面上只有一种说法，
  // 2026-09-24 用户要求）。
  'model-unavailable': '当前模型已不可用，请重新选择',
};

/**
 * 英文错误描述里的常见短语 —— 详情是中文界面的一部分，报错原文也要能读懂。
 * 长短语在前，避免被更短的规则先吃掉。只换描述性短语，模型名/HTTP 码/
 * 服务商标识这类技术标识原样保留。
 */
const COWORK_ERROR_DETAIL_TEXT_ZH: Array<[RegExp, string]> = [
  // 同 COWORK_ERROR_DETAIL_VALUE_ZH 里的 'model-unavailable'：详情里出现「模型
  // 不可用」这几个字的地方一律给完整说法，冒号后仍保留服务商/模型标识
  //（`原始错误: 当前模型已不可用，请重新选择: nextwork-server/qwen3.6-flash`）。
  [/\bmodel not allowed\b/gi, '当前模型已不可用，请重新选择'],
  [/\bmodel not found\b/gi, '模型不存在'],
  [/\bno such model\b/gi, '模型不存在'],
  [/\brate limit exceeded\b/gi, '触发频率限制'],
  [/\brate_?limit\b/gi, '频率限制'],
  [/\btoo many requests\b/gi, '请求过于频繁'],
  [/\bcontext length exceeded\b/gi, '上下文超长'],
  [/\bmaximum context length\b/gi, '上下文长度上限'],
  // 同 COWORK_ERROR_DETAIL_VALUE_ZH 的 insufficient_quota：这是 429 语义，不是欠费。
  [/\binsufficient quota\b/gi, '请求额度超限'],
  [/\bquota exceeded\b/gi, '额度已用尽'],
  [/\binvalid api key\b/gi, 'API 密钥无效'],
  [/\bunauthorized\b/gi, '未授权'],
  [/\bforbidden\b/gi, '无访问权限'],
  [/\bauthentication failed\b/gi, '鉴权失败'],
  [/\binternal server error\b/gi, '服务端内部错误'],
  [/\bbad gateway\b/gi, '网关错误'],
  [/\bservice unavailable\b/gi, '服务不可用'],
  [/\bgateway timeout\b/gi, '网关超时'],
  [/\bupstream error\b/gi, '上游服务错误'],
  [/\bupstream\b/gi, '上游'],
  [/\brequest failed\b/gi, '请求失败'],
  [/\brequest timeout\b/gi, '请求超时'],
  [/\btimed out\b/gi, '超时'],
  [/\btimeout\b/gi, '超时'],
  [/\bconnection refused\b/gi, '连接被拒绝'],
  [/\bconnection reset\b/gi, '连接被重置'],
  [/\bnetwork error\b/gi, '网络错误'],
  [/\bfetch failed\b/gi, '网络请求失败'],
];

const localizeErrorDetailValue = (value: string): string => {
  const enumLabel = COWORK_ERROR_DETAIL_VALUE_ZH[value.trim().toLowerCase()];
  if (enumLabel) return enumLabel;
  return COWORK_ERROR_DETAIL_TEXT_ZH.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    value,
  );
};

/** 同上，供错误条那一行技术摘要（`模型 | 错误描述`）复用。 */
export function localizeCoworkErrorDetailValue(value: string): string {
  return localizeErrorDetailValue(sanitizeCoworkErrorBrandText(value));
}

/**
 * 技术详情的字段标签：详情是摊给用户看的（「技术详情」展开区、错误条副标题），
 * 字段名与描述性文案都走中文；模型名、HTTP 状态码、服务商标识这类技术标识保留
 * 原样 —— 那是排查时要复制走的东西。
 */
const COWORK_ERROR_DETAIL_LABELS: Record<keyof CoworkErrorDetail, string> = {
  provider: '服务商',
  providerDisplayName: '服务商名称',
  model: '模型',
  modelSource: '模型来源',
  httpCode: 'HTTP 状态码',
  providerErrorType: '错误类型',
  failoverReason: '失败原因',
  providerRuntimeFailureKind: '运行时失败类型',
  unclassifiedRawError: '失败原因识别',
  providerErrorMessagePreview: '服务端返回',
  rawErrorMessage: '原始错误',
  rawErrorPreview: '原始错误预览',
  stopReason: '停止原因',
};

/**
 * Multi-line `key: value` text for the technical-details disclosure and its
 * copy action. Values are already redacted upstream; this is display-only
 * formatting.
 */
export function formatCoworkErrorDetailText(detail: CoworkErrorDetail): string {
  const lines: string[] = [];
  for (const key of COWORK_ERROR_DETAIL_DISPLAY_ORDER) {
    const value = normalizeField(detail[key]);
    if (value) {
      lines.push(
        `${COWORK_ERROR_DETAIL_LABELS[key]}: ${localizeErrorDetailValue(sanitizeCoworkErrorBrandText(value))}`,
      );
    }
  }
  return lines.join('\n');
}

/**
 * 兜底详情文本：消息只带原始错误文本、没有结构化 errorDetail 时用它。
 * 「技术详情」这个入口点开必须有东西可看 —— 否则就是个点开没反应的摆设。
 */
export function formatCoworkRawErrorDetailText(rawError: string | undefined): string {
  const value = normalizeField(rawError);
  if (!value) return '';
  return `${COWORK_ERROR_DETAIL_LABELS.rawErrorMessage}: ${
    localizeErrorDetailValue(sanitizeCoworkErrorBrandText(value))
  }`;
}

export function parseCoworkErrorDetail(value: unknown): CoworkErrorDetail | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const detail: CoworkErrorDetail = {};
  for (const key of COWORK_ERROR_DETAIL_DISPLAY_ORDER) {
    const raw = record[key];
    if (typeof raw !== 'string') continue;
    if (key === 'modelSource') {
      const normalized = normalizeField(raw);
      if (normalized && isCoworkErrorModelSource(normalized)) detail.modelSource = normalized;
      continue;
    }
    const normalized = normalizeField(raw);
    if (normalized) detail[key as Exclude<keyof CoworkErrorDetail, 'modelSource'>] = normalized;
  }
  return Object.keys(detail).length > 0 ? detail : null;
}
