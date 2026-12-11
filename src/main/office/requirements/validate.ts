/**
 * 确定性校验（P1 步骤 1.2，审查修复轮）。
 *
 * 审查问题 2：**引文可定位 ≠ 抽取内容已确认**。本模块把两件事拆开：
 *  - sourceVerified：schema + 来源块存在 + 引文可检索 + 锚点一致；
 *  - contentChecks：value/unit/日期/字号等可确定项与引文的一致性校验；
 *    语义与强制性无明确依据时标 unverifiable。
 * extractionStatus=confirmed 仅当 sourceVerified 且全部 contentChecks 为 consistent；
 * 任何 inconsistent/unverifiable → needs_review。模型填错值不得因引文存在而 confirmed。
 */
import {
  ContentCheckStatus,
  ExtractionStatus,
  RequirementCategory,
  RequirementOperator,
  RequirementOrigin,
  RequirementsErrorClass,
  RequirementsTaskStage,
  RequirementStrength,
  VerificationMethod,
  VerificationStatus,
} from '../../../shared/office/requirements/constants';
import type {
  ContentCheck,
  ProposedRequirement,
  Requirement,
  SourceBlock,
  SourceDocument,
  TaskError,
} from '../../../shared/office/requirements/types';

export interface ValidationResult {
  requirement: Requirement;
  errors: TaskError[];
}

function normalizeForSearch(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const CATEGORIES = new Set<string>(Object.values(RequirementCategory));
const OPERATORS = new Set<string>(Object.values(RequirementOperator));
const STRENGTHS = new Set<string>(Object.values(RequirementStrength));
const ORIGINS = new Set<string>(Object.values(RequirementOrigin));

// ---------------------------------------------------------------------------
// 数值/单位/日期/字号一致性（可确定项）
// ---------------------------------------------------------------------------

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 贰: 2, 两: 2, 三: 3, 叁: 3, 四: 4, 肆: 4,
  五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
const CN_BIG: Record<string, number> = { 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };

/** 中文数字转数值（支持 贰万 / 壹拾贰万 / 三百万 等常见形态）；无法解析返回 null。 */
export function chineseNumberToValue(text: string): number | null {
  if (!text) return null;
  let total = 0;
  let section = 0;
  let current = 0;
  let sawDigit = false;
  for (const ch of text) {
    if (ch in CN_DIGITS) {
      current = CN_DIGITS[ch];
      sawDigit = true;
    } else if (ch in CN_UNITS) {
      section += (current === 0 ? 1 : current) * CN_UNITS[ch];
      current = 0;
      sawDigit = true;
    } else if (ch in CN_BIG) {
      section = (section + current) * CN_BIG[ch];
      total += section;
      section = 0;
      current = 0;
      sawDigit = true;
    } else if (ch === '整' || ch === '正') {
      continue;
    } else {
      return null;
    }
  }
  if (!sawDigit) return null;
  return total + section + current;
}

const UNIT_PREFIX_MULTIPLIER: Record<string, number> = { 万: 1e4, 亿: 1e8, 千: 1e3, 百: 1e2 };

/** 把 value+unit 归一到基础量纲（万元 → ×1e4）。 */
function submittedBaseValue(value: number, unit?: string): number {
  if (!unit) return value;
  const prefix = unit[0];
  return prefix in UNIT_PREFIX_MULTIPLIER ? value * UNIT_PREFIX_MULTIPLIER[prefix] : value;
}

/** 从引文提取全部候选数值（阿拉伯数字/中文数字，含 万/亿 缩放）。 */
export function extractQuoteNumbers(quote: string): number[] {
  const out: number[] = [];
  const arabicRe = /(\d+(?:\.\d+)?)\s*(万|亿)?/g;
  let m: RegExpExecArray | null;
  while ((m = arabicRe.exec(quote)) !== null) {
    const base = Number(m[1]);
    out.push(m[2] ? base * CN_BIG[m[2]] : base);
  }
  const cnRe = /([零〇一壹二贰两三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万萬亿億]+)/g;
  while ((m = cnRe.exec(quote)) !== null) {
    const val = chineseNumberToValue(m[1]);
    if (val !== null && val > 0) out.push(val);
  }
  return out;
}

/** 中文字号 → pt（GB/T 9704 与出版常用口径）。 */
export const CN_FONT_SIZE_PT: Record<string, number> = {
  初号: 42, 小初: 36, 一号: 26, 小一: 24, 二号: 22, 小二: 18, 三号: 16, 小三: 15,
  四号: 14, 小四: 12, 五号: 10.5, 小五: 9, 六号: 7.5, 小六: 6.5, 七号: 5.5, 八号: 5,
};

// ---------------------------------------------------------------------------
// 比较方向与数值归属（审查问题 2：数值出现在引文 ≠ 对象/方向/单位已核实）
// ---------------------------------------------------------------------------

const LTE_MARKERS = /(不得超过|不得大于|不大于|不高于|不超过|最多|上限|≤)/;
const GTE_MARKERS = /(不得少于|不得小于|不小于|不低于|至少|下限|≥)/;

function quoteDirection(quote: string): 'lte' | 'gte' | null {
  if (LTE_MARKERS.test(quote)) return 'lte';
  if (GTE_MARKERS.test(quote)) return 'gte';
  return null;
}

const CN_NUM_CHARS = '零〇一壹二贰两三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万萬亿億';
const UNIT_DIMENSION_RE = /(万元|亿元|万|亿)?\s*(秒|毫秒|分钟|小时|天|日|个月|年|元|米|毫米|厘米|磅|pt|%|％|个|项|份|页)/;

interface QuoteNumberWithUnit {
  value: number;
  /** 量纲（元/秒/天…），无单位时为空 */
  dimension: string;
  /** 万/亿 前缀乘数 */
  multiplier: number;
}

/** 提取引文中"数值+紧邻单位"配对，用于归属与单位上下文核验。 */
function extractNumbersWithUnits(quote: string): QuoteNumberWithUnit[] {
  const out: QuoteNumberWithUnit[] = [];
  const re = new RegExp(`(\\d+(?:\\.\\d+)?|[${CN_NUM_CHARS}]+)\\s*${UNIT_DIMENSION_RE.source}`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(quote)) !== null) {
    const raw = m[1];
    const base = /^\d/.test(raw) ? Number(raw) : chineseNumberToValue(raw);
    if (base === null || Number.isNaN(base)) continue;
    const prefix = m[2] ?? '';
    const multiplier = prefix.includes('亿') ? 1e8 : prefix.includes('万') ? 1e4 : 1;
    out.push({ value: base * multiplier, dimension: m[3] ?? '', multiplier });
  }
  return out;
}

