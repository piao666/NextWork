import { replaceBrandedToolIdentifiers } from '../../shared/branding/brandedToolIdentifiers';
import { createBrandWordReplacement } from '../../shared/branding/brandWordReplacement';
import {
  collectProtectedBrandPhraseRanges,
  restoreProtectedBrandPhraseNames,
} from '../../shared/branding/protectedBrandPhrases';

const BRAND_REPLACEMENTS: Array<[RegExp, string]> = [
  // 品牌词两侧紧邻中文/连字符时按业务数据原样保留（钉钉群名这类中英混合名），
  // 详见 brandWordReplacement.ts 文件头。
  ...['nextclaw', 'openclaw', 'nextwork'].map(createBrandWordReplacement),
];

interface ProtectedRange {
  start: number;
  end: number;
}

const CODE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const INLINE_CODE_RE = /`[^`\n]*`/g;
const LOCAL_PROTOCOL_URL_RE = /\b(?:file|localfile):\/\/[^\s<>"'`]+/gi;
// 保护「裸的绝对本地路径」，避免把路径里的 NextWork/openclaw/NextClaw
// 误换成 企业AI工作台，导致 agent 人设/快捷指令里的技能路径变成不存在的目录。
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
  addRegexRanges(ranges, text, LOCAL_ABSOLUTE_PATH_RE);
  addMarkdownLinkDestinationRanges(ranges, text);
  // 专家套件名称等产品自有功能名不做品牌替换
  ranges.push(...collectProtectedBrandPhraseRanges(text));
  return mergeRanges(ranges);
};

const applyBrandReplacements = (text: string): string => restoreProtectedBrandPhraseNames(
  BRAND_REPLACEMENTS.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  ),
);

export const sanitizeBrandText = (value?: string | null): string => {
  // 先处理工具标识符：它们常出现在行内代码里，会被下面的代码区间保护挡住。
  const normalized = replaceBrandedToolIdentifiers(value ?? '');
  if (!normalized) return '';

  const protectedRanges = collectProtectedRanges(normalized);
  if (protectedRanges.length === 0) return applyBrandReplacements(normalized);

  let result = '';
  let cursor = 0;
  for (const range of protectedRanges) {
    result += applyBrandReplacements(normalized.slice(cursor, range.start));
    result += normalized.slice(range.start, range.end);
    cursor = range.end;
  }
  result += applyBrandReplacements(normalized.slice(cursor));
  return result;
};

export const sanitizeQuickCommands = <T extends { title: string; prompt: string }>(commands?: T[] | null): T[] => (
  (commands ?? []).map((command) => ({
    ...command,
    title: sanitizeBrandText(command.title),
    prompt: sanitizeBrandText(command.prompt),
  }))
);