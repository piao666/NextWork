/**
 * Renderer-side document -> self-contained HTML snapshot for sharing.
 *
 * A shared document (pptx/docx/xlsx/markdown/text/pdf) is otherwise uploaded as
 * its raw binary, so the share page can only offer a download link. To render
 * it inline we pre-convert the document into a self-contained HTML string right
 * before upload, using the same browser renderers as the local preview
 * (pptx-preview / docx-preview / xlsx / pdfjs). The resulting HTML is sent to
 * the main process as a `data:text/html;base64,<...>` content, and the packager
 * emits an `index.html` archive the backend can render.
 *
 * This is intentionally decoupled from the on-screen DocumentRenderer: sharing
 * can be triggered without a mounted preview, so we render off-screen.
 */

// Resolved relative to avoid the katex `exports` map; `?raw` inlines the whole
// stylesheet (with .katex classes) into the self-contained share page.
import DOMPurify from 'dompurify';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
// @ts-ignore
import rehypeKatex from 'rehype-katex';
// @ts-ignore
import rehypeRaw from 'rehype-raw';
// @ts-ignore
import remarkMath from 'remark-math';

// @ts-ignore
import katexCss from '../../../../../node_modules/katex/dist/katex.min.css?raw';
import { i18nService } from '../../../services/i18n';
import { getPdfJsDocumentOptions, getPdfJsWorkerSrc } from '../../../utils/pdfjsAssets';
import { dataUrlToArrayBuffer } from '../renderers/documentFileContent';
import {
  getDocxExpectedPageCount,
  repaginateDocx,
  supplementDocxPageNumbers,
  waitForDocxLayout,
} from '../renderers/office/word/docxPagination';
import { extractSnapshotStyles, preprocessMarkdown, REMARK_GFM_NO_SINGLE_TILDE } from './markdownPreprocess';
import { freezePptxCharts } from './pptxChartSnapshot';
import { fixPptxData } from './pptxFix';
import { getPptxPresentationSlideOrder, reorderPptxPreviewSlides } from './pptxSlideOrder';
import { createSheetCellCssResolver } from './xlsxCellStyleSnapshot';

export interface DocumentSnapshotResult {
  html: string;
  warnings: string[];
}

export function getDocumentShareExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot).toLowerCase();
}

// Resolve the share extension from fileName, falling back to filePath when
// fileName carries no recognizable extension. The library sidebar builds
// share candidates with `fileName = item.title` (a display title without an
// extension, e.g. "DSH 介绍"); without this fallback the `||` short-circuit
// would mask the real `.md`/`.txt` in filePath, skip conversion entirely, and
// leave the packager to read a potentially stale file from disk.
function resolveDocumentShareExtension(fileName: string, filePath?: string): string {
  return getDocumentShareExtension(fileName) || (filePath ? getDocumentShareExtension(filePath) : '');
}

function dataUrlContentType(dataUrl: string): string {
  const match = dataUrl.match(/^data:([^;,]+)/);
  return match ? match[1].toLowerCase() : '';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(binary);
}

function base64DataUrl(buffer: ArrayBuffer, mime = 'text/html'): string {
  return `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`;
}

/**
 * Snapshot a document artifact into a self-contained HTML page.
 * `artifact.content` is the original document as a base64 data URL (binary);
 * fall back to reading `filePath` via `window.electron.dialog.readFileAsDataUrl`
 * when content is already Html or absent.
 */
export async function snapshotDocumentAsHtml(options: {
  fileName: string;
  content: string;
  filePath?: string;
}): Promise<DocumentSnapshotResult> {
  const extension = resolveDocumentShareExtension(options.fileName, options.filePath);
  const arrayBuffer = await resolveDocumentBuffer(options.content, options.filePath);
  if (!arrayBuffer) {
    return { html: '', warnings: ['Unable to read document content for sharing.'] };
  }

  if (extension === '.pptx') return snapshotPptx(options.fileName, arrayBuffer);
  if (extension === '.docx') return snapshotDocx(options.fileName, arrayBuffer);
  if (extension === '.xlsx' || extension === '.xls' || extension === '.xlsm' || extension === '.csv' || extension === '.tsv') {
    return snapshotXlsx(options.fileName, arrayBuffer);
  }
  if (extension === '.md' || extension === '.markdown') {
    return snapshotMarkdown(options.fileName, arrayBuffer, options.filePath);
  }
  if (extension === '.yaml' || extension === '.yml' || extension === '.txt') {
    return snapshotText(options.fileName, arrayBuffer);
  }
  if (extension === '.pdf') return snapshotPdf(options.fileName, arrayBuffer);

  // Everything else stays a raw file (backward compatible).
  return { html: '', warnings: [] };
}

const TEXT_SNAPSHOT_CSS = `
  body { margin: 0; background: #f5f6f8; padding: 24px 16px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
  pre { background: #fff; color: #24292f; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.10); padding: 20px 24px; margin: 0 auto; max-width: 860px; overflow-x: auto; font-size: 13px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
`;

// --- MARKDOWN ---------------------------------------------------------------

const MD_SNAPSHOT_CSS = `
  .md-snapshot { box-sizing: border-box; max-width: 900px; margin: 0 auto; background: #fff; border-radius: 10px; box-shadow: 0 2px 18px rgba(0,0,0,0.08); padding: 36px 44px; color: #1f2328; font-size: 15px; line-height: 1.75; overflow-wrap: break-word; word-break: break-word; white-space: pre-line; }
  .md-snapshot > :first-child { margin-top: 0 !important; }
  .md-snapshot > :last-child { margin-bottom: 0 !important; }
  .md-snapshot h1, .md-snapshot h2, .md-snapshot h3, .md-snapshot h4, .md-snapshot h5, .md-snapshot h6 { font-weight: 600; line-height: 1.3; margin: 24px 0 12px; color: #111827; }
  .md-snapshot h1 { font-size: 24px; padding-bottom: 8px; border-bottom: 2px solid #eaecef; }
  .md-snapshot h2 { font-size: 20px; padding-bottom: 6px; border-bottom: 1px solid #eaecef; }
  .md-snapshot h3 { font-size: 17px; }
  .md-snapshot h4 { font-size: 15.5px; }
  .md-snapshot p { margin: 12px 0; }
  .md-snapshot strong { font-weight: 600; }
  .md-snapshot a { color: #0969da; text-decoration: none; }
  .md-snapshot a:hover { text-decoration: underline; }
  .md-snapshot ul, .md-snapshot ol { margin: 12px 0; padding-left: 26px; }
  .md-snapshot li { margin: 4px 0; }
  .md-snapshot li > ul, .md-snapshot li > ol { margin: 4px 0; }
  .md-snapshot code { font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; font-size: 0.88em; background: #eff1f3; border-radius: 4px; padding: 2px 5px; color: #24292f; }
  .md-snapshot pre { background: #f6f8fa; border: 1px solid #e5e9ee; border-radius: 8px; padding: 14px 16px; overflow-x: auto; margin: 14px 0; line-height: 1.6; }
  .md-snapshot pre code { background: transparent; border: 0; border-radius: 0; padding: 0; font-size: 13px; }
  .md-snapshot blockquote { border-left: 4px solid #d0d7de; background: #f6f8fa; border-radius: 0 6px 6px 0; margin: 14px 0; padding: 8px 16px; color: #57606a; }
  .md-snapshot blockquote p { margin: 6px 0; }
  .md-snapshot hr { border: 0; border-top: 1px solid #d8dee4; margin: 24px 0; }
  .md-snapshot table { border-collapse: collapse; margin: 14px 0; width: 100%; font-size: 14px; }
  .md-snapshot th, .md-snapshot td { border: 1px solid #d0d7de; padding: 6px 12px; text-align: left; }
  .md-snapshot th { background: #f6f8fa; font-weight: 600; }
  .md-snapshot img { max-width: 100%; border-radius: 8px; }
  .md-snapshot input[type="checkbox"] { transform: scale(1.1); margin-right: 6px; }
  .md-snapshot .task-list-item { list-style: none; margin-left: -26px; }
`;

/**
 * Normalize multi-line display math blocks for remark-math compatibility.
 * Same normalization MarkdownContent applies before rendering.
 */
const normalizeMarkdownDisplayMath = (content: string): string => {
  return content.replace(/\$\$([\s\S]+?)\$\$/g, (match, inner) => {
    if (!inner.includes('\n')) {
      return match;
    }
    return `$$\n${inner.trim()}\n$$`;
  });
};

// --- MARKDOWN LOCAL IMAGE INLINING ------------------------------------------
//
// The share page is rebuilt on the server from this HTML blob alone, so a
// picture that the markdown points at on disk can never resolve there: a
// relative path would be requested from the share origin, and `file:` /
// `localfile:` / `C:\` destinations are dropped by the URL whitelist below.
// Every picture referenced by the document is read once and embedded as a
// data URL, which makes the snapshot genuinely self-contained.

const INLINE_IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
};

// The inlined total is budgeted against the packager's 10 MiB markdown ceiling
// (MAX_CLIENT_TEXT_FILE_BYTES) with room left for the rendered HTML itself, so
// a document that inlines successfully still fits the archive that carries it.
// Pictures are re-encoded as WebP first, so these are ceilings, not expect sizes.
const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_INLINE_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_IMAGE_COUNT = 100;

