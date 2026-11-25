/**
 * 事实取值的可比性判定（冲突检测的精度闸门）。
 *
 * 背景：冲突检测先把两篇文档中 subject + predicate 完全相同的事实配成对，
 * 再由裁决器比较取值。旧实现把「取值字符串不相等」直接当成冲突，导致
 * OCR/错别字、版本号、文档日期、配置路径、自由文本描述都被误报成冲突。
 *
 * 本模块只回答两个问题，不做最终关系判定：
 * - 两个取值是否**可比较**（同一类型、同一单位族、同一粒度）；
 * - 两个取值是否**等价**（归一化后相同，或仅错别字/分隔符级差异）。
 *
 * 规则裁决器据此把「不可比」降级为互补/相关，把「等价」归为同一事实，
 * 从源头减少误报。纯函数，便于单测。
 */

import type { LocalKnowledgeClaim } from '../../../shared/knowledgeAudit/constants';

// ---------------------------------------------------------------------------
// 单位归一化（开发方案 §10.2）
// ---------------------------------------------------------------------------

export interface NormalizedValue {
  normalized: number;
  unit: string;
}

const TIME_UNIT_TO_MS: Record<string, number> = {
  毫秒: 1,
  微秒: 0.001,
  秒: 1000,
  分钟: 60_000,
  小时: 3_600_000,
  天: 86_400_000,
  周: 604_800_000,
  月: 2_592_000_000,
  年: 31_536_000_000,
};

const COUNT_UNITS = new Set(['个', '次', '条', '台', '张', '页', '份', '人']);

const STORAGE_UNIT_TO_BYTES: Record<string, number> = {
  GB: 1024 ** 3,
  MB: 1024 ** 2,
  KB: 1024,
  kB: 1024,
};

/** 数值 + 单位归一化；无法归一化时原样返回。 */
export function normalizeClaimValue(value: number, unit?: string): NormalizedValue {
  if (!unit) return { normalized: value, unit: 'count' };
  if (TIME_UNIT_TO_MS[unit] !== undefined) {
    return { normalized: value * TIME_UNIT_TO_MS[unit], unit: 'ms' };
  }
  if (STORAGE_UNIT_TO_BYTES[unit] !== undefined) {
    return { normalized: value * STORAGE_UNIT_TO_BYTES[unit], unit: 'bytes' };
  }
  if (COUNT_UNITS.has(unit)) {
    return { normalized: value, unit: 'count' };
  }
  if (unit === '万') return { normalized: value * 10_000, unit: 'count' };
  if (unit === '亿') return { normalized: value * 100_000_000, unit: 'count' };
  if (unit === '元') return { normalized: value, unit: 'money' };
  return { normalized: value, unit };
}

// ---------------------------------------------------------------------------
// 文本归一化
// ---------------------------------------------------------------------------

/** 全角/排版字符 → ASCII，小写，压缩空白。 */
export function normalizeClaimText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/＞/g, '>')
    .replace(/＜/g, '<')
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/【|】/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .trim();
}

/**
 * 去掉空白与分隔符后的「同一写法」比较键：
 * `product.json` / `productjson`、`v2.3.0` / `v2-3-0` 归一到同一串。
 */
