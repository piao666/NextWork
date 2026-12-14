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
  SourceBlockType,
  SourceDocumentRole,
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

/**
 * 从引文提取实际出现的字号（pt），按**完整词**解析（审查 E + 复核 P0-3）。
 * 只有「X号」（如「四号」）或「小X」（如「小四」，可省略「号」）才构成字号词元；
 * 孤立的「四」（如「第四章」）不是字号，跳过。
 */
export function extractFontSizePts(quote: string): number[] {
  const pts: number[] = [];
  const re = /(小)?([初一二三四五六七八])(号)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(quote)) !== null) {
    const isSmall = m[1] === '小';
    const hasHao = m[3] === '号';
    if (!isSmall && !hasHao) continue; // 孤立数字字（第四章）非字号词元
    const key = isSmall ? `小${m[2]}` : `${m[2]}号`;
    const pt = CN_FONT_SIZE_PT[key];
    if (pt !== undefined) pts.push(pt);
  }
  return pts;
}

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

/** 按 subject 判断值的语义类型（复核 P0-3：按 subject 区分编号/数值/字号/日期）。 */
function valueKind(subject: string): 'identifier' | 'font_size' | 'field' | 'date' | 'general' {
  if (subject.startsWith('field.')) return 'field';
  if (subject === 'body.font_size' || subject.endsWith('.font_size')) return 'font_size';
  if (/(编号|号码|代码|编码|code|number|no\.?|序列号)/i.test(subject)) return 'identifier';
  if (/(截止|期限|日期|deadline|date|time|时间)/i.test(subject)) return 'date';
  return 'general';
}

/** 统一数值校验：数字串与 number 走同一方向/量纲/对象路径（复核 P0-3）。 */
function checkNumericValue(
  proposed: ProposedRequirement,
  numericValue: number,
  quote: string,
): ContentCheck {
  const { operator, unit } = proposed;
  const base = submittedBaseValue(numericValue, unit);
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
  // 字号仅按完整词元消费（复核 P0-3）：不再用 includes 子串匹配
  const fontPts = extractFontSizePts(quote);
  if (fontPts.some(pt => Math.abs(pt - numericValue) < 1e-9)) {
    return { field: 'value', status: ContentCheckStatus.Consistent, detail: `引文字号 ${numericValue}pt 与提交值一致` };
  }
  if (candidates.length > 0 || fontPts.length > 0) {
    return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `提交值 ${base} 与引文数值 ${candidates.join('|')}${fontPts.length > 0 ? ` 或字号 ${fontPts.join('|')}pt` : ''} 不一致` };
  }
  return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '引文无可提取数值，需人工复核' };
}

/** 提取引文中的编号/代码词元（复核 P0-3）：完整词元，含前导零/分隔符。 */
function extractIdentifierTokens(quote: string): string[] {
  const tokens: string[] = [];
  const re = /(?:^|[^A-Za-z0-9])([A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*)(?=[^A-Za-z0-9]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(quote)) !== null) {
    tokens.push(m[1]);
  }
  return tokens;
}

