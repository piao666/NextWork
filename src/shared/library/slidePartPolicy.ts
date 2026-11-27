/**
 * PPT 流水线写出的逐页 HTML（pptx 技能的中间产物）判定。
 *
 * 这些是工作零件而非交付物：分享时客户端会把 .pptx 在内存里转成 HTML，
 * 浮出单页 html 卡片只会添噪声（2026-11-26 诊断包 5b27e039：9 张中间页被
 * 显示成 9 个「单页 PPT」）。
 *
 * 文件名由模型自拟、不受控。纯 slideN.html 之外还会出现
 * slideN-<slug>.html / slideN_<slug>.html / slideN.<slug>.html /
 * slideN <slug>.html。要求 slide 后紧跟数字，避免误伤 slide-deck.html、
 * slides-overview.html 这类真正的交付页。
 *
 * 主进程入库闸（libraryIndexService.isExcludedPath）与渲染层展示闸
 * （artifactParser.isIgnoredArtifactPath）共用这一份判定，避免两侧规则漂移：
 * 只收渲染层的话「我的文件」列表仍会列出，只收主进程的话重启前窗口重扫
 * 仍会检出。
 */
const PPTX_SLIDE_PART_BASENAME_RE = /^slide\d+(?:[-_. ].*)?\.html$/i;

export const isPptxSlidePartBasename = (basename: string): boolean =>
  PPTX_SLIDE_PART_BASENAME_RE.test(basename);

export const isPptxSlidePartPath = (filePath: string): boolean => {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const lastSlash = normalized.lastIndexOf('/');
  const basename = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
  if (!basename) return false;
  return isPptxSlidePartBasename(basename);
};
