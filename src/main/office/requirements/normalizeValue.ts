import type { ProposedRequirement } from '../../../shared/office/requirements/types';

export const TWIPS_PER_MM = 1440 / 25.4;
const lengths: ReadonlyMap<string, number> = new Map(Object.entries({
  mm: 1, 毫米: 1, cm: 10, 厘米: 10, m: 1000, 米: 1000,
  inch: 25.4, in: 25.4, 英寸: 25.4, pt: 25.4 / 72, 磅: 25.4 / 72, twips: 1 / TWIPS_PER_MM,
}));
const money: ReadonlyMap<string, number> = new Map(Object.entries({ 元: 1, 万元: 1e4, 亿元: 1e8 }));

export function numericValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value.trim())) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

export function lengthToMm(value: number, unit?: string): number | null {
  const factor = lengths.get(unit?.trim().toLowerCase() ?? '');
  return factor === undefined ? null : value * factor;
}

export function quantity(value: number, unit = '') {
  const key = unit.trim().toLowerCase();
  const mm = lengthToMm(value, key);
  if (mm !== null) return { value: mm, dimension: 'mm' };
  const factor = money.get(key);
  if (factor !== undefined) return { value: value * factor, dimension: '元' };
  return { value, dimension: key === '％' ? '%' : key };
}

export function isIdentifier(subject: string): boolean {
  return /编号|号码|代码|编码|序列号|(?:^|[._-])(?:id|code|number|no)($|[._-])/i.test(subject);
}

export function comparableValue(r: Pick<ProposedRequirement, 'subject' | 'value' | 'unit'>) {
  if (isIdentifier(r.subject)) return null;
  const number = numericValue(r.value);
  return number === null ? null : quantity(number, r.unit);
}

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

/** 引文中的日期 → ISO（YYYY-MM-DD）；含时间时附 T HH:mm。 */
export function extractQuoteDates(quote: string): string[] {
  const out: string[] = [];
  const re = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?(?:\s*(上午|下午|晚上)?\s*(\d{1,2})\s*(?:[时点]\s*(\d{1,2})?\s*分?(?:\s*(\d{1,2})\s*秒)?|[:：](\d{2})(?:[:：](\d{2}))?))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(quote)) !== null) {
    const date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    if (m[5]) {
      let hour = Number(m[5]);
      if ((m[4] === '下午' || m[4] === '晚上') && hour < 12) hour += 12;
      const minute = m[6] ?? m[8] ?? '0';
      const second = m[7] ?? m[9];
      if (hour > 23 || Number(minute) > 59 || Number(second ?? 0) > 59) continue;
      const time = String(hour).padStart(2, '0') + ':' + minute.padStart(2, '0');
      out.push(date + 'T' + time + (second ? ':' + second.padStart(2, '0') : ''));
    } else {
      out.push(date);
    }
  }
  return out;
}

/** 提取引文中的编号/代码词元（复核 P0-3）：完整词元，含前导零/分隔符。 */
export function extractIdentifierTokens(quote: string): string[] {
  const tokens: string[] = [];
  const re = /(?:^|[^A-Za-z0-9])([A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*)(?=[^A-Za-z0-9]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(quote)) !== null) {
    tokens.push(m[1]);
  }
  return tokens;
}

const WITH_UNIT = /(-?\d+(?:\.\d+)?|[零〇一壹二贰两三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万萬亿億]+)\s*(万元|亿元|元|毫秒|秒|分钟|小时|天|日|个月|年|毫米|厘米|米|磅|英寸|twips|mm|cm|inch|pt|in|m|%|％|个|项|份|页|件)/gi;

export function quoteQuantities(quote: string) {
  const result = [];
  for (const [, raw, unit] of quote.matchAll(WITH_UNIT)) {
    const num = numericValue(raw) ?? chineseNumberToValue(raw);
    if (num !== null) result.push({ ...quantity(num, unit), unit, raw: num });
  }
  return result;
}

export function inferredUnit(r: ProposedRequirement, quote: string): string | undefined {
  if (r.unit !== undefined || isIdentifier(r.subject)) return r.unit;
  const value = numericValue(r.value);
  if (value === null) return undefined;
  const quantities = quoteQuantities(quote);
  if (quantities.length !== 1) return undefined;
  const [q] = quantities;
  if (value === q.raw) return q.unit;
  return value === q.value ? q.dimension : undefined;
}
