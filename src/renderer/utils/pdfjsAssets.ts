/**
 * pdfjs 运行时资源配置。
 *
 * 两条渲染链路（artifact 预览的 DocumentRenderer、文件库缩略图的 libraryThumbnail）
 * 必须共用这里的配置：只要漏掉 cMapUrl，未嵌入字形的中文 PDF（ReportLab 的
 * `UnicodeCIDFont("STSong-Light")` 这类 CID 字体）就会渲染成「只有表格线、没有文字」——
 * pdfjs 在 BaseCMapReaderFactory.fetch 里发现 baseUrl 为空时直接抛
 * "Ensure that the `cMapUrl` and `cMapPacked` API parameters are provided."。
 */

/** 解析打包/开发两种模式下 pdfjs 静态资源（cmaps、standard_fonts）的 URL。 */
export function getPdfJsAssetUrl(assetPath: string): string {
  if (import.meta.env.DEV) {
    return new URL(`/pdfjs/${assetPath}`, window.location.origin).href;
  }

  // 打包后页面（index.html / library-thumbnail.html）位于 dist/ 根，
  // dist/pdfjs/ 由 vite.config.ts 的 pdfjs-static-assets 插件产出，两者同级。
  //
  // 这里必须用纯字符串拼接：写成 new URL(`../pdfjs/${assetPath}`, import.meta.url)
  // 会被 vite 当成待解析的静态资源引用，构建后变成
  //   new URL(({}).assign({})[`../pdfjs/${assetPath}`], import.meta.url)
  // 即 undefined 映射，运行期解析成 ".../dist/assets/undefined"，
  // 导致 CMap 全部 404、中文 PDF 预览「只有表格线没有文字」。
  const docBase = document.baseURI;
  const docDir = docBase.slice(0, docBase.lastIndexOf('/') + 1);
  return `${docDir}pdfjs/${assetPath}`;
}

/** pdfjs worker 脚本地址（vite 会按 ?url 后缀把该文件作为资源产出）。 */
export function getPdfJsWorkerSrc(): string {
  return new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).href;
}

/**
 * getDocument 的公共参数。所有 pdfjs 渲染入口都应展开这些配置，
 * 否则中文 PDF 会出现「有线无字」。
 */
export function getPdfJsDocumentOptions(): {
  cMapUrl: string;
  cMapPacked: boolean;
  standardFontDataUrl: string;
  disableFontFace: boolean;
  useSystemFonts: boolean;
} {
  return {
    cMapUrl: getPdfJsAssetUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: getPdfJsAssetUrl('standard_fonts/'),
    disableFontFace: false,
    useSystemFonts: true,
  };
}