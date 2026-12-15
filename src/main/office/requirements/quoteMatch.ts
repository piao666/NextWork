/** Graded quote matching, complementary to normalizeValue's numeric/font/unit logic. */
const PAGE_BREAK_SENTINEL = '[[PAGE_BREAK]]';
const ELLIPSIS_PATTERN = /\.{3}|…/;
const MAX_GAP_CHARS = 5_000;
const HAS_WORD = /[\p{L}\p{N}]/u;

const DIGIT_CHAR = /^\p{N}$/u;
const PUNCTUATION_CHAR = /^\p{P}$/u;
const SYMBOL_CHAR = /^\p{S}$/u;
const CURRENCY_CHAR = /^\p{Sc}$/u;
const WHITESPACE_CHAR = /^\s$/u;
const PERCENT_MARKS = new Set(['%', '％', '‰', '‱', '′', '″', '‴']);
const SIGN_MARKS = new Set(['-', '‐', '‑', '‒', '–', '—', '―', '−', '﹣', '－', '+', '＋']);
const DECIMAL_MARKS = new Set(['.', '．', ',']);
const NUMERIC_SYMBOL_CHAR = /^[\p{Sc}\p{Sm}%％‰‱°℃℉′″‴]$/u;
const DIGIT_IN_TEXT = /\p{N}/u;

interface NormalizeOptions {
  lower?: boolean;
  stripPunctuation?: boolean;
  joinLineEndHyphens?: 'keep' | 'drop';
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && DIGIT_CHAR.test(char);
}

function nextNonSpace(chars: readonly string[], from: number): number {
  let index = from;
  while (index < chars.length && WHITESPACE_CHAR.test(chars[index])) index++;
  return index;
}

function prevNonSpace(chars: readonly string[], from: number): number {
  let index = from;
  while (index >= 0 && WHITESPACE_CHAR.test(chars[index])) index--;
  return index;
}

/**
 * Punctuation normalization must not erase meaning-bearing marks in numeric or
 * symbolic expressions: decimal points, signs, grouping/list separators, percent
 * marks and currency/math/unit symbols. Other punctuation remains insignificant.
 */
function isMeaningfulMark(chars: readonly string[], index: number): boolean {
  const char = chars[index];
  if (SYMBOL_CHAR.test(char) || PERCENT_MARKS.has(char)) return true;
  if (!PUNCTUATION_CHAR.test(char)) return false;

  const prev = prevNonSpace(chars, index - 1);
  const next = nextNonSpace(chars, index + 1);
  const hasDigitBefore = prev >= 0 && isDigit(chars[prev]);
  const hasDigitAfter = next < chars.length && isDigit(chars[next]);
  if (hasDigitBefore && hasDigitAfter) return true;
  if (SIGN_MARKS.has(char)) {
    if (hasDigitAfter) return true;
    // Keep a sign in front of a currency amount as well, e.g. "-$5".
    if (next < chars.length && CURRENCY_CHAR.test(chars[next])) {
      const afterCurrency = nextNonSpace(chars, next + 1);
      return afterCurrency < chars.length && isDigit(chars[afterCurrency]);
    }
    return false;
  }
  // A leading decimal mark (".5" / ",5") must not collapse into "5".
  return DECIMAL_MARKS.has(char) && hasDigitAfter && !hasDigitBefore;
}

function stripInsignificantPunctuation(text: string): string {
  const chars = Array.from(text);
  let out = '';
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index];
    const isSpace = WHITESPACE_CHAR.test(char);
    const isMark = PUNCTUATION_CHAR.test(char) || SYMBOL_CHAR.test(char);
    if (!isSpace && !isMark) {
      out += char;
      continue;
    }
    if (!isSpace && isMeaningfulMark(chars, index)) out += char;
  }
  return out;
}

function normalizeQuote(text: string, options: NormalizeOptions): string {
  let out = text.replace(/\r\n?/g, '\n');
  if (options.joinLineEndHyphens) {
    const keep = options.joinLineEndHyphens === 'keep';
    out = out.replace(/([-\u2010\u2011\u00ad])[^\S\n\r]*[\n\r]+\s*/g, (_match, hyphen: string) => keep ? hyphen : '');
  }
  out = out.replace(/\s+/g, ' ').trim();
  if (options.lower) out = out.toLowerCase();
  if (options.stripPunctuation) out = stripInsignificantPunctuation(out);
  return out;
}

const TIERS: NormalizeOptions[] = [
  {},
  { lower: true },
  { lower: true, stripPunctuation: true },
  { lower: true, joinLineEndHyphens: 'keep' },
  { lower: true, joinLineEndHyphens: 'drop' },
  { lower: true, stripPunctuation: true, joinLineEndHyphens: 'drop' },
];

function segmentsOf(quote: string): string[] {
  return quote
    .split(/\[\[PAGE_BREAK\]\]|\.{3}|…/)
    .map(segment => segment.trim())
    .filter(segment => HAS_WORD.test(segment));
}

function isNumericSymbol(char: string): boolean {
  return NUMERIC_SYMBOL_CHAR.test(char);
}

function previousNonSpaceIndex(text: string, from: number): number {
  let index = from;
  while (index >= 0 && WHITESPACE_CHAR.test(text.charAt(index))) index--;
  return index;
}

