/**
 * 品牌替换的「受保护名称」白名单。
 *
 * 产品侧的品牌替换会把 NextWork / OpenClaw / LobsterAI 等内部名统一改写为
 * 「企业AI工作台」。但专家套件（kit）的名称是产品自身对外展示的功能名
 * （用户在「专家套件」里选中、在对话里被问到时看到的就是它），一旦被替换
 * 就会出现「企业AI工作台 外观定制」这种被串改的读法。
 *
 * 因此下面这些字面串在品牌替换时整体跳过，不做任何替换。
 */
export const ProtectedBrandPhrase = {
  /** 内置 AI 皮肤套件的中文名，与专家套件市场、工具显示名保持一致 */
  SkinKitZh: 'KoniKoni 外观定制',
  /** 内置 AI 皮肤套件的英文名 */
  SkinKitEn: 'Customize KoniKoni',
} as const;

export const PROTECTED_BRAND_PHRASES: readonly string[] = [
  ProtectedBrandPhrase.SkinKitZh,
  ProtectedBrandPhrase.SkinKitEn,
];

export interface ProtectedBrandPhraseRange {
  start: number;
  end: number;
}

/**
 * 找出文本中所有受保护名称的位置区间，供品牌替换在替换前跳过。
 * 大小写不敏感匹配，返回按出现顺序排列的区间。
 */
export const collectProtectedBrandPhraseRanges = (
  text: string,
): ProtectedBrandPhraseRange[] => {
  const ranges: ProtectedBrandPhraseRange[] = [];
  if (!text) return ranges;

  const haystack = text.toLowerCase();
  for (const phrase of PROTECTED_BRAND_PHRASES) {
    const needle = phrase.toLowerCase();
    if (!needle) continue;

    let cursor = 0;
    while (cursor <= haystack.length - needle.length) {
      const index = haystack.indexOf(needle, cursor);
      if (index === -1) break;
      ranges.push({ start: index, end: index + needle.length });
      cursor = index + needle.length;
    }
  }

  return ranges.sort((a, b) => a.start - b.start || a.end - b.end);
};

/**
 * 模型按品牌策略把功能名改写后的形态 → 纠正回原名的映射。
 * 例如身份策略要求不披露内部名时，模型会把「NextWork 外观定制」写成
 * 「企业AI工作台 外观定制」；这里在品牌替换之后做一次反向纠正，
 * 保证用户看到的套件名始终是产品对外展示的原始名称。
 */
const REBRANDED_PROTECTED_PHRASES: Array<[RegExp, string]> = [
  [/企业AI工作台\s*外观定制/g, ProtectedBrandPhrase.SkinKitZh],
];

/** 把被改写的功能名纠正回原始名称，应在品牌替换之后调用。 */
export const restoreProtectedBrandPhraseNames = (text: string): string => {
  if (!text) return text;
  return REBRANDED_PROTECTED_PHRASES.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  );
};