function unitDimension(unit: string): string {
  const m = UNIT_DIMENSION_RE.exec(unit);
  return m?.[3] ?? unit;
}

/** 引文中的日期 → ISO（YYYY-MM-DD）；含时间时附 T HH:mm。 */
function extractQuoteDates(quote: string): string[] {
  const out: string[] = [];
  const re = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?(?:\s*(上午|下午|晚上)?\s*(\d{1,2})\s*[时点]\s*(\d{1,2})?\s*分?)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(quote)) !== null) {
    const date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    if (m[5]) {
      let hour = Number(m[5]);
      if ((m[4] === '下午' || m[4] === '晚上') && hour < 12) hour += 12;
      out.push(`${date}T${String(hour).padStart(2, '0')}:${String(Number(m[6] ?? 0)).padStart(2, '0')}`);
    }
    out.push(date);
  }
  return out;
}

function checkValueAgainstQuote(
  proposed: ProposedRequirement,
  quote: string,
): ContentCheck {
  const { operator, value, unit } = proposed;
  if (operator === RequirementOperator.Exists) {
    return { field: 'value', status: ContentCheckStatus.Consistent, detail: 'exists 操作符无值校验' };
  }
  if (operator === RequirementOperator.Custom || value === undefined || value === null) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '语义值无法确定性核验，需人工复核' };
  }
  const normalizedQuote = normalizeForSearch(quote);

  if (typeof value === 'string') {
    const str = value.trim();
    const isoMatch = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2})?/.exec(str);
    if (isoMatch) {
      const quoteDates = extractQuoteDates(quote);
      const ok = quoteDates.some(d => d === str || (d.startsWith(isoMatch[1]) && (!isoMatch[2] || d.includes(isoMatch[2]))));
      return ok
        ? { field: 'value', status: ContentCheckStatus.Consistent, detail: '日期与引文一致' }
        : {
          field: 'value',
          status: quoteDates.length > 0 ? ContentCheckStatus.Inconsistent : ContentCheckStatus.Unverifiable,
          detail: `引文日期=${quoteDates.join('|') || '无'}`,
        };
    }
    if (str in CN_FONT_SIZE_PT) {
      return normalizedQuote.includes(str)
        ? { field: 'value', status: ContentCheckStatus.Consistent, detail: '字号名见于引文' }
        : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文不含字号名 ${str}` };
    }
    return normalizedQuote.includes(normalizeForSearch(str))
      ? { field: 'value', status: ContentCheckStatus.Consistent, detail: '字符串值见于引文' }
      : { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '字符串值未逐字见于引文（可能是归一化/换算），需人工复核' };
  }

  if (typeof value === 'boolean') {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '布尔语义无法确定性核验' };
  }

  const base = submittedBaseValue(value, unit);
  const candidates = extractQuoteNumbers(quote);
  const direction = quoteDirection(quote);

  // 比较方向：引文有明确方向标记时，操作符必须一致；无标记时 gte/lte 无法确认方向
  if (direction !== null) {
    const expectedOperator = direction === 'lte' ? RequirementOperator.LessOrEqual : RequirementOperator.GreaterOrEqual;
    if (operator !== expectedOperator) {
      return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文比较方向为${direction === 'lte' ? '不大于' : '不小于'}，提交操作符 ${operator} 方向不符` };
    }
  } else if (operator === RequirementOperator.GreaterOrEqual || operator === RequirementOperator.LessOrEqual) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '引文无比较方向标记，无法确认 gte/lte 方向，需人工复核' };
  }

  // 数值归属：引文含多个不同数值时，除非单位上下文能唯一归属，否则待复核
  const distinct = [...new Set(candidates)];
  const withUnits = extractNumbersWithUnits(quote);
  if (distinct.length > 1) {
    const unitMatches = unit
      ? withUnits.filter(nu => Math.abs(nu.value - base) < 1e-9 && nu.dimension === unitDimension(unit))
      : [];
    if (unitMatches.length !== 1) {
      return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: `引文含多个数值（${distinct.join('|')}），无法确定提交值的归属对象，需人工复核` };
    }
  }

  // 单位上下文：匹配到的数值若紧邻不同量纲单位 → 字段/单位错误
  if (unit && withUnits.length > 0) {
    const matched = withUnits.filter(nu => Math.abs(nu.value - base) < 1e-9);
    if (matched.length > 0 && matched.every(nu => nu.dimension && nu.dimension !== unitDimension(unit))) {
      return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文数值单位（${matched.map(nu => nu.dimension).join('|')}）与提交单位 ${unit} 量纲不符` };
    }
  }

  if (candidates.some(c => Math.abs(c - base) < 1e-9)) {
    return { field: 'value', status: ContentCheckStatus.Consistent, detail: `数值与引文一致（${base}）` };
  }
  for (const [name, pt] of Object.entries(CN_FONT_SIZE_PT)) {
    if (normalizedQuote.includes(name) && Math.abs(pt - value) < 1e-9) {
      return { field: 'value', status: ContentCheckStatus.Consistent, detail: `引文字号 ${name}=${pt}pt 与提交值一致` };
    }
  }
  if (candidates.length > 0) {
    return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `提交值 ${base} 与引文数值 ${candidates.join('|')} 不一致` };
  }
  return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '引文无可提取数值，需人工复核' };
}

const MANDATORY_MARKERS = /(应|须|必须|不得|禁止|严禁|★|▲|实质性|否决|无效)/;
const RECOMMENDED_MARKERS = /(宜|可|建议|参考|鼓励)/;

function checkStrength(proposed: ProposedRequirement, quote: string): ContentCheck {
  if (proposed.strength === RequirementStrength.Mandatory) {
    return MANDATORY_MARKERS.test(quote)
      ? { field: 'strength', status: ContentCheckStatus.Consistent, detail: '引文含义务性表述' }
      : { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文无明确义务性标记，强制性需人工确认' };
  }
  if (proposed.strength === RequirementStrength.Recommended || proposed.strength === RequirementStrength.Optional) {
    return RECOMMENDED_MARKERS.test(quote)
      ? { field: 'strength', status: ContentCheckStatus.Consistent, detail: '引文含弹性表述' }
      : { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文无弹性标记，推荐/可选属性需人工确认' };
  }
  return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: 'strength=unknown 待人工确认' };
}

// ---------------------------------------------------------------------------
// 主校验
// ---------------------------------------------------------------------------

export function validateProposedRequirement(
  proposed: ProposedRequirement,
  documents: readonly SourceDocument[],
  blocks: readonly SourceBlock[],
): ValidationResult {
  const errors: TaskError[] = [];
  const fail = (errorClass: TaskError['errorClass'], message: string): void => {
    errors.push({ stage: RequirementsTaskStage.Validate, errorClass, message, retryable: false, requirementId: proposed.id });
  };

  if (!proposed.id || typeof proposed.id !== 'string') fail(RequirementsErrorClass.SchemaInvalid, 'requirement id 缺失');
  if (!CATEGORIES.has(proposed.category)) fail(RequirementsErrorClass.SchemaInvalid, `category 非法: ${String(proposed.category)}`);
  if (!proposed.subject || !proposed.subject.trim()) fail(RequirementsErrorClass.SchemaInvalid, 'subject 缺失');
  if (!OPERATORS.has(proposed.operator)) fail(RequirementsErrorClass.SchemaInvalid, `operator 非法: ${String(proposed.operator)}`);
  if (!STRENGTHS.has(proposed.strength)) fail(RequirementsErrorClass.SchemaInvalid, `strength 非法: ${String(proposed.strength)}`);
  if (!ORIGINS.has(proposed.origin)) fail(RequirementsErrorClass.SchemaInvalid, `origin 非法: ${String(proposed.origin)}`);

  const doc = documents.find(d => d.id === proposed.source?.documentId);
  if (!doc) fail(RequirementsErrorClass.AnchorInvalid, `来源文件不存在: ${String(proposed.source?.documentId)}`);
  const block = blocks.find(b => b.sourceId === proposed.source?.documentId && b.blockId === proposed.source?.blockId);
  if (!block) fail(RequirementsErrorClass.AnchorInvalid, `来源块不存在: ${String(proposed.source?.blockId)}`);
  const quote = proposed.source?.quote ?? '';
  if (!quote.trim()) {
    fail(RequirementsErrorClass.QuoteNotFound, 'quote 缺失：每条要求必须指向原文');
  } else if (block && !normalizeForSearch(block.text).includes(normalizeForSearch(quote))) {
    fail(RequirementsErrorClass.QuoteNotFound, `quote 在来源块文本中不可检索: ${quote.slice(0, 60)}`);
  }
  if (block && proposed.source?.page !== undefined && block.anchor.kind === 'pdf' && block.anchor.page !== proposed.source.page) {
    fail(RequirementsErrorClass.AnchorInvalid, `页码与块锚点不一致: source.page=${proposed.source.page} anchor.page=${block.anchor.page}`);
  }

  // 来源锚点核验（与内容确认分离）
  const sourceVerified = errors.length === 0;

  // 内容一致性校验（仅当来源可核验时才有意义）
  const contentChecks: ContentCheck[] = [];
  if (sourceVerified) {
    contentChecks.push(checkValueAgainstQuote(proposed, quote));
    contentChecks.push(checkStrength(proposed, quote));
    if (proposed.unit) {
      const unitSeen = normalizeForSearch(quote).includes(proposed.unit)
        || (proposed.unit === 'pt' && /号|磅/.test(quote))
        || (proposed.unit === '元' && /万|亿|人民币/.test(quote));
      contentChecks.push(unitSeen
        ? { field: 'unit', status: ContentCheckStatus.Consistent }
        : { field: 'unit', status: ContentCheckStatus.Unverifiable, detail: `单位 ${proposed.unit} 未在引文明确出现` });
    }
    for (const check of contentChecks) {
      if (check.status === ContentCheckStatus.Inconsistent) {
        fail(RequirementsErrorClass.SchemaInvalid, `内容一致性校验失败[${check.field}]: ${check.detail ?? ''}`);
      }
    }
  }

  // 状态判定：confirmed 仅当来源已核验 + 全部可确定项一致 + 无待复核项
  let status: ExtractionStatus;
  if (!sourceVerified) {
    status = ExtractionStatus.NeedsReview;
  } else if (proposed.origin === RequirementOrigin.Inferred) {
    status = ExtractionStatus.NeedsReview; // 推断项永不自动确认
  } else if (contentChecks.some(c => c.status !== ContentCheckStatus.Consistent)) {
    status = ExtractionStatus.NeedsReview;
  } else {
    status = ExtractionStatus.Confirmed;
  }

  const requirement: Requirement = {
    ...proposed,
    sourceVerified,
    contentChecks,
    extractionStatus: status,
    verification: { method: VerificationMethod.ManualReview, status: VerificationStatus.NotChecked },
  };
  return { requirement, errors };
}

export function validateRequirementIds(requirements: readonly Requirement[]): TaskError[] {
  const seen = new Set<string>();
  const errors: TaskError[] = [];
  for (const requirement of requirements) {
    if (seen.has(requirement.id)) {
      errors.push({
        stage: RequirementsTaskStage.Validate,
        errorClass: RequirementsErrorClass.SchemaInvalid,
        message: `requirement id 重复: ${requirement.id}`,
        retryable: false,
        requirementId: requirement.id,
      });
    }
    seen.add(requirement.id);
  }
  return errors;
}