function nextNonSpaceIndex(text: string, from: number): number {
  let index = from;
  while (index < text.length && WHITESPACE_CHAR.test(text.charAt(index))) index++;
  return index;
}

/**
 * A quote may not match only a fragment of a source numeric/symbolic token: "5"
 * must not locate inside "-5"/"1.5"/"$5", and "50" must not locate inside "50%".
 * Plain punctuation and units after a number stay outside this check so ordinary
 * exact-substring quotes keep working.
 */
function isBoundarySafe(text: string, start: number, end: number): boolean {
  const matched = text.slice(start, end);
  if (!DIGIT_IN_TEXT.test(matched)) return true;
  const first = text.charAt(start);
  const last = text.charAt(end - 1);
  const startsNumeric = isDigit(first) || SIGN_MARKS.has(first) || DECIMAL_MARKS.has(first)
    || isNumericSymbol(first) || PERCENT_MARKS.has(first);
  const endsNumeric = isDigit(last) || isNumericSymbol(last) || PERCENT_MARKS.has(last);
  if (startsNumeric) {
    const prev = previousNonSpaceIndex(text, start - 1);
    if (prev >= 0) {
      const before = text.charAt(prev);
      if (isDigit(before) || SIGN_MARKS.has(before) || isNumericSymbol(before) || PERCENT_MARKS.has(before)) return false;
      const prevPrev = previousNonSpaceIndex(text, prev - 1);
      if (prevPrev >= 0 && PUNCTUATION_CHAR.test(before) && isDigit(text.charAt(prevPrev))) return false;
    }
  }
  if (endsNumeric) {
    const next = nextNonSpaceIndex(text, end);
    if (next < text.length) {
      const after = text.charAt(next);
      if (isDigit(after) || isNumericSymbol(after) || PERCENT_MARKS.has(after)) return false;
      const nextNext = nextNonSpaceIndex(text, next + 1);
      if (nextNext < text.length && PUNCTUATION_CHAR.test(after) && isDigit(text.charAt(nextNext))) return false;
    }
  }
  return true;
}

function hasOccurrence(haystack: string, needle: string): boolean {
  const last = haystack.length - needle.length;
  let from = 0;
  while (from <= last) {
    const position = haystack.indexOf(needle, from);
    if (position < 0) return false;
    if (isBoundarySafe(haystack, position, position + needle.length)) return true;
    from = position + 1;
  }
  return false;
}

function occurrencesOf(haystack: string, needle: string): number[] {
  const positions: number[] = [];
  const last = haystack.length - needle.length;
  let from = 0;
  while (from <= last) {
    const position = haystack.indexOf(needle, from);
    if (position < 0) break;
    if (isBoundarySafe(haystack, position, position + needle.length)) positions.push(position);
    from = position + 1;
  }
  return positions;
}

function matchesSegments(source: string, segments: readonly string[], options: NormalizeOptions): boolean {
  const normalizedSource = normalizeQuote(source, options);
  if (!normalizedSource) return false;
  const needles: string[] = [];
  for (const segment of segments) {
    const needle = normalizeQuote(segment, options);
    if (!needle) return false;
    needles.push(needle);
  }
  if (needles.length === 1) return hasOccurrence(normalizedSource, needles[0]);

  // Dynamic programming over segment occurrences: `reachable` keeps every start
  // offset of the previous segment that completes a valid prefix. Retaining all
  // reachable offsets (instead of the greedy earliest one) lets repeated text
  // resume at a later occurrence; each segment is scanned once and each offset
  // is considered once per segment, so there is no exponential backtracking.
  let reachable = occurrencesOf(normalizedSource, needles[0]);
  for (let index = 1; index < needles.length; index++) {
    if (!reachable.length) return false;
    const previousLength = needles[index - 1].length;
    const occurrences = occurrencesOf(normalizedSource, needles[index]);
    if (!occurrences.length) return false;
    const nextReachable: number[] = [];
    let left = 0;
    for (const position of occurrences) {
      const minPrevious = position - previousLength - MAX_GAP_CHARS;
      while (left < reachable.length && reachable[left] < minPrevious) left++;
      if (left >= reachable.length) break;
      if (reachable[left] <= position - previousLength) nextReachable.push(position);
    }
    reachable = nextReachable;
  }
  return reachable.length > 0;
}

/**
 * True when `quote` occurs verbatim, or after whitespace/case/punctuation normalization,
 * or with line-end hyphenation joined. Quotes abbreviated with `...`/`…` (or Mike's
 * page-break sentinel) verify each non-empty segment in document order within a bounded gap.
 * Punctuation normalization preserves value-bearing marks (decimal/sign/grouping,
 * percent and currency/math/unit symbols) so distinct values never collapse together.
 */
export function quoteMatchesText(source: string, quote: string): boolean {
  if (!source || !quote) return false;
  if (quote.includes(PAGE_BREAK_SENTINEL) || ELLIPSIS_PATTERN.test(quote)) {
    const segments = segmentsOf(quote);
    if (!segments.length) return false;
    return TIERS.some(options => matchesSegments(source, segments, options));
  }
  if (hasOccurrence(source, quote)) return true;
  return TIERS.some(options => matchesSegments(source, [quote], options));
}
