// 垂直对齐用 align-top，不是 align-middle。
//
// 徽标是 inline-flex，在 contentEditable（display: block）里按行内元素参与行内流。
// align-middle 对齐的是「这一行的中线」，而行盒高度取决于同行文本的 line-height：
// 本仓编辑器的文字走皮肤 token（--lobster-leading-promptLarge 之类），不同 DPI /
// 不同字体度量下算出来的行高差别很大。行高被拉长时，22px 的徽标就被 mid 拉到行盒
// 中间 —— 用户看到的就是「技能 tag 突然在左侧垂直居中了」，而且只在个别机器上复现
// （2026-10-30 ARM Mac 现场）。
//
// align-top 让徽标永远贴行盒顶部，行盒再高也不下沉；行高正常时（行盒被 22px 的
// 徽标自己撑起来）与 align-middle 的视觉效果一致，不会误伤其他机器。
export const PROMPT_CONTEXT_BADGE_CLASS = 'group mx-0.5 my-0.5 inline-flex h-[22px] max-w-[240px] items-center gap-1 rounded-[10px] px-2 py-[3px] align-top text-[13px] leading-[16px] transition-colors';

export const PROMPT_KIT_BADGE_CLASS = `${PROMPT_CONTEXT_BADGE_CLASS} bg-[rgba(22,119,255,0.15)] font-medium text-[#006AFF]`;

export const PROMPT_SKILL_BADGE_CLASS = `${PROMPT_CONTEXT_BADGE_CLASS} bg-[#E1E3E8] font-medium text-black hover:bg-[#E1E3E8] dark:bg-surface-raised dark:text-foreground dark:hover:bg-border`;