// `![alt](dest)`, `![alt](<dest>)` and `![alt](dest "title")` — the same shapes
// the in-app viewer renders, so both ends agree on which reference is a picture.
const MARKDOWN_IMAGE_DEST_RE =
  /!\[[^\]\n]*\]\(\s*(?:<([^>\n]*)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g;
// Raw HTML pictures, which LLM-authored weather/report markdown emits often.
const HTML_IMAGE_SRC_RE = /(<img\b[^>]*?\bsrc[ \t]*=[ \t]*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

function safeDecodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Resolve `.`/`..` segments while keeping the absolute prefix intact. */
function resolvePathSegments(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  const isWindowsAbsolute = /^[A-Za-z]:\//.test(normalized);
  const prefix = isWindowsAbsolute ? normalized.slice(0, 3) : normalized.startsWith('/') ? '/' : '';
  const rest = isWindowsAbsolute
    ? normalized.slice(3)
    : prefix === '/'
      ? normalized.slice(1)
      : normalized;
  const parts: string[] = [];
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return `${prefix}${parts.join('/')}`;
}

/**
 * Directory the document's relative references are resolved against. Returns
 * null for inline artifacts (`filePath` absent) — callers then keep such
 * references untouched rather than guessing a base directory.
 */
function getShareBaseDirectory(filePath?: string): string | null {
  const trimmed = (filePath || '').trim();
  if (!trimmed) return null;
  let normalized = safeDecodePath(trimmed).replace(/\\/g, '/');
  normalized = normalized.replace(/^(?:file|localfile):\/\//i, '');
  if (/^\/[A-Za-z]:/.test(normalized)) normalized = normalized.slice(1);
  const index = normalized.lastIndexOf('/');
  if (index <= 0) return null;
  return normalized.slice(0, index);
}

/** Absolute on-disk path for a destination, or null when it isn't a local file. */
function resolveShareImageAbsolutePath(dest: string, baseDir: string | null): string | null {
  const trimmed = dest.trim();
  if (!trimmed) return null;
  // Remote and inline payloads are already reachable (or deliberately remote);
  // only filesystem references are embedded.
  if (/^(?:https?|data|blob|mailto|tel|javascript):/i.test(trimmed)) return null;

  const withoutSuffix = trimmed.split('#')[0].split('?')[0];
  if (!withoutSuffix) return null;

  const decoded = safeDecodePath(withoutSuffix);
  const stripped = decoded
    .replace(/^(?:file|localfile):\/\//i, '')
    .replace(/^\/[A-Za-z]:/, match => match.slice(1));
  const normalized = stripped.replace(/\\/g, '/');

  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith('/')) {
    return resolvePathSegments(normalized);
  }
  if (!baseDir) return null;
  return resolvePathSegments(`${baseDir}/${normalized}`);
}

async function readShareImageAsDataUrl(absolutePath: string): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const api = window.electron?.dialog?.readFileAsDataUrl;
  if (typeof api !== 'function') return null;
  try {
    const result = await api(absolutePath);
    return result?.success && typeof result.dataUrl === 'string' ? result.dataUrl : null;
  } catch {
    return null;
  }
}

const WEBP_QUALITY = 0.85;

/**
 * Repack a document picture as WebP before inlining it. Generated artwork
 * arrives as multi-megabyte PNGs, and base64 inflates bytes by another third —
 * one 1024px picture is enough to blow past the share size limit. Re-encoding
 * the same pixels as WebP typically lands around a tenth of the size. SVG is
 * left alone (vector data would be rasterized) and so is GIF (animation would
 * be flattened); an encode that comes back no smaller than the original is
 * discarded in favor of the original payload.
 */
async function repackImageAsWebp(dataUrl: string, extension: string): Promise<string> {
  if (extension === '.svg' || extension === '.gif') return dataUrl;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
  try {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) return dataUrl;

    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) return dataUrl;
    context.drawImage(image, 0, 0);

    const webp = canvas.toDataURL('image/webp', WEBP_QUALITY);
    // toDataURL silently falls back to PNG when WebP encoding is unavailable.
    if (!webp.startsWith('data:image/webp')) return dataUrl;
    return webp.length < dataUrl.length ? webp : dataUrl;
  } catch {
    return dataUrl;
  }
}

function collectLocalImageDestinations(markdown: string): string[] {
  const found = new Set<string>();
  for (const match of markdown.matchAll(MARKDOWN_IMAGE_DEST_RE)) {
    const dest = match[1] ?? match[2];
    if (dest) found.add(dest);
  }
  for (const match of markdown.matchAll(HTML_IMAGE_SRC_RE)) {
    const dest = match[2] ?? match[3] ?? match[4];
    if (dest) found.add(dest);
  }
  return [...found];
}

function rewriteImageDestinations(markdown: string, replacements: Map<string, string>): string {
  if (!replacements.size) return markdown;

  const withMarkdownImages = markdown.replace(
    MARKDOWN_IMAGE_DEST_RE,
    (match, angle: string | undefined, plain: string | undefined) => {
      const dest = angle ?? plain;
      const dataUrl = dest ? replacements.get(dest) : undefined;
      return dataUrl ? match.replace(dest as string, () => dataUrl) : match;
    },
  );

  return withMarkdownImages.replace(
    HTML_IMAGE_SRC_RE,
    (match, prefix: string, doubleQuoted?: string, singleQuoted?: string, bare?: string) => {
      const dest = doubleQuoted ?? singleQuoted ?? bare;
      const dataUrl = dest ? replacements.get(dest) : undefined;
      return dataUrl ? `${prefix}"${dataUrl}"` : match;
    },
  );
}

async function inlineMarkdownLocalImages(
  markdown: string,
  filePath?: string,
): Promise<{ markdown: string; warnings: string[] }> {
  const warnings: string[] = [];
  const destinations = collectLocalImageDestinations(markdown);
  if (!destinations.length) return { markdown, warnings };

  const baseDir = getShareBaseDirectory(filePath);
  const replacements = new Map<string, string>();
  let totalBytes = 0;
  let unreadable = 0;
  let skipped = 0;

  for (const dest of destinations) {
    const absolutePath = resolveShareImageAbsolutePath(dest, baseDir);
    if (!absolutePath) continue;
    const dotIndex = absolutePath.lastIndexOf('.');
    const extension = dotIndex === -1 ? '' : absolutePath.slice(dotIndex).toLowerCase();
    if (!INLINE_IMAGE_MIME_BY_EXT[extension]) continue;
    if (replacements.size >= MAX_INLINE_IMAGE_COUNT) {
      skipped += 1;
      continue;
    }

    const readDataUrl = await readShareImageAsDataUrl(absolutePath);
    if (!readDataUrl) {
      unreadable += 1;
      continue;
    }
    const dataUrl = await repackImageAsWebp(readDataUrl, extension);

    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const bytes = Math.floor((base64.length * 3) / 4);
    if (
      bytes > MAX_INLINE_IMAGE_BYTES ||
      totalBytes + bytes > MAX_INLINE_IMAGE_TOTAL_BYTES
    ) {
      skipped += 1;
      continue;
    }

    totalBytes += bytes;
    replacements.set(dest, dataUrl);
  }

  if (unreadable > 0) {
    warnings.push(
      `${unreadable} local image(s) could not be read and will be missing from the shared page.`,
    );
  }
  if (skipped > 0) {
    warnings.push(
      `${skipped} local image(s) were skipped (over the size or count limit).`,
    );
  }

  return { markdown: rewriteImageDestinations(markdown, replacements), warnings };
}

/**
 * Sanitize the rendered markdown HTML before it ships to a shared page. Raw
 * HTML inside the markdown is preserved (rehype-raw) so inline `<div style>`
 * styling survives, but scripts/event handlers/javascript: URLs are stripped.
 * Outside a DOM environment (e.g. unit tests) the HTML is passed through.
 */
function sanitizeSnapshotHtml(html: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return html;
  try {
    return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  } catch {
    return html;
  }
}

/**
 * rehype-raw re-tokenizes interleaved markdown blocks while repositioning the
 * parse5 tokenizer, which synthesizes runs of `\n` text characters between a
 * user `<div>` open tag and a GFM table inside it (roughly one extra newline
 * per source line it "jumps"). With `white-space: pre-line` those land as tens
 * of blank lines. Markdown block structure doesn't carry multi-blank meaning,
 * so collapse runs of 3+ newlines to a single paragraph break, keeping
 * `<pre>` (code) verbatim.
 */
function collapseExcessNewlines(html: string): string {
  const nonPre = html.split(/(<\/?pre(?:\s[^>]*)?>)/g);
  let inPre = false;
  return nonPre
    .map((part) => {
      if (/^<\/?pre/.test(part)) {
        inPre = /^<pre/.test(part);
        return part;
      }
      return inPre ? part : part.replace(/\n{3,}/g, '\n\n');
    })
    .join('');
}

function renderMarkdownToHtml(markdown: string): string {
  const normalized = normalizeMarkdownDisplayMath(markdown);
  const element = createElement(
    'div',
    { className: 'md-snapshot' },
    createElement(
      ReactMarkdown as any,
      {
        remarkPlugins: [REMARK_GFM_NO_SINGLE_TILDE, remarkMath],
        rehypePlugins: [rehypeKatex, rehypeRaw],
        urlTransform: (url: string, _key?: string, node?: { tagName?: string }) => {
          const trimmed = url.trim();
          const match = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
          if (!match) {
            return url;
          }
          if (['http', 'https', 'mailto', 'tel'].includes(match[1].toLowerCase())) {
            return url;
          }
          // Inlined document pictures ship as data URLs (see
          // inlineMarkdownLocalImages); every other data type — notably
          // data:text/html — stays blocked.
          if (
            match[1].toLowerCase() === 'data' &&
            node?.tagName === 'img' &&
            /^data:image\//i.test(trimmed)
          ) {
            return url;
          }
          return '';
        },
      },
      normalized,
    ),
  );
  return sanitizeSnapshotHtml(collapseExcessNewlines(renderToStaticMarkup(element)));
}

async function snapshotMarkdown(
  fileName: string,
  arrayBuffer: ArrayBuffer,
  filePath?: string,
): Promise<DocumentSnapshotResult> {
  try {
    const text = new TextDecoder().decode(arrayBuffer);
    const { overrides } = extractSnapshotStyles(text);
    const { markdown: withImages, warnings } = await inlineMarkdownLocalImages(
      preprocessMarkdown(text),
      filePath,
    );
    const body = renderMarkdownToHtml(withImages);
    const overrideCss = [
      overrides.background ? `body { background: ${overrides.background} !important; }` : '',
      overrides.color ? `.md-snapshot { color: ${overrides.color}; }` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      html: wrapSnapPage(
        buildTitle(fileName),
        [MD_SNAPSHOT_CSS, overrideCss, katexCss].filter(Boolean).join('\n'),
        body,
        '',
      ),
      warnings,
    };
  } catch (e) {
    return {
      html: '',
      warnings: [
        `Markdown snapshot failed (${e instanceof Error ? e.message : String(e)}); sharing the raw file instead.`,
      ],
    };
  }
}

async function snapshotText(
  fileName: string,
  arrayBuffer: ArrayBuffer,
): Promise<DocumentSnapshotResult> {
  try {
    const text = new TextDecoder().decode(arrayBuffer);
    const escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    return {
      html: wrapSnapPage(buildTitle(fileName), TEXT_SNAPSHOT_CSS, `<pre>${escaped}</pre>`, ''),
      warnings: [],
    };
  } catch (e) {
    return {
      html: '',
      warnings: [`Text snapshot failed (${e instanceof Error ? e.message : String(e)})`],
    };
  }
}

async function resolveDocumentBuffer(
  content: string,
  filePath?: string,
): Promise<ArrayBuffer | null> {
  const trimmed = (content || '').trim();
  if (trimmed.startsWith('data:')) {
    const mime = dataUrlContentType(trimmed);
    if (mime.startsWith('text/html')) {
      // Already an HTML snapshot.
      const decoded = decodeHtmlDataUrl(trimmed);
      return decoded ? encodeToArrayBuffer(decoded) : null;
    }
    // File-backed Office artifacts are edited and autosaved on disk. The
    // artifact content remains the original data URL, so sharing it would
    // silently lose added/reordered slides and other live edits.
    const saved = await readDocumentFileBuffer(filePath);
    if (saved) return saved;
    // Binary document data URL.
    return await dataUrlToArrayBuffer(trimmed);
  }
  if (trimmed) {
    return encodeToArrayBuffer(trimmed);
  }
  return readDocumentFileBuffer(filePath);
}

async function readDocumentFileBuffer(filePath?: string): Promise<ArrayBuffer | null> {
  if (filePath && window.electron?.dialog?.readFileAsDataUrl) {
    const normalized = filePath
      .replace(/^file:\/\//i, '')
      .replace(/^\/[A-Za-z]:/, p => p.slice(1));
    try {
      const result = await window.electron.dialog.readFileAsDataUrl(normalized);
      if (result?.success && result.dataUrl) return await dataUrlToArrayBuffer(result.dataUrl);
    } catch {
      return null;
    }
  }
  return null;
}

function encodeToArrayBuffer(value: string): ArrayBuffer {
  return new TextEncoder().encode(value).buffer;
}

function decodeHtmlDataUrl(dataUrl: string): string | null {
  const match = dataUrl.match(/^data:[^;,]+(;base64)?,([\s\S]*)$/i);
  if (!match) return null;
  try {
    return match[1] ? atob(match[2]) : decodeURIComponent(match[2]);
  } catch {
    return null;
  }
}


// --- DOCX ------------------------------------------------------------------

const DOCX_SNAPSHOT_CSS = `
  .docx-container { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  .docx-container .docx-preview-wrapper { background: transparent !important; display: flex !important; flex-direction: column !important; align-items: center !important; width: max-content !important; min-width: 100% !important; font-family: initial !important; font-size: initial !important; line-height: normal !important; letter-spacing: normal !important; }
  .docx-container section.docx-preview { background: white !important; color: #000; box-shadow: 0 2px 8px rgba(0,0,0,0.12); margin: 0 auto 16px !important; border-radius: 2px; box-sizing: border-box; font-family: initial !important; font-size: initial !important; line-height: normal !important; letter-spacing: normal !important; }
  .docx-container .docx-preview table { width: auto; margin: 0; }
  .docx-container .docx-preview th, .docx-container .docx-preview td { padding: 0; border-color: currentColor; }
  .docx-container .docx-preview th { background-color: transparent; opacity: 1; }
`;

// A blob URL only resolves inside the renderer process that minted it, so any
// one that survives into the uploaded snapshot is a dead reference on the share
// page (the browser refuses the cross-origin `blob:` outright). `useBase64URL`
// covers pictures and fonts, but this sweep is the guarantee: it runs on the
// finished markup and rewrites whatever the option missed.
const CSS_BLOB_URL_RE = /url\((['"]?)(blob:[^'")]+)\1\)/g;

async function inlineBlobResources(root: HTMLElement): Promise<number> {
  const cache = new Map<string, string | null>();

  const toDataUrl = async (blobUrl: string): Promise<string | null> => {
    const cached = cache.get(blobUrl);
    if (cached !== undefined) return cached;
    let dataUrl: string | null = null;
    try {
      const blob = await (await fetch(blobUrl)).blob();
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      if (!dataUrl) dataUrl = null;
    } catch {
      dataUrl = null;
    }
    cache.set(blobUrl, dataUrl);
    return dataUrl;
  };

  let inlined = 0;

  for (const image of Array.from(root.querySelectorAll('img'))) {
    const src = image.getAttribute('src') || '';
    if (!src.startsWith('blob:')) continue;
    const dataUrl = await toDataUrl(src);
    if (!dataUrl) continue;
    image.setAttribute('src', dataUrl);
    inlined += 1;
  }

  // Embedded fonts land in `@font-face { src: url(blob:…) }`, in <style> blocks
  // or in inline style attributes.
  const rewriteCss = async (css: string): Promise<string> => {
    let result = css;
    for (const match of Array.from(css.matchAll(CSS_BLOB_URL_RE))) {
      const dataUrl = await toDataUrl(match[2]);
      if (!dataUrl) continue;
      result = result.split(match[0]).join(`url("${dataUrl}")`);
      inlined += 1;
    }
    return result;
  };

  for (const styleElement of Array.from(root.querySelectorAll('style'))) {
    const css = styleElement.textContent;
    if (!css || !css.includes('blob:')) continue;
    styleElement.textContent = await rewriteCss(css);
  }
  for (const element of Array.from(root.querySelectorAll('[style*="blob:"]'))) {
    const css = element.getAttribute('style');
    if (!css) continue;
    element.setAttribute('style', await rewriteCss(css));
  }

  return inlined;
}

// --- DOCX POST-PROCESSING FOR SERIALIZATION ---------------------------------
//
// Everything below exists because the share snapshot is a *string*: the preview
// keeps its rendered DOM alive, the share page has to re-parse one. Two things
// that are legal in a live DOM stop being legal once serialized, and one thing
// docx-preview only gets away with because preview uses blob URLs.

const BLOCK_LEVEL_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'FIELDSET', 'FIGCAPTION',
  'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR',
  'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'UL',
]);

/**
 * Hoist block-level descendants out of their `<p>` ancestors.
 *
 * docx-preview builds its output through DOM APIs, which happily nest a
 * centered `<p><span><div class="…"><img></div></span></p>` for every inline
 * picture. The HTML parser refuses that shape: meeting `<div>` inside `<p>` it
 * closes the paragraph first, so on the share page the picture falls out of the
 * flow that positioned it. Moving the block up front — and re-centering it via
 * auto margins, since the paragraph's `text-align` no longer reaches it — makes
 * the DOM we measure and the DOM the share page ends up with the same one.
 */
function liftBlockElementsOutOfParagraphs(root: HTMLElement): number {
  let lifted = 0;

  for (const paragraph of Array.from(root.querySelectorAll('p'))) {
    const parent = paragraph.parentElement;
    if (!parent) continue;

    const blocks = Array.from(paragraph.querySelectorAll<HTMLElement>('*')).filter(
      element => BLOCK_LEVEL_TAGS.has(element.tagName),
    );
    if (blocks.length === 0) continue;

    // Only the outermost block of each nested run moves; the rest ride along.
    const outermost = blocks.filter(
      element => !blocks.some(other => other !== element && other.contains(element)),
    );

    const paragraphAlign = window.getComputedStyle(paragraph).textAlign;
    let anchor: Element = paragraph;

    for (const block of outermost) {
      const display = window.getComputedStyle(block).display;
      if (paragraphAlign === 'center' && (display === 'inline-block' || display === 'inline-flex')) {
        // The picture was centered by the paragraph it is leaving.
        block.style.display = 'block';
        block.style.marginLeft = 'auto';
        block.style.marginRight = 'auto';
      }

      parent.insertBefore(block, anchor.nextSibling);
      anchor = block;
      lifted += 1;
    }
  }

  return lifted;
}

/**
 * Restore the real MIME type on images docx-preview exported as base64.
 *
 * With `useBase64URL` its media blobs are built without a type, and
 * FileReader.readAsDataURL can only fall back to `application/octet-stream`.
 * The preview never notices — it hands out `blob:` URLs, and a blob URL that
 * declares nothing gets sniffed by the browser. A data URL declares, and the
 * declared octet-stream is enough for `<img>` to refuse the picture outright.
 * The share page has no choice but to carry data URLs, so sniff the magic bytes
 * back out and rewrite the label.
 */
const DATA_URL_HEAD_RE = /^data:([^;,]*)(;base64)?,/i;

function sniffImageMime(base64Payload: string): string | null {
  let bytes: Uint8Array;
  try {
    const binary = atob(base64Payload.slice(0, 32).replace(/[^A-Za-z0-9+/]/g, ''));
    bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    return null;
  }

  const at = (index: number): number => bytes[index] ?? -1;

  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png';
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif';
  if (at(0) === 0x42 && at(1) === 0x4d) return 'image/bmp';
  if (
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

function fixDataUrlImageMimes(root: HTMLElement): number {
  let fixed = 0;

  for (const image of Array.from(root.querySelectorAll('img'))) {
    const src = image.getAttribute('src') || '';
    const match = src.match(DATA_URL_HEAD_RE);
    if (!match || !match[2]) continue;
    if (match[1].toLowerCase().startsWith('image/')) continue;

    const payload = src.slice(match[0].length);
    const mime = sniffImageMime(payload);
    if (!mime) continue;

    image.setAttribute('src', `data:${mime};base64,${payload}`);
    fixed += 1;
  }

  return fixed;
}

async function snapshotDocx(fileName: string, data: ArrayBuffer): Promise<DocumentSnapshotResult> {
  const warnings: string[] = [];
  const container = document.createElement('div');
  container.className = 'docx-container';
  container.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;visibility:hidden;';
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'width:794px;';
  // The off-screen tree has to be laid out under the same container CSS the
  // preview uses. Pagination is *measured*, so a container rule that changes
  // text metrics or centering would hand us a different page count than the one
  // the user sees in the app.
  const offscreenStyle = document.createElement('style');
  offscreenStyle.textContent = DOCX_SNAPSHOT_CSS;
  wrapper.append(offscreenStyle, container);
  document.body.appendChild(wrapper);

  try {
    const { renderAsync } = await import('docx-preview');
    const wordDocument = await renderAsync(data, container, undefined, {
      className: 'docx-preview',
      inWrapper: true,
      breakPages: true,
      ignoreLastRenderedPageBreak: false,
      ignoreWidth: false,
      ignoreHeight: false,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
      renderEndnotes: true,
      // 分享快照必须自包含：docx-preview 默认把 word/media 图片和嵌入字体
      // 导出为 blob: URL，而 blob 只在创建它的渲染进程内有效。快照上传到分享页后
      // 没有 blob 注册表，图片会全部变成破图。开启后改为 data:...;base64 内嵌。
      // 代价是 mime 会丢（见 fixDataUrlImageMimes），序列化前补回来。
      useBase64URL: true,
    });

    // The preview's post-render chain, in the same order: docx-preview only cuts
    // at Word's own break markers, so without repagination the whole body lands
    // in one section and gets clipped by the page's `overflow: hidden`. The
    // paragraph lift runs *before* pagination on purpose — measure the DOM the
    // share page will actually end up with.
    await waitForDocxLayout(container);
    const lifted = liftBlockElementsOutOfParagraphs(container);
    if (lifted > 0) {
      warnings.push(`Lifted ${lifted} block element(s) out of paragraphs for serialization.`);
    }
    repaginateDocx(container, { expectedPageCount: getDocxExpectedPageCount(wordDocument) });
    supplementDocxPageNumbers(container);

    const inlinedBlobs = await inlineBlobResources(container);
    if (inlinedBlobs > 0) {
      warnings.push(`Inlined ${inlinedBlobs} blob-backed resource(s) for sharing.`);
    }
    const fixedMimes = fixDataUrlImageMimes(container);
    if (fixedMimes > 0) {
      warnings.push(`Corrected the MIME type on ${fixedMimes} embedded image(s) for sharing.`);
    }

    const inner = container.innerHTML;
    if (!inner.trim()) {
      warnings.push('Document preview is empty; sharing the raw file instead.');
      return { html: '', warnings };
    }
    return {
      // DOCX_SNAPSHOT_CSS is written against `.docx-container`, and that class
      // lives on the container itself — which innerHTML drops. Re-wrap so the
      // stylesheet still has something to match on the share page.
      html: wrapSnapPage(
        buildTitle(fileName),
        DOCX_SNAPSHOT_CSS,
        `<div class="docx-container">${inner}</div>`,
        '',
      ),
      warnings,
    };
  } finally {
    wrapper.remove();
  }
}

// --- PPTX ------------------------------------------------------------------

/**
 * Draw the deck with the in-app slides renderer, so the shared page matches the
 * editor (charts, bullets, line breaks). pptx-preview stays as the fallback for
 * a package the editor's model can't read — a deck that shares with some drift
 * still beats one that falls back to a bare download link.
 */
async function snapshotPptx(fileName: string, data: ArrayBuffer): Promise<DocumentSnapshotResult> {
  try {
    const { renderPptxSlidesSnapshot } = await import('./pptxSlidesSnapshot');
    const snapshot = await renderPptxSlidesSnapshot(data, {
      repackImage: repackImageAsWebp,
      sanitizeChartSvg: sanitizeInlineChartSvg,
    });
    return {
      html: wrapSnapPage(buildTitle(fileName), snapshot.css, snapshot.body, snapshot.script),
      warnings: snapshot.warnings,
    };
  } catch (error) {
    console.warn('[DocumentShare] Slides renderer could not draw the deck; falling back to pptx-preview:', error);
    const fallback = await snapshotPptxWithPptxPreview(fileName, data);
    return {
      ...fallback,
      warnings: [
        `PPTX was drawn with the fallback renderer (${error instanceof Error ? error.message : String(error)}); it may differ from the in-app view.`,
        ...fallback.warnings,
      ],
    };
  }
}

async function snapshotPptxWithPptxPreview(fileName: string, data: ArrayBuffer): Promise<DocumentSnapshotResult> {
  const warnings: string[] = [];
  const iframe = document.createElement('iframe');
  iframe.style.cssText =
    'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;visibility:hidden;';
  // HTMLIFrameElement.sandbox 是只读的 DOMTokenList，不能直接赋字符串。
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  document.body.appendChild(iframe);

  try {
    const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!iframeDoc) {
      warnings.push('Unable to create PPTX preview; sharing the raw file instead.');
      return { html: '', warnings };
    }

    const pptxPreview = await import('pptx-preview');
    const fixedData = await fixPptxData(data);
    const presentationSlideOrder = await getPptxPresentationSlideOrder(fixedData).catch(() => []);

    iframeDoc.open();
    iframeDoc.write(PPTX_SNAPSHOT_IFRAME_SHELL);
    iframeDoc.close();

    const mainRoot = iframeDoc.getElementById('pptx-main');
    if (!mainRoot) {
      warnings.push('PPTX preview failed; sharing the raw file instead.');
      return { html: '', warnings };
    }

    const mainPreviewer = pptxPreview.init(mainRoot, { width: 600, mode: 'list' });
    await mainPreviewer.preview(fixedData);
    reorderPptxPreviewSlides(
      mainRoot,
      mainPreviewer.pptx.slides.map(slide => String(slide.name)),
      presentationSlideOrder,
    );
    // pptx-preview draws charts with ECharts' SVG renderer *after* preview()
    // resolves (setTimeout + entry animation), so the chart boxes are still
    // empty here. Freeze each one to its final-frame SVG before serializing.
    const charts = await freezePptxCharts(mainRoot, { sanitizeSvg: sanitizeInlineChartSvg });
    if (charts.keptLive > 0) {
      warnings.push(`${charts.keptLive} PPTX chart(s) were captured from the live preview after waiting for the animation.`);
    }
    if (charts.failed > 0) {
      warnings.push(`${charts.failed} PPTX chart(s) could not be captured and will be missing from the shared page.`);
    }

    // memory_test 777d7ec29：PPTX 分享里的 blob: 图片（pptx-preview 解包产物）
    // 必须内联成 dataURL，否则分享页图片全裂。保留在图表冻结之后执行。
    await inlineBlobResources(mainRoot);

    // Replace any remaining canvases (e.g. raster effects) with inline images.
    // Charts are SVG and were handled above.
    const canvases = Array.from(mainRoot.querySelectorAll<HTMLCanvasElement>('canvas'));
    for (const canvas of canvases) {
      try {
        const dataUrl = canvas.toDataURL('image/png');
        const img = iframeDoc.createElement('img');
        img.src = dataUrl;
        img.style.cssText = 'max-width:100%;height:auto;display:block;';
        canvas.parentNode?.replaceChild(img, canvas);
      } catch {
        /* skip unloadable canvas */
      }
    }

    const inner = mainRoot.innerHTML;
    if (!inner.trim()) {
      warnings.push('PPTX preview is empty; sharing the raw file instead.');
      return { html: '', warnings };
    }
    return {
      html: wrapSnapPage(buildTitle(fileName), PPTX_SNAPSHOT_CSS, inner, ''),
      warnings,
    };
  } catch (e) {
    warnings.push(`PPTX conversion failed (${e instanceof Error ? e.message : String(e)}); sharing the raw file instead.`);
    return { html: '', warnings };
  } finally {
    iframe.remove();
  }
}

const PPTX_SNAPSHOT_IFRAME_SHELL = `<!DOCTYPE html><html><head></head><body><main id="pptx-main"><div id="pptx-layout"></div></main></body></html>`;

const PPTX_SNAPSHOT_CSS = `
  html, body { margin: 0; padding: 0; background: #f3f4f6; }
  #pptx-main { width: 100%; box-sizing: border-box; padding: 16px; display: flex; flex-direction: column; align-items: center; }
  .pptx-preview-wrapper { background: transparent !important; width: 100% !important; max-width: 100% !important; height: auto !important; overflow: visible !important; display: flex; flex-direction: column; align-items: center; }
  .pptx-preview-wrapper > div { display: block !important; width: 100% !important; max-width: 600px; margin: 0 auto 16px !important; box-shadow: 0 4px 18px rgba(0,0,0,0.18); border-radius: 4px; overflow: hidden; background: #fff; }
  .pptx-preview-wrapper > div:last-child { margin-bottom: 0 !important; }
  .pptx-preview-wrapper canvas, .pptx-preview-wrapper img { width: 100% !important; height: auto !important; display: block; }
`;

// --- XLSX / CSV / TSV ------------------------------------------------------

const MAX_SNAPSHOT_EMBEDDED_IMAGES = 50;
// An xlsx picture is base64-encoded once inside the generated HTML and the
// complete HTML is base64-encoded again for IPC. Keep the decoded pictures
// comfortably below the main process' 30 MiB content limit after that ~16/9
// expansion, while still allowing an ordinary phone photo to be embedded.
const MAX_XLSX_SNAPSHOT_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_XLSX_SNAPSHOT_IMAGE_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_XLSX_SNAPSHOT_CHARTS = 50;
const MAX_XLSX_SNAPSHOT_CHART_TOTAL_BYTES = 6 * 1024 * 1024;

const FORBIDDEN_INLINE_SVG_TAGS = [
  'script',
  'foreignObject',
  'iframe',
  'object',
  'embed',
  'image',
  'use',
  'a',
  'style',
  'link',
  'meta',
  'audio',
  'video',
  'animate',
  'animateMotion',
  'animateTransform',
  'set',
];

/**
 * ECharts already returns an SVG string, so keep it as document markup instead
 * of wrapping it in an SVG data URL. Some share-page CSP/sanitizer paths reject
 * `data:image/svg+xml` while still leaving the <img> behind, which produces a
 * broken chart placeholder. Inline SVG does not perform a separate image load.
 *
 * The workbook remains untrusted input. DOMPurify strips active SVG content in
 * the renderer, and the checks below are both defense-in-depth and the safe
 * fallback used by DOM-less unit tests.
 */
export function sanitizeInlineChartSvg(svg: string): string | null {
  const trimmed = svg.trim();
  if (!/^<svg(?:\s|>)/i.test(trimmed) || !/<\/svg>\s*$/i.test(trimmed)) return null;

  let sanitized = trimmed;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      sanitized = String(DOMPurify.sanitize(trimmed, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: FORBIDDEN_INLINE_SVG_TAGS,
        FORBID_ATTR: ['href', 'xlink:href', 'src'],
      }));
    } catch {
      return null;
    }
  }

  if (!/^<svg(?:\s|>)/i.test(sanitized) || !/<\/svg>\s*$/i.test(sanitized)) return null;
  if (
    /<\s*\/?\s*(?:script|foreignObject|iframe|object|embed|image|use|a|style|link|meta|audio|video|animate(?:Motion|Transform)?|set)\b/i.test(sanitized)
    || /\s(?:on[a-z][\w:.-]*|href|xlink:href|src)\s*=/i.test(sanitized)
    || /(?:javascript|vbscript|data)\s*:|@import\b|expression\s*\(/i.test(sanitized)
  ) {
    return null;
  }

  for (const match of sanitized.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
    if (!/^#[A-Za-z0-9_.:-]+$/.test(match[2])) return null;
  }
  return sanitized;
}

// A cell whose entire value is an image URL-ish reference (remote raster URL or
// inline base64 data URL) is rendered as a real <img> in the shared page instead
// of plain escaped text. Remote SVG is deliberately excluded: an <img> pointing
// straight at a foreign .svg can smuggle inline scripts into the shared page.
const REMOTE_IMAGE_URL_CELL_RE = /^https?:\/\/\S+\.(png|jpe?g|gif|webp|bmp)(?:\?[^\s"]*)?$/i;
const DATA_IMAGE_URL_CELL_RE = /^data:image\/[a-z+.-]+;base64,(?:\S+)$/i;

function isImageUrlCell(value: string): boolean {
  const trimmed = String(value ?? '').trim();
  return DATA_IMAGE_URL_CELL_RE.test(trimmed) || REMOTE_IMAGE_URL_CELL_RE.test(trimmed);
}

function renderSpreadsheetCellContent(value: string): string {
  const trimmed = String(value ?? '').trim();
  if (!isImageUrlCell(trimmed)) {
    return escapeHtml(value).replace(/\n/g, '<br>');
  }
  // Inline base64 image cells are already self-contained; anchor them directly.
  if (DATA_IMAGE_URL_CELL_RE.test(trimmed)) {
    return `<img src="${escapeAttr(trimmed)}" class="cell-img" title="${escapeAttr(value)}" alt="" loading="lazy" onerror="this.remove()">`;
  }
  // Remote URLs stay as the backed share page's <img src>: the viewer's browser
  // loads them, so no client-side download / SSRF surface is introduced.
  return `<a href="${escapeAttr(trimmed)}" target="_blank" rel="noopener noreferrer" title="${escapeAttr(value)}"><img src="${escapeAttr(trimmed)}" class="cell-img" alt="" loading="lazy" onerror="this.remove()"></a>`;
}

// Column sizing for the shared sheet grid. Width comes from the text: each
// column is sized to its widest ordinary cell, with full-width glyphs costing a
// 13px em and everything else about half, clamped to a normal range so no column
// is narrower than a usable header box or wider than a readable measure;
// anything longer wraps inside that box. What the file itself declares for a
// column (`<cols>`, read back as `!cols`) is applied as a floor on top of that,
// never as the answer — see declaredSheetColumnPx for why.
const MIN_SHEET_COLUMN_PX = 60;
const MAX_SHEET_COLUMN_PX = 320;
const SHEET_CELL_CHROME_PX = 17; // 8px padding on both sides + the collapsed border
const SHEET_WIDE_GLYPH_PX = 13;
const SHEET_NARROW_GLYPH_PX = 7;
const SHEET_IMAGE_CELL_PX = 120; // matches the .cell-img max-width
// A declared width is only a floor for the column (see resolvedWidths), so both
// bounds are about sanity: the floor keeps a narrow declaration from collapsing,
// the ceiling keeps a pathological `<cols>` value from pushing the grid off the
// page.
const DECLARED_COLUMN_MIN_PX = 40;
const DECLARED_COLUMN_MAX_PX = MAX_SHEET_COLUMN_PX;
const SHEET_WCH_TO_PX = 7; // character-width -> pixel, matching the in-app preview
const SHEET_WCH_LEAD_PX = 12; // its trailing padding, also matched
// CJK, Hangul, kana and full-width punctuation share the full-width em box.
const WIDE_GLYPH_RE =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/;

/**
 * Width the sheet itself declares for a column, in px, or null when the file
 * does not size it. Excel stores column widths in character units, which is what
 * `wch`/`width` hold. Treat it as a floor, not as the column's final size: a
 * sheet routinely declares a column narrower than the text inside it — Excel
 * then lets that text spill into the empty cell next door, which a grid cell
 * cannot do — and the declared values on a generated questionnaire measured well
 * under what the in-app preview actually draws.
 */
function declaredSheetColumnPx(
  column: { wpx?: number; wch?: number; width?: number } | undefined,
): number | null {
  const explicitPx = Number(column?.wpx);
  if (Number.isFinite(explicitPx) && explicitPx > 0) {
    return Math.max(DECLARED_COLUMN_MIN_PX, Math.min(DECLARED_COLUMN_MAX_PX, Math.round(explicitPx)));
  }
  const characterWidth = Number(column?.wch ?? column?.width);
  if (!Number.isFinite(characterWidth) || characterWidth <= 0) return null;
  const px = Math.round(characterWidth * SHEET_WCH_TO_PX) + SHEET_WCH_LEAD_PX;
  return Math.max(DECLARED_COLUMN_MIN_PX, Math.min(DECLARED_COLUMN_MAX_PX, px));
}

function estimateSheetColumnPx(text: string): number {
  let width = isImageUrlCell(text) ? SHEET_IMAGE_CELL_PX : 0;
  // A cell may hold several `<br>`-separated lines; the widest one sets the box.
  for (const line of String(text ?? '').split('\n')) {
    let lineWidth = 0;
    for (const char of line) {
      lineWidth += WIDE_GLYPH_RE.test(char) ? SHEET_WIDE_GLYPH_PX : SHEET_NARROW_GLYPH_PX;
    }
    if (lineWidth > width) width = lineWidth;
  }
  return Math.max(MIN_SHEET_COLUMN_PX, Math.min(MAX_SHEET_COLUMN_PX, width + SHEET_CELL_CHROME_PX));
}

// SheetJS <=0.18.5 does not populate `!images` (bookImages parsing landed in
// newer CE builds), so embedded pictures are extracted straight from the xlsx
// zip: worksheet drawing rels -> drawing blip rIds -> media files.
interface EmbeddedImageItem {
  sheetIndex: number;
  dataUrl: string;
}

interface EmbeddedChartAnchor {
  fromColumn: number;
  fromRow: number;
  toColumn?: number;
  toRow?: number;
}

interface EmbeddedChartItem {
  sheetIndex: number;
  svg: string;
  title: string;
  anchor?: EmbeddedChartAnchor;
}

interface EmbeddedChartReference {
  relationshipId: string;
  anchor?: EmbeddedChartAnchor;
}

interface EmbeddedSheetObjects {
  images: EmbeddedImageItem[];
  charts: EmbeddedChartItem[];
  unsupportedCharts: number;
  /**
   * Per sheet index: cell address -> inline CSS for its formatting. Absent
   * when the workbook's styles could not be read; the grid then falls back to
   * whatever SheetJS exposes on `cell.s` (fills only).
   */
  cellCss?: Map<number, Map<string, string>>;
  /** CSS font-family of the workbook's default font. */
  baseFontFamily?: string;
}

interface ZipRelationship {
  target: string;
  type: string;
}

function xmlTagAttribute(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return tag.match(new RegExp(`(?:^|\\s)${escaped}="([^"]*)"`))?.[1];
}

function zipRelationships(xml: string): Map<string, ZipRelationship> {
  const relationships = new Map<string, ZipRelationship>();
  for (const match of xml.matchAll(/<Relationship\b[^>]*\/?\s*>/g)) {
    const id = xmlTagAttribute(match[0], 'Id');
    const target = xmlTagAttribute(match[0], 'Target');
    const type = xmlTagAttribute(match[0], 'Type');
    if (id && target && type) relationships.set(id, { target, type });
  }
  return relationships;
}

function xmlLocalElementInner(xml: string, localName: string): string | undefined {
  const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = xml.match(new RegExp(
    `<(?:[\\w.-]+:)?${escaped}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escaped}\\s*>`,
    'i',
  ));
  return match?.[1];
}

function xmlLocalNumber(xml: string, localName: string): number | undefined {
  const raw = xmlLocalElementInner(xml, localName);
  if (raw === undefined) return undefined;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : undefined;
}

function chartReferencesFromDrawing(xml: string): EmbeddedChartReference[] {
  const references: EmbeddedChartReference[] = [];
  const anchorPattern = /<(?:[\w.-]+:)?(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?\1\s*>/g;
  for (const match of xml.matchAll(anchorPattern)) {
    const anchorXml = match[0];
    const chart = anchorXml.match(/<(?:[\w.-]+:)?chart\b[^>]*\b(?:r:)?id="([^"]+)"/);
    if (!chart) continue;

    const fromXml = xmlLocalElementInner(anchorXml, 'from');
    const toXml = xmlLocalElementInner(anchorXml, 'to');
    const fromColumn = fromXml === undefined ? undefined : xmlLocalNumber(fromXml, 'col');
    const fromRow = fromXml === undefined ? undefined : xmlLocalNumber(fromXml, 'row');
    const toColumn = toXml === undefined ? undefined : xmlLocalNumber(toXml, 'col');
    const toRow = toXml === undefined ? undefined : xmlLocalNumber(toXml, 'row');
    const anchor = fromColumn !== undefined && fromRow !== undefined
      ? { fromColumn, fromRow, toColumn, toRow }
      : undefined;
    references.push({ relationshipId: chart[1], anchor });
  }

  // Malformed/vendor-specific drawings may omit a recognized anchor wrapper.
  // Keep their charts visible, but leave placement unknown so they fall back
  // below the grid instead of guessing a position.
  if (references.length === 0) {
    const ids = new Set(
      Array.from(xml.matchAll(/<(?:[\w.-]+:)?chart\b[^>]*\b(?:r:)?id="([^"]+)"/g))
        .map(match => match[1]),
    );
    for (const relationshipId of ids) references.push({ relationshipId });
  }
  return references;
}

async function collectEmbeddedSheetObjects(data: ArrayBuffer): Promise<EmbeddedSheetObjects> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(data);
  const images: EmbeddedImageItem[] = [];
  const charts: EmbeddedChartItem[] = [];
  let unsupportedCharts = 0;

  const workbookXml = await readZipText(zip, 'xl/workbook.xml');
  const workbookRelsXml = await readZipText(zip, 'xl/_rels/workbook.xml.rels');
  if (!workbookXml || !workbookRelsXml) return { images, charts, unsupportedCharts };

  const sheetOrder = Array.from(workbookXml.matchAll(/<sheet[^>]*r:id="([^"]+)"/g)).map(match => match[1]);
  const workbookRelationships = zipRelationships(workbookRelsXml);
  const styleRelationship = [...workbookRelationships.values()].find(item => /\/styles$/i.test(item.type));
  const themeRelationship = [...workbookRelationships.values()].find(item => /\/theme$/i.test(item.type));
  const stylesXml = styleRelationship
    ? await readZipText(zip, resolveZipRelTarget('xl/workbook.xml', styleRelationship.target))
    : await readZipText(zip, 'xl/styles.xml');
  const themeXml = themeRelationship
    ? await readZipText(zip, resolveZipRelTarget('xl/workbook.xml', themeRelationship.target))
    : await readZipText(zip, 'xl/theme/theme1.xml');
  const chartLabel = i18nService.t('sheetChart');
  const loadChartRuntime = async () => {
    const [{ parseChart }, { XlsxStyles }, { renderSlidesChartSvg }] = await Promise.all([
      import('../../../services/office/sheet/xlsxCharts'),
      import('../../../services/office/sheet/xlsxStyles'),
      import('../../../services/office/slides/slidesChart'),
    ]);
    return {
      parseChart,
      renderSlidesChartSvg,
      styles: new XlsxStyles(stylesXml, themeXml, i18nService.getLanguage()),
    };
  };
  let chartRuntimePromise: ReturnType<typeof loadChartRuntime> | undefined;

  // Cell formatting: SheetJS 0.18.5 keeps only fills on `cell.s`, so fonts,
  // alignment and borders are resolved here from the raw styles.xml.
  let cellCssResolver: ReturnType<typeof createSheetCellCssResolver> | undefined;
  let cellCss: Map<number, Map<string, string>> | undefined;
  if (stylesXml) {
    try {
      const { XlsxStyles } = await import('../../../services/office/sheet/xlsxStyles');
      cellCssResolver = createSheetCellCssResolver(new XlsxStyles(stylesXml, themeXml, i18nService.getLanguage()));
      cellCss = new Map();
    } catch (error) {
      console.warn('[DocumentShare] Could not read Excel cell styles; sharing without fonts:', error);
    }
  }

  for (let sheetIndex = 0; sheetIndex < sheetOrder.length; sheetIndex += 1) {
    const sheetRelationship = workbookRelationships.get(sheetOrder[sheetIndex]);
    if (!sheetRelationship || !/\/worksheet$/i.test(sheetRelationship.type)) continue;
    const sheetPath = resolveZipRelTarget('xl/workbook.xml', sheetRelationship.target);
    if (cellCssResolver && cellCss) {
      const sheetXml = await readZipText(zip, sheetPath);
      if (sheetXml) cellCss.set(sheetIndex, cellCssResolver.sheetCss(sheetXml).cells);
    }
    const sheetRelsXml = await readZipText(zip, sheetPathForRels(sheetPath));
    if (!sheetRelsXml) continue;

    const drawingRelationship = [...zipRelationships(sheetRelsXml).values()]
      .find(item => /\/drawing$/i.test(item.type));
    if (!drawingRelationship) continue;

    const drawingPath = resolveZipRelTarget(sheetPath, drawingRelationship.target);
    const drawingXml = await readZipText(zip, drawingPath);
    const drawingRelBase = drawingPath.replace(/\/[^/]+$/, '');
    const drawingName = drawingPath.split('/').filter(Boolean).pop() || '';
    const drawingRelsXml = await readZipText(zip, `${drawingRelBase}/_rels/${drawingName}.rels`);
    if (!drawingXml || !drawingRelsXml) continue;
    const drawingRelationships = zipRelationships(drawingRelsXml);

    const mediaTargets = new Set<string>();
    for (const match of drawingXml.matchAll(/r:(?:embed|link)="([^"]+)"/g)) {
      const relationship = drawingRelationships.get(match[1]);
      if (relationship && /\/image$/i.test(relationship.type)) {
        mediaTargets.add(resolveZipRelTarget(drawingPath, relationship.target));
      }
    }
    for (const mediaPath of mediaTargets) {
      const file = zip.file(mediaPath);
      if (!file) continue;
      // The renderer has nodeIntegration disabled. `nodebuffer` happens to work
      // in Vitest and some development windows, but fails in packaged renderer
      // processes as soon as a workbook actually contains a drawing. Keep this
      // path browser-native so inserting a picture cannot break sharing.
      const bytes = await file.async('uint8array');
      const name = mediaPath.split('/').filter(Boolean).pop() || '';
      const mime = imageMimeFromName(name);
      images.push({ sheetIndex, dataUrl: `data:${mime};base64,${bytesToBase64(bytes)}` });
    }

    const chartReferences = chartReferencesFromDrawing(drawingXml);
    for (const chartReference of chartReferences) {
      const relationship = drawingRelationships.get(chartReference.relationshipId);
      if (!relationship || !/\/chart$/i.test(relationship.type)) {
        unsupportedCharts += 1;
        continue;
      }
      const chartXml = await readZipText(zip, resolveZipRelTarget(drawingPath, relationship.target));
      if (!chartXml) {
        unsupportedCharts += 1;
        continue;
      }
      try {
        chartRuntimePromise ??= loadChartRuntime();
        const { parseChart, renderSlidesChartSvg, styles } = await chartRuntimePromise;
        const spec = parseChart(chartXml, styles);
        const svg = renderSlidesChartSvg(spec, 720, 420, { chart: chartLabel });
        if (!svg) {
          unsupportedCharts += 1;
          continue;
        }
        charts.push({
          sheetIndex,
          svg,
          title: spec.title?.text || chartLabel,
          anchor: chartReference.anchor,
        });
      } catch (error) {
        unsupportedCharts += 1;
        console.warn('[DocumentShare] Could not snapshot an Excel chart:', error);
      }
    }
  }
  return { images, charts, unsupportedCharts, cellCss, baseFontFamily: cellCssResolver?.baseFontFamily };
}
async function readZipText(zip: import('jszip'), path: string): Promise<string | undefined> {
  const file = zip.file(path);
  return file ? file.async('string') : undefined;
}

// `xl/worksheets/sheet1.xml.rels` -> `xl/worksheets/_rels/sheet1.xml.rels`.
function sheetPathForRels(sheetPath: string): string {
  const dir = sheetPath.replace(/\/[^/]+$/, '');
  const fileName = sheetPath.split('/').filter(Boolean).pop() || '';
  return `${dir}/_rels/${fileName}.rels`;
}

function resolveZipRelTarget(sourcePath: string, target: string): string {
  if (target.startsWith('/')) return target.replace(/^\/+/, '');
  const base = sourcePath.split('/');
  base.pop();
  // Resolve relative ../ segments the way a browser URL would.
  for (const seg of target.split('/')) {
    if (seg === '..') base.pop();
    else if (seg !== '.') base.push(seg);
  }
  return base.join('/');
}

function imageMimeFromName(name: string): string {
  const ext = (name.split('.').pop() || '').toLowerCase();
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'bmp': return 'image/bmp';
    case 'svg': return 'image/svg+xml';
    default: return 'image/png';
  }
}

/**
 * Cell CSS from what SheetJS itself puts on `cell.s` — in 0.18.5 that is the
 * fill only. Used when the workbook's styles.xml could not be read.
 */
function legacyCellStyleCss(raw: unknown): string {
  const style = raw as
    | { fgColor?: { rgb?: string }; font?: { color?: { rgb?: string }; bold?: boolean } }
    | undefined;
  const parts: string[] = [];
  if (style?.font?.bold) parts.push('font-weight:bold');
  const fill = style?.fgColor?.rgb;
  if (fill && /^[\da-f]{6}$/i.test(fill)) parts.push(`background-color:#${fill}`);
  const color = style?.font?.color?.rgb;
  if (color && /^[\da-f]{6}$/i.test(color)) parts.push(`color:#${color}`);
  return parts.join(';');
}

async function snapshotXlsx(fileName: string, data: ArrayBuffer): Promise<DocumentSnapshotResult> {
  const warnings: string[] = [];
  const XLSX = await import('xlsx');
  const extension = getDocumentShareExtension(fileName);
  const workbook =
    extension === '.csv' || extension === '.tsv'
      ? XLSX.read(new TextDecoder('utf-8').decode(new Uint8Array(data)), {
          type: 'string',
          FS: extension === '.tsv' ? '\t' : undefined,
        })
      : XLSX.read(new Uint8Array(data), { type: 'array', cellStyles: true });

  let embeddedImageTotal = 0;
  let embeddedImageBytes = 0;
  let embeddedImageSkipped = 0;
  const embeddedBySheet = new Map<number, string[]>();
  const chartsBySheet = new Map<number, Array<{ html: string; anchor?: EmbeddedChartAnchor }>>();
  const supportsEmbeddedObjects =
    extension !== '.csv' && extension !== '.tsv' && extension !== '.xls';
  let embeddedObjects: EmbeddedSheetObjects = { images: [], charts: [], unsupportedCharts: 0 };
  if (supportsEmbeddedObjects) {
    try {
      embeddedObjects = await collectEmbeddedSheetObjects(data);
    } catch (error) {
      console.warn('[DocumentShare] Could not inspect Excel drawings; sharing the cell grid only:', error);
    }
  }
  for (const item of embeddedObjects.images) {
    if (!Number.isInteger(item.sheetIndex) || item.sheetIndex < 0) continue;
    if (!/^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=\s]+$/i.test(item.dataUrl)) continue;
    const mime = item.dataUrl.match(/^data:(image\/[a-z+.-]+);base64,/i)?.[1].toLowerCase();
    const extension = mime === 'image/svg+xml' ? '.svg' : mime === 'image/gif' ? '.gif' : '';
    const dataUrl = await repackImageAsWebp(item.dataUrl, extension);
    const imageBytes = dataUrlPayloadBytes(dataUrl);
    if (embeddedImageTotal >= MAX_SNAPSHOT_EMBEDDED_IMAGES) {
      embeddedImageSkipped += 1;
      continue;
    }
    if (
      imageBytes > MAX_XLSX_SNAPSHOT_IMAGE_BYTES
      || embeddedImageBytes + imageBytes > MAX_XLSX_SNAPSHOT_IMAGE_TOTAL_BYTES
    ) {
      embeddedImageSkipped += 1;
      continue;
    }
    embeddedImageTotal += 1;
    embeddedImageBytes += imageBytes;
    const bucket = embeddedBySheet.get(item.sheetIndex) ?? [];
    bucket.push(`<img src="${escapeAttr(dataUrl)}" class="sheet-image" alt="" loading="lazy">`);
    embeddedBySheet.set(item.sheetIndex, bucket);
  }

  let embeddedChartBytes = 0;
  let embeddedChartTotal = 0;
  let embeddedChartSkipped = embeddedObjects.unsupportedCharts;
  for (const item of embeddedObjects.charts) {
    if (!Number.isInteger(item.sheetIndex) || item.sheetIndex < 0) continue;
    const svg = sanitizeInlineChartSvg(item.svg);
    if (!svg) {
      embeddedChartSkipped += 1;
      continue;
    }
    const svgBytes = new TextEncoder().encode(svg);
    if (
      embeddedChartTotal >= MAX_XLSX_SNAPSHOT_CHARTS
      || embeddedChartBytes + svgBytes.byteLength > MAX_XLSX_SNAPSHOT_CHART_TOTAL_BYTES
    ) {
      embeddedChartSkipped += 1;
      continue;
    }
    embeddedChartBytes += svgBytes.byteLength;
    embeddedChartTotal += 1;
    const bucket = chartsBySheet.get(item.sheetIndex) ?? [];
    bucket.push({
      html: `<div class="sheet-chart" role="img" aria-label="${escapeAttr(item.title)}">${svg}</div>`,
      anchor: item.anchor,
    });
    chartsBySheet.set(item.sheetIndex, bucket);
  }
  const sheetsHtml = workbook.SheetNames.map((sheetName, sheetIndex) => {
    const sheet = workbook.Sheets[sheetName];
    const ref = sheet['!ref'];
    // Formatting read from styles.xml (fonts, fills, alignment, borders), or
    // undefined when the workbook carries none we could read.
    const sheetCellCss = embeddedObjects.cellCss
      ? embeddedObjects.cellCss.get(sheetIndex) ?? new Map<string, string>()
      : undefined;
    const rows: string[] = [];
    // Column widths, indexed from the first column of the used range.
    const columnWidths: number[] = [];
    const paragraphWidths: number[] = [];
    // Widths the file declares for its columns, used as a floor only — see
    // declaredSheetColumnPx.
    const declaredWidths: number[] = [];
    let columnCount = 0;
    let usedRangeEndColumn: number | undefined;
    // The widths the file declares for its own columns, indexed by absolute
    // column number so a sheet whose used range starts past column A still
    // lines up.
    const declaredColumns = (sheet['!cols'] ?? []) as Array<
      { wpx?: number; wch?: number; width?: number } | undefined
    >;
    const recordColumnWidth = (index: number, text: string | null, declared: number | null) => {
      if (declared !== null) declaredWidths[index] = declared;
      if (text === null) {
        columnWidths[index] = Math.max(columnWidths[index] ?? 0, MIN_SHEET_COLUMN_PX);
        return;
      }
      const estimated = estimateSheetColumnPx(text);
      if (estimated >= MAX_SHEET_COLUMN_PX) {
        // A paragraph-sized cell does not get to size its column: Excel lets
        // such text spill past the column or wrap inside it, and sizing from it
        // here is what pushed the 序号 column to the ceiling when an
        // instruction line lived in cell A1. Kept as a fallback for a column
        // where every cell is that long.
        paragraphWidths[index] = Math.max(paragraphWidths[index] ?? 0, estimated);
        return;
      }
      columnWidths[index] = Math.max(columnWidths[index] ?? 0, estimated);
    };
    if (ref) {
      const range = XLSX.utils.decode_range(ref);
      usedRangeEndColumn = range.e.c;
      columnCount = range.e.c - range.s.c + 1;
      for (let r = range.s.r; r <= range.e.r; r++) {
        const cells: string[] = [];
        for (let c = range.s.c; c <= range.e.c; c++) {
          const columnIndex = c - range.s.c;
          const declaredWidth = declaredSheetColumnPx(declaredColumns[c]);
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = sheet[addr];
          if (!cell) {
            cells.push('<td></td>');
            recordColumnWidth(columnIndex, null, declaredWidth);
            continue;
          }
          const text = String(cell.w ?? cell.v ?? '');
          const content = renderSpreadsheetCellContent(text);
          const cellStyle = sheetCellCss ? sheetCellCss.get(addr) ?? '' : legacyCellStyleCss(cell.s);
          const styleAttr = cellStyle ? ` style="${escapeAttr(cellStyle)}"` : '';
          cells.push(`<td${styleAttr}>${content}</td>`);
          recordColumnWidth(columnIndex, text, declaredWidth);
        }
        rows.push(`<tr>${cells.join('')}</tr>`);
      }
    }

    // Charts retain their worksheet drawing anchor. A chart whose left edge
    // starts after the used cell range belongs beside the grid; overlapping or
    // unanchored charts stay below it so they never obscure shared cell data.
    const embeddedCharts = chartsBySheet.get(sheetIndex) ?? [];
    const rightCharts = usedRangeEndColumn === undefined
      ? []
      : embeddedCharts.filter(item => (
          item.anchor !== undefined && item.anchor.fromColumn > usedRangeEndColumn
        ));
    const rightChartSet = new Set(rightCharts);
    const bottomCharts = embeddedCharts.filter(item => !rightChartSet.has(item));
    const rightChartsHtml = rightCharts.length
      ? `<div class="sheet-charts sheet-charts-right">${rightCharts.map(item => item.html).join('')}</div>`
      : '';
    const bottomChartsHtml = bottomCharts.length
      ? `<div class="sheet-charts sheet-charts-bottom">${bottomCharts.map(item => item.html).join('')}</div>`
      : '';
    const embeddedImages = embeddedBySheet.get(sheetIndex) ?? [];
    const embeddedHtml = embeddedImages.length
      ? `<h3 class="sheet-title">${escapeHtml(sheetName)} 图片</h3><div class="sheet-images">${embeddedImages.join('')}</div>`
      : '';

    // The grid is laid out from these widths (table-layout: fixed), so a column
    // keeps its width instead of the browser re-deriving one from the text on
    // every screen.
    const resolvedWidths = Array.from({ length: columnCount }, (_, index) => {
      const contentWidth = columnWidths[index] ?? paragraphWidths[index] ?? MIN_SHEET_COLUMN_PX;
      // A declared width is a floor, never the final answer. A sheet may size a
      // column narrower than the text in it — that is exactly what Excel relies
      // on when it lets a long label spill into the empty cell beside it — and a
      // grid cell cannot spill, it can only wrap. Sizing from the declaration
      // alone turned a title into a one-character-per-line column, so the
      // content wins and the declared width only keeps a deliberately wide
      // column wide.
      return Math.max(contentWidth, declaredWidths[index] ?? 0);
    });
    const gridWidth = resolvedWidths.reduce((sum, width) => sum + width, 0);
    const colgroup = resolvedWidths.length
      ? `<colgroup>${resolvedWidths
          .map(width => `<col style="width:${width}px">`)
          .join('')}</colgroup>`
      : '';
    const tableStyles: string[] = [];
    if (gridWidth > 0) tableStyles.push(`max-width:${gridWidth}px`);
    if (sheetCellCss && embeddedObjects.baseFontFamily) tableStyles.push(`font-family:${embeddedObjects.baseFontFamily}`);
    // A styled workbook draws its own header row; the generic bold/grey first
    // row is only for files that carry no formatting (csv, tsv, xls, or an
    // xlsx whose styles could not be read).
    const tableClassAttr = sheetCellCss ? ' class="sheet-styled"' : '';
    const tableStyleAttr = tableStyles.length ? ` style="${escapeAttr(tableStyles.join(';'))}"` : '';
    const sheetScrollStyle = rightCharts.length > 0 && gridWidth > 0
      ? ` style="width:${gridWidth}px"`
      : '';
    const gridHtml = `<div class="sheet-scroll"${sheetScrollStyle}><table${tableClassAttr}${tableStyleAttr}>${colgroup}${rows.join('')}</table></div>`;
    const gridAndRightChartsHtml = rightChartsHtml
      ? `<div class="sheet-layout">${gridHtml}${rightChartsHtml}</div>`
      : gridHtml;

    return `<section class="sheet" data-name="${escapeAttr(sheetName)}">
      <h3 class="sheet-title">${escapeHtml(sheetName)}</h3>
      ${gridAndRightChartsHtml}
      ${bottomChartsHtml}
      ${embeddedHtml}
    </section>`;
  });

  if (embeddedImageSkipped > 0) {
    warnings.push(`${embeddedImageSkipped} embedded image(s) were skipped (unsupported or over the limit).`);
  }
  if (embeddedChartSkipped > 0) {
    warnings.push(`${embeddedChartSkipped} chart(s) were skipped (unsupported or over the limit).`);
  }

  if (!sheetsHtml.some(s => s.includes('<tr>'))) {
    warnings.push('Spreadsheet preview is empty; sharing the raw file instead.');
    return { html: '', warnings };
  }

  const css = `
    .sheet { margin-bottom: 24px; }
    .sheet:last-child { margin-bottom: 0; }
    .sheet-title { font: 600 14px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111827; margin: 0 0 8px; }
    .sheet-scroll { overflow-x: auto; border: 1px solid #e5e7eb; border-radius: 4px; background: #fff; }
    /* The table carries the sum of the estimated column widths as its max-width
       (see estimateSheetColumnPx) and lays out with table-layout: fixed, so the
       <colgroup> shipped with each sheet is honoured instead of the browser
       re-deriving column widths from the text. The grid still fills the page up
       to that budget, and a viewport narrower than it scrolls inside
       .sheet-scroll rather than squeezing every column. */
    .sheet table { border-collapse: collapse; width: 100%; table-layout: fixed; font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111827; }
    /* Cells wrap instead of staying on one line: a questionnaire/notes sheet
       routinely puts a whole paragraph in one cell (instructions, open-ended
       answers), and with nowrap that single cell stretched its column to the
       full sentence width while every other column stayed narrow. Wrapping lets
       the fixed widths above stand, and long unbroken strings (ids, urls) still
       break instead of overflowing. */
    .sheet th, .sheet td { border: 1px solid #e5e7eb; padding: 4px 8px; min-width: 60px; white-space: normal; overflow-wrap: break-word; word-break: break-word; vertical-align: top; }
    .sheet table:not(.sheet-styled) tr:first-child th, .sheet table:not(.sheet-styled) tr:first-child td { font-weight: 600; background: #f9fafb; }
    .cell-img { max-width: 120px; max-height: 120px; object-fit: contain; border: 1px solid #e5e7eb; border-radius: 4px; vertical-align: middle; display: inline-block; margin: 2px; }
    .sheet-layout { display: flex; align-items: flex-start; gap: 12px; max-width: 100%; overflow-x: auto; }
    .sheet-layout > .sheet-scroll { flex: 0 0 auto; overflow: visible; }
    .sheet-charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr)); gap: 12px; margin-top: 12px; }
    .sheet-charts-right { display: flex; flex: 0 0 auto; margin-top: 0; }
    .sheet-charts-right .sheet-chart { flex: 0 0 720px; width: 720px; }
    .sheet-chart { display: block; width: 100%; max-width: 720px; overflow: hidden; background: #fff; border: 1px solid #e5e7eb; border-radius: 4px; }
    .sheet-chart svg { display: block; width: 100%; height: auto; }
    .sheet-images { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .sheet-images img { max-width: 160px; max-height: 160px; object-fit: contain; border: 1px solid #e5e7eb; border-radius: 4px; }
  `;
  const script = `
    (function () {
      var tabs = document.getElementById('sheet-tabs');
      if (!tabs) return;
      var sections = Array.prototype.slice.call(document.querySelectorAll('.sheet'));
      tabs.addEventListener('click', function (e) {
        var btn = e.target.closest('button');
        if (!btn) return;
        var i = Number(btn.getAttribute('data-index'));
        Array.prototype.slice.call(tabs.children).forEach(function (b) { b.classList.toggle('is-active', b === btn); });
        sections.forEach(function (s, idx) { s.style.display = idx === i ? '' : 'none'; });
      });
    })();
  `;
  return {
    html: wrapXlsxPage(buildTitle(fileName), css, sheetsHtml, script),
    warnings,
  };
}

// --- PDF -------------------------------------------------------------------
//
// A PDF used to be uploaded as its raw bytes, and the packager keeps a raw
// binary document as the download it always was — so the share URL handed the
// file straight back to the browser, which opened it in the built-in PDF
// viewer. That viewer's tab title is the document's own `/Title` metadata; with
// none it falls back to the URL's file name, and with neither it shows
// `(anonymous)`. `/Title` is written by whatever produced the file (Word,
// Feishu, LaTeX) and is simply absent on engine-generated PDFs — which is why
// testers saw a title on some shares and `(anonymous)` on others, and why the
// fix belongs on this side: the share page shows exactly what we upload.
//
// Snapshotting the pages instead gives the shared page a real <title>, like
// docx/pptx already get. The pages are rasterized because nothing in the client
// can turn a PDF content stream back into markup; the trade-off is that the
// text stops being selectable on the shared page.

// Width the pages are rasterized at. Wider only costs bytes — the browser
// scales the <img> back down to the column — so this is the point where body
// text is comfortably readable, not a device-resolution one.
const PDF_SNAPSHOT_RENDER_WIDTH_PX = 1100;
// A page taller than this gets scaled back to fit. Printing a long web page to
// PDF produces one page with a far taller aspect ratio than A4, and rasterizing
// it at the full width allocates a canvas the browser will not hand out.
const PDF_SNAPSHOT_MAX_PAGE_HEIGHT_PX = 4200;

const PDF_SNAPSHOT_CSS = `
  .pdf-snapshot { display: flex; flex-direction: column; align-items: center; gap: 16px; }
  .pdf-snapshot .pdf-page { display: block; width: 100%; max-width: ${PDF_SNAPSHOT_RENDER_WIDTH_PX}px; height: auto; background: #fff; border-radius: 4px; box-shadow: 0 2px 12px rgba(0,0,0,0.12); }
`;

// Pages beyond this stay out of the snapshot. A truncated shared document still
// beats a share that refuses to upload.
const MAX_PDF_SNAPSHOT_PAGES = 80;
// Text pages are re-encoded as WebP, where the glyph edges are the expensive
// part, so they get a higher quality than the artwork default in WEBP_QUALITY.
const PDF_SNAPSHOT_WEBP_QUALITY = 0.92;
// Ceiling for the embedded page images, measured on the decoded bytes (i.e.
// before base64's 4/3 expansion). The packager rejects a document archive over
// MAX_CLIENT_ARCHIVE_BYTES (22 MiB) with an error, and the snapshot content has
// its own MAX_ARTIFACT_SHARE_CONTENT_CHARS (30M chars) bound; deflate brings
// the base64 payload back to roughly the decoded size, so 12 MiB of pixels
// leaves both limits room for the markup around them.
const MAX_PDF_SNAPSHOT_IMAGE_BYTES = 12 * 1024 * 1024;

/** `data:image/...;base64,...` payload size in bytes. */
function dataUrlPayloadBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((base64.length * 3) / 4);
}