function checkValueAgainstQuote(
  proposed: ProposedRequirement,
  quote: string,
): ContentCheck {
  const { operator, value } = proposed;
  const kind = valueKind(proposed.subject);
  if (operator === RequirementOperator.Exists) {
    return { field: 'value', status: ContentCheckStatus.Consistent, detail: 'exists 操作符无值校验' };
  }
  if (operator === RequirementOperator.Custom || value === undefined || value === null) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '语义值无法确定性核验，需人工复核' };
  }
  // 复核 P0-3：空值不得通过任何存在性/字符串检查
  if (typeof value === 'string' && value.trim() === '') {
    return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: '值为空字符串，不得作为确定性校验通过' };
  }
  const normalizedQuote = normalizeForSearch(quote);

  // field.*：值填对与否归 verify 层字段定位检查（方案 §4.2）。提取层尽力校验：
  // 值能在来源引文自洽（数值或字符串存在）→ consistent；否则 unverifiable（可能是产物侧
  // 存在性 needle，不因找不到就判 inconsistent 拒绝落库）。空值一律拦截。
  if (kind === 'field') {
    if (typeof value === 'string' && value.trim() === '') {
      return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: 'field.* 值为空字符串，不得作为确定性校验通过' };
    }
    if (typeof value === 'number') {
      const candidates = extractQuoteNumbers(quote);
      return candidates.some(c => Math.abs(c - value) < 1e-9)
        ? { field: 'value', status: ContentCheckStatus.Consistent, detail: 'field 值见于来源引文' }
        : { field: 'value', status: ContentCheckStatus.Unverifiable, detail: 'field 值未见于来源引文（可能是产物存在性 needle，填对与否归回验层）' };
    }
    const str = String(value).trim();
    if (/^(0|[1-9]\d*)(\.\d+)?$/.test(str)) {
      const candidates = extractQuoteNumbers(quote);
      return candidates.some(c => Math.abs(c - Number(str)) < 1e-9)
        ? { field: 'value', status: ContentCheckStatus.Consistent, detail: 'field 值见于来源引文' }
        : { field: 'value', status: ContentCheckStatus.Unverifiable, detail: 'field 值未见于来源引文（可能是产物存在性 needle，填对与否归回验层）' };
    }
    return normalizeForSearch(quote).includes(str)
      ? { field: 'value', status: ContentCheckStatus.Consistent, detail: 'field 值见于来源引文' }
      : { field: 'value', status: ContentCheckStatus.Unverifiable, detail: 'field 值未见于来源引文（可能是产物存在性 needle，填对与否归回验层）' };
  }

  if (typeof value === 'string') {
    const str = value.trim();

    // 日期型：严格精度对齐（复核 P0-3 time）
    if (kind === 'date') {
      const re = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}(?::\d{2})?))?$/;
      const m = re.exec(str);
      if (m) {
        const quoteDates = extractQuoteDates(quote);
        const submittedHasMinute = Boolean(m[2]);
        const ok = quoteDates.some(d => d === str);
        if (ok) return { field: 'value', status: ContentCheckStatus.Consistent, detail: '日期与引文一致' };
        if (submittedHasMinute) {
          // 提交含时间（分或秒），须与引文时间完全一致；秒级不匹配即不一致
          return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文日期=${quoteDates.join('|') || '无'}，提交 ${str} 时间不匹配` };
        }
        // 提交仅日期：引文含时间则不能确认
        const quoteHasTime = quoteDates.some(d => d.includes('T'));
        if (quoteHasTime) {
          return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: `引文含时间（${quoteDates.join('|')}），提交仅日期不能确认一致` };
        }
        const okDate = quoteDates.some(d => d === str);
        return okDate
          ? { field: 'value', status: ContentCheckStatus.Consistent, detail: '日期与引文一致' }
          : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文日期=${quoteDates.join('|') || '无'}` };
      }
      return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '日期格式无法解析，需人工复核' };
    }

    // 字号：完整词元（复核 P0-3）
    if (kind === 'font_size') {
      const quotePts = extractFontSizePts(quote);
      if (quotePts.length === 0) {
        return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '引文无可识别字号，需人工复核' };
      }
      const targetPts = str in CN_FONT_SIZE_PT
        ? [CN_FONT_SIZE_PT[str]]
        : /^\d+(\.\d+)?$/.test(str) ? [Number(str)] : [];
      if (targetPts.length === 0) {
        return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '字号值无法解析，需人工复核' };
      }
      return quotePts.includes(targetPts[0])
        ? { field: 'value', status: ContentCheckStatus.Consistent, detail: `引文字号与提交 ${str} 一致` }
        : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文字号（${quotePts.join('|')}pt）与提交 ${str} 不符` };
    }

    // 编号：逐字保真，完整词元相等（001.50 ≠ 1.5）
    if (kind === 'identifier') {
      return extractIdentifierTokens(quote).includes(str)
        ? { field: 'value', status: ContentCheckStatus.Consistent, detail: '编号逐字见于引文' }
        : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `编号 ${str} 未逐字见于引文` };
    }

    // ISO 日期（非 date subject 但仍可能提交日期值）：保留原逻辑
    const isoMatch = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2})?/.exec(str);
    if (isoMatch) {
      const quoteDates = extractQuoteDates(quote);
      const quoteHasTime = quoteDates.some(d => d.includes('T'));
      const submittedHasTime = Boolean(isoMatch[2]);
      if (quoteHasTime && !submittedHasTime) {
        return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: `引文含时间（${quoteDates.join('|')}），提交仅日期不能确认一致` };
      }
      const ok = quoteDates.some(d => d === str || (d.startsWith(isoMatch[1]) && (!isoMatch[2] || d.includes(isoMatch[2]))));
      return ok
        ? { field: 'value', status: ContentCheckStatus.Consistent, detail: '日期与引文一致' }
        : {
          field: 'value',
          status: quoteDates.length > 0 ? ContentCheckStatus.Inconsistent : ContentCheckStatus.Unverifiable,
          detail: `引文日期=${quoteDates.join('|') || '无'}`,
        };
    }

    // 一般字符串：若是规范数字串，走统一数值校验；否则逐字存在性
    if (/^(0|[1-9]\d*)(\.\d+)?$/.test(str)) {
      return checkNumericValue(proposed, Number(str), quote);
    }
    return normalizedQuote.includes(normalizeForSearch(str))
      ? { field: 'value', status: ContentCheckStatus.Consistent, detail: '字符串值见于引文' }
      : { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '字符串值未逐字见于引文（可能是归一化/换算），需人工复核' };
  }

  if (typeof value === 'boolean') {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '布尔语义无法确定性核验' };
  }

  // number：字号 subject 用完整词元；其余走统一数值校验
  if (kind === 'font_size') {
    const quotePts = extractFontSizePts(quote);
    if (quotePts.length === 0) {
      return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '引文无可识别字号，需人工复核' };
    }
    return quotePts.includes(value)
      ? { field: 'value', status: ContentCheckStatus.Consistent, detail: `引文字号 ${value}pt 与提交值一致` }
      : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文字号（${quotePts.join('|')}pt）与提交 ${value}pt 不符` };
  }
  return checkNumericValue(proposed, value, quote);
}