export function canonicalClaimText(value: unknown): string {
  return normalizeClaimText(value).replace(/[\s._\-—–·:：/\\>|,，、;；"'()[\]{}]+/g, '');
}

// ---------------------------------------------------------------------------
// 取值类型
// ---------------------------------------------------------------------------

export const ClaimValueKind = {
  Number: 'number',
  Boolean: 'boolean',
  Date: 'date',
  Version: 'version',
  Identifier: 'identifier',
  Enum: 'enum',
  Text: 'text',
  Empty: 'empty',
} as const;
export type ClaimValueKind = (typeof ClaimValueKind)[keyof typeof ClaimValueKind];

const ISO_DATE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/;
const CN_DATE = /^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日?$/;
const VERSION_NUMBER = /^v?\d+(?:\.\d+){1,3}$/i;
const NUMERIC_TEXT = /^-?\d+(?:\.\d+)?$/;
const SENTENCE_PUNCTUATION = /[，。；！？,;!?]/;
const FILE_EXTENSION = /\.(?:json|jsonc|ya?ml|toml|ini|md|markdown|txt|csv|xlsx?|docx?|pdf|pptx?|html?|xml|js|ts|tsx|jsx|py|go|java|sh|log)$/i;

/** 取值是否像配置路径/URL/文件名等标识符（跨文档比较无意义）。 */
export function isIdentifierLikeValue(value: unknown): boolean {
  const text = normalizeClaimText(value);
  if (!text) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return true;
  if (text.includes('\\')) return true;
  if (text.startsWith('/')) return true;
  if (FILE_EXTENSION.test(text)) return true;
  // 配置读取顺序（环境变量 > settings.json > product.json）：至少一段是文件名。
  if (text.includes('>')) {
    return text.split('>').some((segment) => FILE_EXTENSION.test(segment.trim()));
  }
  // 多级路径（docs/api/spec）；单个「1/2」这种比值不算标识符。
  if (text.includes('/') && text.split('/').filter(Boolean).length >= 3) return true;
  return false;
}

/** 版本号（v2.3.0 / 2.3.0）——版本差异不是冲突，最多是版本演进。 */
export function isVersionLikeValue(value: unknown): boolean {
  const text = normalizeClaimText(value);
  return VERSION_NUMBER.test(text);
}

/** ISO 或中文日期。 */
export function isDateLikeValue(value: unknown): boolean {
  const text = normalizeClaimText(value);
  return ISO_DATE.test(text) || CN_DATE.test(text);
}

/** 单条事实的取值类型（以 value 为准，normalizedValue 只用于等价比较）。 */
export function claimValueKind(claim: Pick<LocalKnowledgeClaim, 'value' | 'unit'>): ClaimValueKind {
  const { value } = claim;
  if (value === null || value === undefined) return ClaimValueKind.Empty;
  if (typeof value === 'number') return Number.isNaN(value) ? ClaimValueKind.Empty : ClaimValueKind.Number;
  if (typeof value === 'boolean') return ClaimValueKind.Boolean;
  const text = normalizeClaimText(value);
  if (!text) return ClaimValueKind.Empty;
  if (isDateLikeValue(text)) return ClaimValueKind.Date;
  if (isVersionLikeValue(text)) return ClaimValueKind.Version;
  if (isIdentifierLikeValue(text)) return ClaimValueKind.Identifier;
  if (NUMERIC_TEXT.test(text)) return claim.unit ? ClaimValueKind.Number : ClaimValueKind.Enum;
  if (text.length <= 32 && !SENTENCE_PUNCTUATION.test(text)) return ClaimValueKind.Enum;
  return ClaimValueKind.Text;
}

// ---------------------------------------------------------------------------
// 文档元信息 / 通用主体
// ---------------------------------------------------------------------------

/** 描述「这篇文档」而非业务事实的谓词。 */
const DOCUMENT_METADATA_PREDICATES = [
  '版本号',
  '文档版本',
  '发布日期',
  '发布时间',
  '更新时间',
  '更新日期',
  '修改时间',
  '修改日期',
  '文档日期',
  '创建时间',
  '创建日期',
  '导出时间',
  '生成时间',
  '页数',
  '作者',
  '来源链接',
  '原文链接',
  '文档路径',
  '文件名',
  '文档名称',
];

/** 文档元信息主体（「最后更新」「更新时间」等），不是业务主体。 */
const DOCUMENT_METADATA_SUBJECTS = [
  '最后更新',
  '更新时间',
  '更新日期',
  '发布日期',
  '发布时间',
  '文档日期',
  '导出时间',
  '生成时间',
  '创建时间',
  '修改时间',
  '文档信息',
  '页数',
  '作者',
];

/** 通用主体：单独出现不足以证明两篇文档在讲同一件事。 */
const GENERIC_SUBJECTS = new Set([
  '文档',
  '本文档',
  '文件',
  '本文',
  '该文档',
  '该文件',
  '本文件',
  '内容',
  '信息',
  '数据',
  '系统',
  '功能',
  '平台',
  '产品',
  '服务',
  '接口',
  '应用',
  '程序',
  '配置',
  '参数',
  '环境',
  '环境变量',
  '配置项',
  '配置文件',
  '默认值',
  '默认配置',
  '版本',
  '流程',
  '机制',
  '方案',
  '规则',
  '要求',
  '状态',
  '时间',
  '日期',
]);

/**
 * 文档自身元信息或标识符事实：不参与冲突判定。
 * 例如「最后更新：2026-11-12」「环境变量 > settings.json > product.json」。
 */
export function isNonComparableClaim(
  claim: Pick<LocalKnowledgeClaim, 'subject' | 'predicate' | 'value' | 'unit'>,
): boolean {
  const subject = normalizeClaimText(claim.subject);
  const predicate = normalizeClaimText(claim.predicate);
  if (DOCUMENT_METADATA_SUBJECTS.some((word) => subject.includes(word))) return true;
  // 主体本身是配置路径/URL（如「环境变量 > settings.json」）也不是可比事实。
  if (isIdentifierLikeValue(claim.subject)) return true;
  if (GENERIC_SUBJECTS.has(subject) && (predicate === '版本' || predicate === '版本号')) return true;
  // 通用主体 + 配置类谓词（环境变量的默认值/读取顺序等）不是业务事实。
  if (
    GENERIC_SUBJECTS.has(subject)
    && ['默认值', '默认配置', '读取顺序', '配置路径', '配置文件'].some((word) => predicate.includes(word))
  ) {
    return true;
  }
  if (DOCUMENT_METADATA_PREDICATES.some((word) => predicate.includes(word))) return true;
  // 谓词本身就是路径/配置项（如「settings.json」「读取顺序」）或取值是标识符。
  if (isIdentifierLikeValue(predicate)) return true;
  if (isIdentifierLikeValue(claim.value)) return true;
  return false;
}

/** 主体是否是「通用主体」（需要文档级相关性兜底）。 */
export function isGenericSubject(subject: string): boolean {
  return GENERIC_SUBJECTS.has(normalizeClaimText(subject));
}

/** 文档是否包含明确的版本演进信号（替代/修订/更新等）。 */
export function hasVersionSignal(claims: Array<Pick<LocalKnowledgeClaim, 'status'>>): boolean {
  return claims.some((claim) => claim.status === 'version_signal');
}

const EFFECTIVE_DATE_PREDICATES = ['生效日期', '生效时间', '执行日期', '执行时间', '开始日期', '起始日期'];

/**
 * 文档级生效日期（「自 2026-06-01 起执行本口径」）。
 * 两篇同主题文档的生效日期不同，说明后生效的一份替代前一份。
 */
export function documentEffectiveDate(
  claims: Array<Pick<LocalKnowledgeClaim, 'predicate' | 'value' | 'effectiveFrom'>>,
): string | undefined {
  let explicit: string | undefined;
  const fallback: string[] = [];
  for (const claim of claims) {
    const predicate = normalizeClaimText(claim.predicate);
    const effectiveFrom = normalizeClaimText(claim.effectiveFrom);
    if (
      EFFECTIVE_DATE_PREDICATES.some((word) => predicate.includes(word))
      && isDateLikeValue(normalizeClaimText(claim.value))
    ) {
      explicit ??= normalizeClaimText(claim.value);
      continue;
    }
    if (effectiveFrom && isDateLikeValue(effectiveFrom)) fallback.push(effectiveFrom);
  }
  return explicit ?? fallback.sort()[0];
}

const claimKey = (claim: Pick<LocalKnowledgeClaim, 'subject' | 'predicate'>): string =>
  `${normalizeClaimText(claim.subject)}|${normalizeClaimText(claim.predicate)}`;

type ComparableClaim = Pick<
  LocalKnowledgeClaim,
  'subject' | 'predicate' | 'value' | 'unit' | 'normalizedValue'
>;

/** 两篇文档共享事实键（主体+属性）的数量。 */
export function sharedClaimCount(leftClaims: ComparableClaim[], rightClaims: ComparableClaim[]): number {
  const rightKeys = new Set(rightClaims.map(claimKey));
  return new Set(leftClaims.map(claimKey).filter((key) => rightKeys.has(key))).size;
}

/** 两篇文档共享事实键（主体+属性）的比例，按较小一篇计算。 */
export function sharedClaimKeyRatio(leftClaims: ComparableClaim[], rightClaims: ComparableClaim[]): number {
  if (leftClaims.length === 0 || rightClaims.length === 0) return 0;
  const leftKeys = new Set(leftClaims.map(claimKey));
  const rightKeys = new Set(rightClaims.map(claimKey));
  let shared = 0;
  for (const key of leftKeys) {
    if (rightKeys.has(key)) shared += 1;
  }
  return shared / Math.min(leftKeys.size, rightKeys.size);
}

/** 两篇文档是否存在「同一主体+属性、取值不兼容」的事实。 */
export function hasConflictingSharedClaim(
  leftClaims: ComparableClaim[],
  rightClaims: ComparableClaim[],
): boolean {
  const rightByKey = new Map<string, ComparableClaim>();
  for (const claim of rightClaims) rightByKey.set(claimKey(claim), claim);
  for (const left of leftClaims) {
    const right = rightByKey.get(claimKey(left));
    if (!right) continue;
    if (!valuesEquivalent(left, right) && valuesComparable(left, right)) return true;
  }
  return false;
}

/**
 * 两篇文档是否是「同一份文档的详略不同版本」（摘要版 vs 全文版）。
 *
 * 判据是事实覆盖关系，不依赖文件名/标题里的具体词：
 * - 相同（主体, 属性）的取值不能互相矛盾；有矛盾就是真实冲突，不能当变体；
 * - 一篇的事实集合是另一篇的真子集（更详细的一篇包含简略篇的全部事实）。
 *
 * 标题只差一个短限定词的情况由 titleQualifierVariant 判断，两者互补。
 */
export function isClaimDetailVariant(
  leftClaims: ComparableClaim[],
  rightClaims: ComparableClaim[],
): boolean {
  if (leftClaims.length === 0 || rightClaims.length === 0) return false;

  if (hasConflictingSharedClaim(leftClaims, rightClaims)) return false;

  const leftKeys = new Set(leftClaims.map(claimKey));
  const rightKeys = new Set(rightClaims.map(claimKey));
  const leftContained = [...leftKeys].every((key) => rightKeys.has(key));
  const rightContained = [...rightKeys].every((key) => leftKeys.has(key));
  if (leftContained && rightKeys.size > leftKeys.size) return true;
  if (rightContained && leftKeys.size > rightKeys.size) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 等价 / 可比
// ---------------------------------------------------------------------------

/**
 * 版本号数字签名：只提取带小数点的版本段（3.6 / 2.3.0），
 * 忽略嵌在单词里的单个数字（f1ash 的 1 是 OCR 噪声）。
 */
function versionSignature(text: string): string {
  return (text.match(/\d+(?:\.\d+)+/g) ?? []).join(',');
}

/** 归一化编辑距离相似度（0~1），用于识别错别字/OCR 级差异。 */
export function textSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const left = Array.from(a);
  const right = Array.from(b);
  const maxLength = Math.max(left.length, right.length);
  if (maxLength === 0) return 1;
  // 只保留一行动态规划，长度上限很小（取值通常 < 64 字符）。
  let previous = new Array<number>(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) previous[j] = j;
  for (let i = 1; i <= left.length; i += 1) {
    const current = new Array<number>(right.length + 1);
    current[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return 1 - previous[right.length] / maxLength;
}

/** 单位族：只有同族数值才可比较（时间/容量/金额/计数）。 */
function unitFamily(unit: string | undefined): string {
  if (!unit) return 'count';
  if (['毫秒', '微秒', '秒', '分钟', '小时', '天', '周', '月', '年', 'ms'].includes(unit)) return 'time';
  if (['GB', 'MB', 'KB', 'kB', 'gb', 'mb', 'kb', '字节'].includes(unit)) return 'bytes';
  if (unit === '元') return 'money';
  if (['个', '次', '条', '台', '张', '页', '份', '人', '万', '亿', '%', '‰'].includes(unit)) return 'count';
  return unit;
}

/** 两取值是否可比较（同类型、同单位族、同粒度）。 */
export function valuesComparable(
  left: Pick<LocalKnowledgeClaim, 'value' | 'unit'>,
  right: Pick<LocalKnowledgeClaim, 'value' | 'unit'>,
): boolean {
  const leftKind = claimValueKind(left);
  const rightKind = claimValueKind(right);
  if (leftKind === ClaimValueKind.Empty || rightKind === ClaimValueKind.Empty) return false;
  if (leftKind === ClaimValueKind.Number && rightKind === ClaimValueKind.Number) {
    return unitFamily(left.unit) === unitFamily(right.unit);
  }
  if (leftKind === rightKind) {
    // 标识符与自由文本不参与冲突判定（只保留等价判断）。
    return leftKind !== ClaimValueKind.Identifier && leftKind !== ClaimValueKind.Text;
  }
  return false;
}

/** 两取值是否等价：归一化相同，或仅错别字/分隔符级差异。 */
export function valuesEquivalent(
  left: Pick<LocalKnowledgeClaim, 'value' | 'unit' | 'normalizedValue'>,
  right: Pick<LocalKnowledgeClaim, 'value' | 'unit' | 'normalizedValue'>,
): boolean {
  // 数值型取值先比单位族与归一化值，再考虑文本写法：否则「60 秒」与「60 分钟」
  // 这类同数字不同单位的对子会在下面的文本相等捷径里被误判为同一事实。
  // 真等价（60 秒 vs 1 分钟）仍由归一化值命中；60 秒 vs 60（无单位）不再判等，
  // 由可比性判断降级为互补，避免假冲突。
  if (
    claimValueKind(left) === ClaimValueKind.Number
    && claimValueKind(right) === ClaimValueKind.Number
    && (left.unit || right.unit)
  ) {
    const leftNumber = Number(normalizeClaimText(left.value));
    const rightNumber = Number(normalizeClaimText(right.value));
    if (!Number.isNaN(leftNumber) && !Number.isNaN(rightNumber)) {
      const leftNormalized = normalizeClaimValue(leftNumber, left.unit);
      const rightNormalized = normalizeClaimValue(rightNumber, right.unit);
      return leftNormalized.unit === rightNormalized.unit
        && leftNormalized.normalized === rightNormalized.normalized;
    }
  }
  if (
    left.normalizedValue !== undefined
    && right.normalizedValue !== undefined
    && normalizeClaimText(left.normalizedValue) === normalizeClaimText(right.normalizedValue)
  ) {
    return true;
  }
  const leftText = normalizeClaimText(left.value);
  const rightText = normalizeClaimText(right.value);
  if (!leftText || !rightText) return leftText === rightText;
  if (leftText === rightText) return true;
  // 分隔符/全角差异：product.json == productjson，v2.3.0 == v2-3-0。
  if (canonicalClaimText(leftText) && canonicalClaimText(leftText) === canonicalClaimText(rightText)) {
    return true;
  }

  const leftKind = claimValueKind(left);
  const rightKind = claimValueKind(right);
  if (leftKind !== rightKind) return false;
  if (leftKind === ClaimValueKind.Number) {
    const leftNumber = Number(leftText);
    const rightNumber = Number(rightText);
    if (Number.isNaN(leftNumber) || Number.isNaN(rightNumber)) return false;
    const leftNormalized = normalizeClaimValue(leftNumber, left.unit);
    const rightNormalized = normalizeClaimValue(rightNumber, right.unit);
    return leftNormalized.unit === rightNormalized.unit
      && leftNormalized.normalized === rightNormalized.normalized;
  }
  if (leftKind === ClaimValueKind.Date || leftKind === ClaimValueKind.Boolean) return false;
  // 枚举/版本号/标识符：版本号（3.5/3.6）不同即视为真实差异；
  // 其余只差一两个字符视为同一写法（OCR/错别字）。
  if (leftKind === ClaimValueKind.Enum || leftKind === ClaimValueKind.Version) {
    const leftCanonical = canonicalClaimText(leftText);
    const rightCanonical = canonicalClaimText(rightText);
    if (versionSignature(leftText) !== versionSignature(rightText)) return false;
    // 数字变化（iPhone 15/16 Pro、第 2/3 季度）是真实差异，不是错别字。
    // 只在「数字以外的部分完全一致」时启用，OCR 的字母→数字混淆
    // （qwen3.6-flash / qwen3.6-f1ash）模板不同，不受影响。
    if (
      leftCanonical.replace(/\d+/g, '#') === rightCanonical.replace(/\d+/g, '#')
      && leftCanonical.replace(/\D+/g, '') !== rightCanonical.replace(/\D+/g, '')
    ) {
      return false;
    }
    // 英文否定词只出现在一侧时是相反取值（enabled / not enabled），不是详略差异。
    // 按词边界匹配，避免 another/know 这类词误伤。
    const englishNegation = /\b(?:not|no|without|except|neither|nor)\b/i;
    if (englishNegation.test(leftText) !== englishNegation.test(rightText)) return false;
    // 一侧是另一侧的更具体写法（「必须」/「必须携带」）视为同一事实；
    // 但差异里带否定词（「启用」/「不启用」）时必须保留为不同取值。
    if (
      leftCanonical.length >= 2
      && rightCanonical.length >= 2
      && (leftCanonical.includes(rightCanonical) || rightCanonical.includes(leftCanonical))
    ) {
      const longer = leftCanonical.length >= rightCanonical.length ? leftCanonical : rightCanonical;
      const shorter = leftCanonical.length >= rightCanonical.length ? rightCanonical : leftCanonical;
      const extra = longer.replace(shorter, '');
      if (!/[不非未无禁]/.test(extra)) return true;
    }
    return textSimilarity(leftCanonical, rightCanonical) >= 0.85;
  }
  return false;
}