function encodePdfPageImage(canvas: HTMLCanvasElement): string {
  const webp = canvas.toDataURL('image/webp', PDF_SNAPSHOT_WEBP_QUALITY);
  // toDataURL silently falls back to PNG when WebP encoding is unavailable.
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
}

async function snapshotPdf(
  fileName: string,
  data: ArrayBuffer,
): Promise<DocumentSnapshotResult> {
  const warnings: string[] = [];
  try {
    if (typeof document === 'undefined') {
      throw new Error('no DOM available to rasterize the pages');
    }
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = getPdfJsWorkerSrc();
    const pdf = await pdfjs.getDocument({
      data: new Uint8Array(data),
      // Same cMap / standard-font configuration as the in-app preview and the
      // library thumbnail: without it a CJK PDF (ReportLab's STSong-Light and
      // friends) rasterizes into table rules with no glyphs on them.
      ...getPdfJsDocumentOptions(),
    }).promise;

    try {
      const pageTotal = pdf.numPages;
      const lastPage = Math.min(pageTotal, MAX_PDF_SNAPSHOT_PAGES);
      const pages: string[] = [];
      let imageBytes = 0;

      for (let pageNumber = 1; pageNumber <= lastPage; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(
          PDF_SNAPSHOT_RENDER_WIDTH_PX / baseViewport.width,
          PDF_SNAPSHOT_MAX_PAGE_HEIGHT_PX / baseViewport.height,
        );
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('PDF page canvas is unavailable');
        // A PDF page is transparent wherever the document paints nothing, and
        // the shared page draws on white cards — bake the paper in.
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: context, viewport }).promise;
        const dataUrl = encodePdfPageImage(canvas);
        // Release the backing store now: at this size a live canvas is several
        // megabytes, and holding one per page until GC would exhaust the
        // renderer on a long document.
        canvas.width = 0;
        canvas.height = 0;

        const bytes = dataUrlPayloadBytes(dataUrl);
        // The first page is kept whatever it weighs, so the snapshot is never
        // empty; after that the budget decides.
        if (pages.length > 0 && imageBytes + bytes > MAX_PDF_SNAPSHOT_IMAGE_BYTES) {
          warnings.push(
            `${lastPage - pages.length} page(s) were left out to stay under the share size limit.`,
          );
          break;
        }
        imageBytes += bytes;
        pages.push(`<img class="pdf-page" src="${dataUrl}" alt="Page ${pageNumber}" loading="lazy">`);
      }

      if (pageTotal > lastPage) {
        warnings.push(
          `Only the first ${lastPage} of ${pageTotal} page(s) are included in the shared page.`,
        );
      }
      if (!pages.length) {
        warnings.push('PDF preview is empty; sharing the raw file instead.');
        return { html: '', warnings };
      }

      return {
        html: wrapSnapPage(
          buildTitle(fileName),
          PDF_SNAPSHOT_CSS,
          `<div class="pdf-snapshot">${pages.join('')}</div>`,
          '',
        ),
        warnings,
      };
    } finally {
      await pdf.destroy().catch(() => undefined);
    }
  } catch (e) {
    return {
      html: '',
      warnings: [
        `PDF conversion failed (${e instanceof Error ? e.message : String(e)}); sharing the raw file instead.`,
      ],
    };
  }
}