// 义务/豁免/禁止/允许 极性（审查 E + 复核 P0-3）。
const EXEMPT_MARKERS = /(无须|无需|不必|免于|除非|不需|可免)/;
const PROHIBIT_MARKERS = /(不得|禁止|严禁|不可)/;
// 「可」表示允许，不是义务（「可提交」「可延期」）；复合词中的「应」不构成义务（负向后顾排除）。
const PERMIT_MARKERS = /(可提交|可延期|可免除|可不|可以选择|可自行|可另行)/;
const OBLIGATE_MARKERS = /(?<![供相适效反呼答对回响])应|必须|应当|务必|须|不得|禁止|严禁/;
const RECOMMENDED_MARKERS = /(宜|建议|参考|鼓励)/;

/** 分句主体识别（复核 P0-3 actor）：如「乙方」「甲方」等；无明确主体返回 null。 */
const SUBJECT_MARKERS = /(甲方|乙方|投标人|供应商|招标人|中标人|承包人|发包人|受托方|委托方|采购人)/;

/** 把一个义务引文按分句切分（。；，等）。 */
function splitClauses(quote: string): string[] {
  return quote.split(/[。；，;]/).map(s => s.trim()).filter(Boolean);
}

function checkStrength(proposed: ProposedRequirement, quote: string): ContentCheck {
  const description = proposed.description?.trim() ?? '';
  if (proposed.strength === RequirementStrength.Mandatory) {
    if (EXEMPT_MARKERS.test(quote)) {
      return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文含豁免/否定表述（无须、无需、不必、免于、除非），不得据此确认强制性' };
    }
    // 允许表述（可提交/可延期）不构成强制义务
    if (PERMIT_MARKERS.test(quote)) {
      return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文为允许表述（可…），不构成强制义务' };
    }
    // 禁止 vs 正向义务极性冲突：引文「不得X」，描述却「必须X」→ 语义相反
    if (PROHIBIT_MARKERS.test(quote) && /(必须|应当|务必|须(?![无]))/.test(description)) {
      return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文为禁止表述（不得…），与描述的正向义务（必须…）极性相反，不得确认' };
    }
    // 主体绑定：描述/主题内含明确主体时，该主体分句须有义务词，否则「甲方须」不能扩展到「乙方」。
    const subjectHint = (description + ' ' + proposed.subject).match(SUBJECT_MARKERS);
    if (subjectHint) {
      const subject = subjectHint[1];
      const clauses = splitClauses(quote);
      const subjectClause = clauses.find(c => c.includes(subject));
      if (subjectClause && !OBLIGATE_MARKERS.test(subjectClause)) {
        return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: `主体 ${subject} 所在分句无义务性表述，不得据此确认强制` };
      }
    }
    return OBLIGATE_MARKERS.test(quote)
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

/**
 * 来源权威（审查 E + 复核 P0-3）：样本/业务数据/待审稿/未知来源，或 domain_default/template_observation
 * 起源，不能自行升级为强制标准。省略角色得到的 unknown 同样不确认强制项。
 */
const NON_AUTHORITATIVE_ROLES = new Set<SourceDocumentRole>([
  SourceDocumentRole.Sample,
  SourceDocumentRole.BusinessData,
  SourceDocumentRole.ReviewTarget,
  SourceDocumentRole.Unknown,
]);
const NON_EXPLICIT_ORIGINS = new Set<RequirementOrigin>([
  RequirementOrigin.DomainDefault,
  RequirementOrigin.TemplateObservation,
]);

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
  // 复核 P0-4：表级展示文本不能当连续引文，要求单元格证据（block.type === 'table' 拒绝）
  if (block && block.type === SourceBlockType.Table) {
    fail(RequirementsErrorClass.AnchorInvalid, '表级块是概览展示，不得作为连续引文锚点；引用须落到单元格（cell）块');
  }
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
    // 来源权威（审查 E）：样本/业务数据/待审稿来源与默认/模板观察起源不能作为强制判据
    if (proposed.strength === RequirementStrength.Mandatory
      && (NON_AUTHORITATIVE_ROLES.has(doc.role) || NON_EXPLICIT_ORIGINS.has(proposed.origin))) {
      contentChecks.push({
        field: 'authority',
        status: ContentCheckStatus.Unverifiable,
        detail: '来源权威不足：样本/业务数据/待审稿来源或默认/模板观察起源不能作为强制判据，须人工确认',
      });
    }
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