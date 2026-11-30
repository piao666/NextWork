/**
 * 本地知识提取器 — rules 模式纯函数实现（开发方案 §5.2 / §8 / §14.2）。
 *
 * - 生成临时段落窗口（不建立固定切片库）；
 * - 规则提取数字、日期、单位、状态和版本词；
 * - 生成摘要与关键词；
 * - 主题/关键词升格为实体（开发方案 §9.1）；
 * - 合并重复事实并为事实绑定原文证据。
 *
 * 提取能力的接口抽象在 knowledgeExtractor.ts（KnowledgeExtractor），
 * 调用方（协调器）只依赖接口并通过 mode 参数选择 rules/model/hybrid；
 * 大模型/混合提取以新的 KnowledgeExtractor 实现接入，本模块保持纯函数。
 */

import {
  KNOWLEDGE_AUDIT_WINDOW_LIMITS,
  KnowledgeClaimPolarity,
  KnowledgeClaimStatusSignal,
  KnowledgeExtractionMode,
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
  type LocalKnowledgeEntity,
  type LocalKnowledgeEvidence,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import { isNonComparableClaim } from './claimSemantics';

// ---------------------------------------------------------------------------
// 临时段落窗口（开发方案 §5.2）
// ---------------------------------------------------------------------------

export interface ParagraphWindow {
  startOffset: number;
  endOffset: number;
  text: string;
}

/** 按段落聚合切分窗口：短文本单窗口，长段落按字符窗口硬切并保留重叠。 */
export function buildParagraphWindows(
  text: string,
  limits = KNOWLEDGE_AUDIT_WINDOW_LIMITS,
): ParagraphWindow[] {
  const { targetWindowChars, maxWindowChars, windowOverlapChars, maxWindowsPerDocument } = limits;
  if (!text) return [];

  const paragraphs: ParagraphWindow[] = [];
  let cursor = 0;
  for (const paragraph of text.split(/\n\s*\n/)) {
    if (!paragraph.trim()) {
      cursor += paragraph.length + 2;
      continue;
    }
    const start = text.indexOf(paragraph, cursor);
    const end = start + paragraph.length;
    paragraphs.push({ startOffset: start, endOffset: end, text: paragraph });
    cursor = end;
  }

  // 聚合相邻段落到 targetWindowChars；单段超 maxWindowChars 时字符窗口硬切。
  const windows: ParagraphWindow[] = [];
  let bucket: ParagraphWindow | null = null;

  const flush = () => {
    if (bucket) windows.push(bucket);
    bucket = null;
  };

  for (const paragraph of paragraphs) {
    if (paragraph.text.length > maxWindowChars) {
      flush();
      let start = paragraph.startOffset;
      while (start < paragraph.endOffset && windows.length < maxWindowsPerDocument) {
        const end = Math.min(start + maxWindowChars, paragraph.endOffset);
        windows.push({ startOffset: start, endOffset: end, text: text.slice(start, end) });
        if (end >= paragraph.endOffset) break;
        start = end - windowOverlapChars;
      }
      continue;
    }

    if (!bucket) {
      bucket = { ...paragraph };
    } else if (bucket.text.length + paragraph.text.length <= targetWindowChars) {
      const mergedEnd = paragraph.endOffset;
      bucket = {
        startOffset: bucket.startOffset,
        endOffset: mergedEnd,
        text: text.slice(bucket.startOffset, mergedEnd),
      };
    } else {
      flush();
      bucket = { ...paragraph };
    }
    if (windows.length >= maxWindowsPerDocument) break;
  }
  flush();

  return windows.slice(0, maxWindowsPerDocument);
}

// ---------------------------------------------------------------------------
// 规则事实提取（开发方案 §10.2 规则词汇）
// ---------------------------------------------------------------------------

/** 谓词词典：数值属性。 */
const NUMERIC_PREDICATES = [
  '超时时间',
  '超时',
  '重试次数',
  '最大连接数',
  '并发数',
  '连接数',
  '并发',
  '限额',
  '额度',
  '阈值',
  '上限',
  '下限',
  '有效期',
  '保质期',
  '时长',
  '期限',
  '容量',
  '大小',
  '长度',
  '数量',
  '次数',
  '金额',
  '价格',
  '费用',
  '比例',
  '工时',
  '内存',
];

/** 日期谓词。 */
const DATE_PREDICATES = [
  '上线时间',
  '生效时间',
  '生效日期',
  '发布日期',
  '发布时间',
  '截止时间',
  '截止日期',
  '交付时间',
  '交付日期',
  '完成时间',
  '开始时间',
  '结束时间',
  '上线日期',
];

/** 状态谓词（可判定极性）。 */
const STATUS_PREDICATES = [
  '自动重试',
  '自动更新',
  '自动备份',
  '调试模式',
  '灰度发布',
  '熔断',
  '限流',
  '缓存',
  '日志',
  '鉴权',
  '加密',
  '压缩',
  '同步',
  '匿名访问',
];

/** 否定/禁止触发词。 */
const NEGATION_WORDS = ['禁止', '不得', '不允许', '不可', '严禁', '关闭', '停用', '禁用', '无需', '不'];

/** 肯定触发词。 */
const AFFIRMATIVE_WORDS = ['启用', '开启', '允许', '必须', '支持', '默认开启', '默认启用', '打开'];

/** 范围词典（环境/区域/角色）。 */
const SCOPE_WORDS = [
  '生产环境',
  '开发环境',
  '测试环境',
  '预发环境',
  '灰度环境',
  '联调环境',
  '线上',
  '线下',
  '内网',
  '外网',
  'Windows',
  'macOS',
  'Linux',
  'Android',
  'iOS',
  '移动端',
  '桌面端',
  '服务端',
  '客户端',
  '管理员',
  '普通用户',
  '游客',
  '正式版',
  '试用版',
];

/** 版本演进信号词（开发方案 §10.2）。 */
const VERSION_SIGNAL_WORDS = [
  '替代',
  '取代',
  '废止',
  '作废',
  '以本版本为准',
  '以新版为准',
  '修订',
  '调整',
  '计划更新',
  '更新如下',
  '延期',
  '变更',
  '旧版',
  '新版',
  '升级',
  'v2',
  'V2',
];

const UNITS = [
  '毫秒',
  '微秒',
  '秒',
  '分钟',
  '小时',
  '天',
  '周',
  '月',
  '年',
  '个',
  '次',
  '条',
  '台',
  '张',
  '页',
  '份',
  '人',
  '亿',
  '万',
  '元',
  'GB',
  'MB',
  'KB',
  'kB',
  '%',
  '‰',
];

const UNIT_PATTERN = UNITS.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const NUMBER_WITH_UNIT = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT_PATTERN})?`);

const SENTENCE_SPLIT = /[。；;！!？?\n]+/;
const CN_DATE = /(\d{4})\s*[年\-/]\s*(\d{1,2})\s*[月\-/]\s*(\d{1,2})\s*[日]?/;
const SUBJECT_STRIP = /^(的|在|中|为|将|把|和|与|及|或|，|。|、|\s)+/;

/** 数值/日期陈述句的默认极性：无否定词即视为肯定陈述。 */
const STATEMENT_VERBS = ['为', '是', '设为', '设置', '等于', '不得超过', '不超过'];

interface RuleClaimDraft {
  subject: string;
  predicate: string;
  value: string | number | boolean | null;
  normalizedValue?: string | number | boolean | null;
  unit?: string;
  scope?: string[];
  effectiveFrom?: string;
  effectiveTo?: string;
  polarity: KnowledgeClaimPolarity;
  status?: string;
  evidenceText: string;
  evidenceStart: number;
  evidenceEnd: number;
  sectionTitle?: string;
}

const claimKeyOf = (claim: LocalKnowledgeClaim): string =>
  `${claim.subject}|${claim.predicate}|${(claim.scope ?? []).slice().sort().join(',')}|${String(claim.value)}`;

function findScopes(sentence: string): string[] {
  const scopes: string[] = [];
  for (const word of SCOPE_WORDS) {
    if (sentence.includes(word)) scopes.push(word);
  }
  // “在 X 中/下” 环境短语兜底。
  const inMatch = /在([\u4e00-\u9fa5A-Za-z0-9]{1,12})(?:中|下|里)/.exec(sentence);
  if (inMatch && !scopes.includes(inMatch[1])) scopes.push(inMatch[1]);
  return scopes;
}

function subjectBefore(sentence: string, predicate: string): string {
  const idx = sentence.indexOf(predicate);
  if (idx <= 0) return sentence.slice(0, 20) || '未命名主体';
  let subject = sentence.slice(Math.max(0, idx - 24), idx);
  subject = subject.replace(SUBJECT_STRIP, '');
  const lastComma = Math.max(subject.lastIndexOf('，'), subject.lastIndexOf('、'), subject.lastIndexOf('和'));
  if (lastComma >= 0) subject = subject.slice(lastComma + 1);
  return subject.trim() || '未命名主体';
}

function pickNumericPredicate(sentence: string): string | undefined {
  for (const predicate of NUMERIC_PREDICATES) {
    if (sentence.includes(predicate)) return predicate;
  }
  return undefined;
}

function pickDatePredicate(sentence: string): string | undefined {
  for (const predicate of DATE_PREDICATES) {
    if (sentence.includes(predicate)) return predicate;
  }
  return undefined;
}

function pickStatusPredicate(sentence: string): string | undefined {
  for (const predicate of STATUS_PREDICATES) {
    if (sentence.includes(predicate)) return predicate;
  }
  return undefined;
}

function polarityOf(sentence: string, offset: number): KnowledgeClaimPolarity {
  const before = sentence.slice(Math.max(0, offset - 8), offset);
  for (const word of NEGATION_WORDS) {
    if (before.includes(word)) return KnowledgeClaimPolarity.Negative;
  }
  for (const word of AFFIRMATIVE_WORDS) {
    if (before.includes(word) || sentence.slice(offset, offset + 8).includes(word)) {
      return KnowledgeClaimPolarity.Positive;
    }
  }
  // 陈述句式（“为60秒”）默认肯定。
  if (STATEMENT_VERBS.some((verb) => before.includes(verb))) {
    return KnowledgeClaimPolarity.Positive;
  }
  return KnowledgeClaimPolarity.Unknown;
}

function sectionTitleAt(doc: LocalParsedDocument, offset: number): string | undefined {
  for (const section of doc.sections) {
    if (offset >= section.startOffset && offset < section.endOffset) return section.title;
  }
  return undefined;
}

/** 规则提取结构化事实（开发方案 §14.2）。 */
export function extractRuleClaims(
  doc: LocalParsedDocument,
  limits = KNOWLEDGE_AUDIT_WINDOW_LIMITS,
): LocalKnowledgeClaim[] {
  const drafts: RuleClaimDraft[] = [];
  const text = doc.text;
  const sentences = text.split(SENTENCE_SPLIT);

  let cursor = 0;
  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) {
      cursor += sentence.length + 1;
      continue;
    }
    const sentenceStart = text.indexOf(trimmed, cursor);
    const sentenceEnd = sentenceStart + trimmed.length;
    cursor = sentenceEnd;
    const scope = findScopes(trimmed);
    // 标题里的「（修订）/（更新）」是文档名的一部分，不是正文的版本声明；
    // 否则 04/05 这类真实冲突会被误判成版本演进。
    const isHeading = /^\s*#/.test(trimmed);
    const isVersionSignal = !isHeading && VERSION_SIGNAL_WORDS.some((word) => trimmed.includes(word));

    // 数值属性：scope 取数值所在分句（按逗号切分），避免多数值长句混淆。
    const numericPredicate = pickNumericPredicate(trimmed);
    if (numericPredicate) {
      const regex = new RegExp(NUMBER_WITH_UNIT.source, 'g');
      let match: RegExpExecArray | null;
      while ((match = regex.exec(trimmed)) !== null) {
        const value = Number(match[1]);
        if (Number.isNaN(value)) continue;
        const clauseStart = trimmed.lastIndexOf('，', match.index) + 1;
        const clauseEndIdx = trimmed.indexOf('，', match.index);
        const clause = trimmed.slice(clauseStart, clauseEndIdx < 0 ? match.index + 24 : clauseEndIdx);
        const clauseScope = findScopes(clause).length ? findScopes(clause) : scope;
        drafts.push({
          subject: subjectBefore(clause, numericPredicate) || subjectBefore(trimmed, numericPredicate),
          predicate: numericPredicate,
          value,
          unit: match[2],
          scope: clauseScope,
          polarity: polarityOf(trimmed, match.index),
          status: isVersionSignal ? KnowledgeClaimStatusSignal.VersionSignal : undefined,
          evidenceText: trimmed,
          evidenceStart: sentenceStart,
          evidenceEnd: sentenceEnd,
          sectionTitle: sectionTitleAt(doc, sentenceStart),
        });
      }
    }

    // 日期属性。
    const dateMatch = CN_DATE.exec(trimmed);
    if (dateMatch) {
      const datePredicate = pickDatePredicate(trimmed) ?? '时间';
      const iso = `${dateMatch[1]}-${String(Number(dateMatch[2])).padStart(2, '0')}-${String(
        Number(dateMatch[3]),
      ).padStart(2, '0')}`;
      drafts.push({
        subject: subjectBefore(trimmed, datePredicate),
        predicate: datePredicate,
        value: iso,
        normalizedValue: iso,
        scope,
        effectiveFrom: iso,
        polarity: polarityOf(trimmed, dateMatch.index),
        status: isVersionSignal ? KnowledgeClaimStatusSignal.VersionSignal : undefined,
        evidenceText: trimmed,
        evidenceStart: sentenceStart,
        evidenceEnd: sentenceEnd,
        sectionTitle: sectionTitleAt(doc, sentenceStart),
      });
    }

    // 状态属性（仅当句中同时出现触发词时输出，避免过度提取）。
    const statusPredicate = pickStatusPredicate(trimmed);
    if (statusPredicate) {
      const trigger = [...NEGATION_WORDS, ...AFFIRMATIVE_WORDS].find((word) => trimmed.includes(word));
      if (trigger) {
        drafts.push({
          subject: subjectBefore(trimmed, statusPredicate),
          predicate: statusPredicate,
          value: trigger,
          scope,
          polarity: polarityOf(trimmed, trimmed.indexOf(statusPredicate)),
          status: isVersionSignal ? KnowledgeClaimStatusSignal.VersionSignal : undefined,
          evidenceText: trimmed,
          evidenceStart: sentenceStart,
          evidenceEnd: sentenceEnd,
          sectionTitle: sectionTitleAt(doc, sentenceStart),
        });
      }
    }

    // 版本声明句（无数值/日期/状态时仍需保留演进证据）。
    if (isVersionSignal && drafts.length === 0) {
      const versionWord = VERSION_SIGNAL_WORDS.find((word) => trimmed.includes(word)) ?? '版本';
      drafts.push({
        subject: subjectBefore(trimmed, versionWord) || '文档版本',
        predicate: '版本声明',
        value: versionWord,
        scope,
        polarity: KnowledgeClaimPolarity.Unknown,
        status: KnowledgeClaimStatusSignal.VersionSignal,
        evidenceText: trimmed,
        evidenceStart: sentenceStart,
        evidenceEnd: sentenceEnd,
        sectionTitle: sectionTitleAt(doc, sentenceStart),
      });
    }

    if (drafts.length >= limits.maxClaimsPerDocument) break;
  }

  // 合并重复事实（subject+predicate+scope+value 相同）。
  const merged = new Map<string, LocalKnowledgeClaim>();
  for (const draft of drafts) {
    if (merged.size >= limits.maxClaimsPerDocument) break;
    const evidence: LocalKnowledgeEvidence = {
      evidenceId: `ev-${draft.evidenceStart}-${Math.round(Math.random() * 1e6)}`,
      fileId: doc.fileId,
      sectionTitle: draft.sectionTitle,
      startOffset: draft.evidenceStart,
      endOffset: draft.evidenceEnd,
      text: draft.evidenceText.slice(0, 400),
      evidenceType: 'body',
    };
    const claim: LocalKnowledgeClaim = {
      claimId: `claim-${merged.size}-${draft.evidenceStart}`,
      subject: draft.subject,
      predicate: draft.predicate,
      value: draft.value,
      normalizedValue: draft.normalizedValue,
      unit: draft.unit,
      scope: draft.scope,
      effectiveFrom: draft.effectiveFrom,
      effectiveTo: draft.effectiveTo,
      polarity: draft.polarity,
      status: draft.status,
      evidence: [evidence],
      confidence: 0.6,
    };
    // 文档元信息 / 配置路径等不可跨文档比较的事实不进入事实缓存。
    if (isNonComparableClaim(claim)) continue;
    const key = claimKeyOf(claim);
    const existing = merged.get(key);
    if (existing) {
      existing.evidence.push(evidence);
      // 版本信号/日期信息就强合并。
      if (draft.status) existing.status = draft.status;
      if (draft.effectiveFrom) existing.effectiveFrom = draft.effectiveFrom;
    } else {
      merged.set(key, claim);
    }
  }

  return Array.from(merged.values());
}

// ---------------------------------------------------------------------------
// 摘要与关键词
// ---------------------------------------------------------------------------

function extractKeywords(text: string, title: string | undefined): string[] {
  const counts = new Map<string, number>();

  // 英文词。
  for (const word of text.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) ?? []) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  // 中文 bigram。
  const cnRuns = text.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const run of cnRuns) {
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const bigram = run.slice(i, i + 2);
      counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
    }
  }
  if (title) {
    for (const word of title.match(/[\u4e00-\u9fa5A-Za-z0-9]+/g) ?? []) {
      if (word.length >= 2) counts.set(word, (counts.get(word) ?? 0) + 5);
    }
  }

  return Array.from(counts.entries())
    .filter(([word]) => !['我们', '进行', '可以', '一个', '以及', '并且', '如果'].includes(word))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([word]) => word);
}

function buildSummary(doc: LocalParsedDocument, keywords: string[]): string {
  const firstLines = doc.text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6);
  const titlePart = doc.title ? `${doc.title}：` : '';
  const lead = firstLines.slice(0, 3).join(' ').slice(0, 160);
  const keywordPart = keywords.length ? `（关键词：${keywords.slice(0, 6).join('、')}）` : '';
  return `${titlePart}${lead}${keywordPart}`;
}

// ---------------------------------------------------------------------------
// 实体（开发方案 §9.1）
// ---------------------------------------------------------------------------

/** 规则模式的实体类型标记。 */
export const LocalKnowledgeEntityType = {
  Subject: 'subject',
  Keyword: 'keyword',
} as const;

/** 主题升格为实体所需的最少事实数。 */
const SUBJECT_ENTITY_MIN_CLAIMS = 2;
/** 主题实体上限。 */
const MAX_SUBJECT_ENTITIES = 8;
/** 关键词回退实体上限。 */
const MAX_KEYWORD_FALLBACK_ENTITIES = 3;

/**
 * 规则实体提取（开发方案 §9.1）：
 * 主题出现在 ≥2 条不同事实时升格为实体（按频次降序，至多 8 个）；
 * 无满足条件的主题时回退为前 3 个关键词；按名称去重。
 */
function extractEntities(claims: LocalKnowledgeClaim[], keywords: string[]): LocalKnowledgeEntity[] {
  const subjectCounts = new Map<string, number>();
  for (const claim of claims) {
    const name = claim.subject.trim();
    if (!name) continue;
    subjectCounts.set(name, (subjectCounts.get(name) ?? 0) + 1);
  }

  const seen = new Set<string>();
  const entities: LocalKnowledgeEntity[] = [];

  const rankedSubjects = Array.from(subjectCounts.entries())
    .filter(([, count]) => count >= SUBJECT_ENTITY_MIN_CLAIMS)
    .sort((a, b) => b[1] - a[1]);
  for (const [name] of rankedSubjects) {
    if (entities.length >= MAX_SUBJECT_ENTITIES) break;
    if (seen.has(name)) continue;
    seen.add(name);
    entities.push({ name, type: LocalKnowledgeEntityType.Subject });
  }
  if (entities.length > 0) return entities;

  for (const keyword of keywords) {
    if (entities.length >= MAX_KEYWORD_FALLBACK_ENTITIES) break;
    if (seen.has(keyword)) continue;
    seen.add(keyword);
    entities.push({ name: keyword, type: LocalKnowledgeEntityType.Keyword });
  }
  return entities;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/** 提取文档知识（摘要 + 关键词 + 实体 + 事实 + 证据）。 */
export function extractDocumentKnowledge(doc: LocalParsedDocument): LocalDocumentKnowledge {
  const claims = extractRuleClaims(doc);
  const keywords = extractKeywords(doc.text, doc.title);
  const summary = buildSummary(doc, keywords);
  const entities = extractEntities(claims, keywords);

  const confidence = doc.parseCoverage >= 0.9 ? 0.6 : doc.parseCoverage > 0 ? 0.4 : 0.2;

  return {
    fileId: doc.fileId,
    summary,
    keywords,
    entities,
    claims,
    extractionMode: KnowledgeExtractionMode.Rules,
    extractionConfidence: confidence,
    extractedAt: Date.now(),
  };
}