// --- HTML wrapping ---------------------------------------------------------

function buildTitle(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '');
  return escapeHtml(base || 'Shared document');
}

function wrapSnapPage(title: string, css: string, body: string, script = ''): string {
  return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${css}</style></head>
<body style="margin:0;padding:24px;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">${body}</body>
${script ? `<script>${script}</script>` : ''}</html>`;
}

function wrapXlsxPage(title: string, css: string, sheetsHtml: string[], script: string): string {
  const tabbar =
    sheetsHtml.length > 1
      ? `<div id="sheet-tabs" class="sheet-tabs" role="tablist">${sheetsHtml
          .map(
            (_, i) =>
              `<button type="button" data-index="${i}"${i === 0 ? ' class="is-active"' : ''}>${escapeHtml(
                (sheetsHtml[i].match(/data-name="([^"]*)"/) || [])[1] || `Sheet ${i + 1}`,
              )}</button>`,
          )
          .join('')}</div>`
      : '';
  const root = sheetsHtml
    .map((section, i) => {
      // Re-apply per-sheet hidden state for tab switching.
      return section.replace('<section', `<section${i === 0 ? '' : ' style="display:none"'}`);
    })
    .join('');
  return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${css}.sheet-tabs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}.sheet-tabs button{font:500 13px/1 system-ui,-apple-system,'Segoe UI',sans-serif;padding:7px 12px;border:1px solid #e5e7eb;background:#fff;color:#374151;border-radius:999px;cursor:pointer}.sheet-tabs button.is-active{background:#1f2937;color:#fff;border-color:#1f2937}</style></head>
<body style="margin:0;padding:24px;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">${tabbar}${root}</body>
<script>${script}</script></html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}

/**
 * Convenience: snapshot a document artifact and return the HTML as a
 * `data:text/html;base64,<...>` string ready to send to the main process,
 * or an empty string when the type isn't one of the convertible ones (those
 * stay raw).
 */
export async function snapshotDocumentShareContent(options: {
  fileName: string;
  content: string;
  filePath?: string;
}): Promise<{ content: string; warnings: string[] }> {
  const extension = resolveDocumentShareExtension(options.fileName, options.filePath);
  const shareable = ['.pptx', '.docx', '.xlsx', '.xls', '.xlsm', '.csv', '.tsv', '.md', '.markdown', '.yaml', '.yml', '.txt', '.pdf'].includes(extension);
  if (!shareable) return { content: options.content, warnings: [] };

  // If the content is already an HTML snapshot, leave it alone.
  const trimmed = (options.content || '').trim();
  if (trimmed.startsWith('data:') && dataUrlContentType(trimmed).startsWith('text/html')) {
    return { content: options.content, warnings: [] };
  }

  const result = await snapshotDocumentAsHtml({ ...options });
  if (!result.html) return { content: options.content, warnings: result.warnings };
  return {
    content: base64DataUrl(encodeToArrayBuffer(result.html), 'text/html'),
    warnings: result.warnings,
  };
}
