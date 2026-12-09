import { replaceBrandedToolIdentifiers } from '../../shared/branding/brandedToolIdentifiers';
import {
  BRAND_WORD_REPLACEMENT,
  createBrandWordReplacement,
} from '../../shared/branding/brandWordReplacement';
import { ProductBrand } from '../../shared/branding/product';
import {
  collectProtectedBrandPhraseRanges,
  restoreProtectedBrandPhraseNames,
} from '../../shared/branding/protectedBrandPhrases';

// Display-only aliases. Never use this mapping for storage paths or IPC payloads.
const PRODUCT_DISPLAY_REPLACEMENTS: Array<[RegExp, string]> = [
  createBrandWordReplacement(ProductBrand.LegacyName),
  [/企业(?:级)?[ \t]*AI[ \t]*工作台/gi, ProductBrand.Name],
];

const USER_VISIBLE_BRAND_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\blobsterai-server\/([^\s`"'，。；：】【、】【】】）)\]}]+)/gi, '$1'],
  [/\blobsterai-server\b/gi, BRAND_WORD_REPLACEMENT],
  // 品牌词两侧紧邻中文/连字符时按业务数据原样保留（钉钉群名这类中英混合名），
  // 详见 brandWordReplacement.ts 文件头。
  ...['lobsterai', 'lobster', 'openclaw', 'nextclaw'].map(
    createBrandWordReplacement,
  ),
  ...PRODUCT_DISPLAY_REPLACEMENTS,
];

interface ProtectedRange {
  start: number;
  end: number;
}

const CODE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const INLINE_CODE_RE = /`[^`\n]*`/g;
const LOCAL_PROTOCOL_URL_RE = /\b(?:file|localfile):\/\/[^\s<>"'`]+/gi;
const WEB_URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Local paths may contain spaces. Be conservative about unquoted paths so
// copying a displayed diagnostic still yields the real filesystem path.
const LOCAL_PATH_WITH_SPACES_RE = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|Volumes|Applications|Library|home|mnt|media|tmp)\/)[^\r\n`"'<>|?*]+/g;
const LOCAL_OPENCLAW_PATH_RE = /(?:[A-Za-z]:[\\/]|\/)[^\n`"'<>]*?\bopenclaw\b[^\n`"'<>]*/gi;
// 保护「裸的绝对本地路径」（即使不含 openclaw 等品牌词），避免把路径里的
// NextWork/openclaw/lobster 误换成 KoniKoni，导致点击 shell.openPath 时路径不存在。
const LOCAL_ABSOLUTE_PATH_RE =
  /(?:[A-Za-z]:[\\/]|\/)[^\s`"'<>()[\]，。；：！？、】）)]*?[\\/][^\s`"'<>()[\]，。；：！？、】）)]+/g;

const findMarkdownLinkEnd = (input: string, start: number): number => {
  let depth = 1;
  for (let index = start; index < input.length; index += 1) {
    const char = input[index];
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
    if (char === '\n') return -1;
  }
  return -1;
};

const addRegexRanges = (ranges: ProtectedRange[], text: string, pattern: RegExp): void => {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
};

const addMarkdownLinkDestinationRanges = (ranges: ProtectedRange[], text: string): void => {
  let cursor = 0;
  while (cursor < text.length) {
    const openIndex = text.indexOf('](', cursor);
    if (openIndex === -1) return;

    const destStart = openIndex + 2;
    const destEnd = findMarkdownLinkEnd(text, destStart);
    if (destEnd === -1) {
      cursor = destStart;
      continue;
    }

    ranges.push({ start: destStart, end: destEnd });
    cursor = destEnd + 1;
  }
};

const mergeRanges = (ranges: ProtectedRange[]): ProtectedRange[] => {
  const sorted = ranges
    .filter(range => range.end > range.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: ProtectedRange[] = [];

  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (!last || range.start > last.end) {
      merged.push({ ...range });
      continue;
    }
    last.end = Math.max(last.end, range.end);
  }

  return merged;
};

const collectProtectedRanges = (text: string): ProtectedRange[] => {
  const ranges: ProtectedRange[] = [];
  addRegexRanges(ranges, text, CODE_BLOCK_RE);
  addRegexRanges(ranges, text, INLINE_CODE_RE);
  addRegexRanges(ranges, text, LOCAL_PROTOCOL_URL_RE);
  addRegexRanges(ranges, text, WEB_URL_RE);
  addRegexRanges(ranges, text, EMAIL_RE);
  addRegexRanges(ranges, text, LOCAL_PATH_WITH_SPACES_RE);
  addRegexRanges(ranges, text, LOCAL_OPENCLAW_PATH_RE);
  addRegexRanges(ranges, text, LOCAL_ABSOLUTE_PATH_RE);
  addMarkdownLinkDestinationRanges(ranges, text);
  // 专家套件名称等产品自有功能名不做品牌替换
  ranges.push(...collectProtectedBrandPhraseRanges(text));
  return mergeRanges(ranges);
};

const replaceVisibleText = (input: string, replacements: Array<[RegExp, string]>): string => {
  if (!input) return '';
  const apply = (value: string): string => restoreProtectedBrandPhraseNames(
    replacements.reduce(
      (result, [pattern, replacement]) => result.replace(pattern, replacement),
      restoreProtectedBrandPhraseNames(value),
    ),
  );
  const protectedRanges = collectProtectedRanges(input);
  if (protectedRanges.length === 0) return apply(input);

  let result = '';
  let cursor = 0;
  for (const range of protectedRanges) {
    result += apply(input.slice(cursor, range.start));
    result += input.slice(range.start, range.end);
    cursor = range.end;
  }
  result += apply(input.slice(cursor));
  return result;
};

// Only our previous product names are aliases here; third-party OpenClaw names
// in assistant prose must not be turned into our product name.
export const replaceProductBrandDisplayText = (text?: string | null): string => (
  text && /nextwork|企业/i.test(text) ? replaceVisibleText(text, PRODUCT_DISPLAY_REPLACEMENTS) : (text ?? '')
);

export const sanitizeUserVisibleBrandText = (text?: string | null): string => (
  replaceVisibleText(replaceBrandedToolIdentifiers(text ?? ''), USER_VISIBLE_BRAND_REPLACEMENTS)
);
