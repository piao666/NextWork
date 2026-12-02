import 'katex/dist/katex.min.css';
import 'katex/contrib/mhchem';

import { FolderIcon } from '@heroicons/react/24/outline';
import { ArtifactLocalFileHost, ArtifactPreviewProtocol } from '@shared/artifactPreview/constants';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
// @ts-ignore
import rehypeKatex from 'rehype-katex';
// @ts-ignore
import rehypeRaw from 'rehype-raw';
// @ts-ignore
import remarkMath from 'remark-math';

import { useLocalFileRescue } from '../providers/LocalFileRescueProvider';
import { resolveFileLinkDisplayText } from '../services/artifactParser';
import { buildCandidateFromLinkText, type LocalFileRescueResolver } from '../services/artifactPathRescue';
import { i18nService } from '../services/i18n';
import { type ShellActionResult, showShellFailureToast, showToast } from '../utils/localFileActions';
import { getLocalServiceLinkIcon } from './artifacts/artifactIconPolicy';
import { splitMarkdownIntoChunks } from './artifacts/markdownChunking';
import { preprocessMarkdown, REMARK_GFM_NO_SINGLE_TILDE } from './artifacts/share/markdownPreprocess';
import CodeBlock from './CodeBlock';
import { getMarkdownFileLinkAppearance } from './markdownFileLinkAppearance';

// DingTalk's client deep-link scheme (dingtalk://dingtalkclient/...) arrives in
// tool output — e.g. the 日报/日志 receipt's "在钉钉中查看" link — and has to
// survive this XSS whitelist, otherwise the href is rewritten to an empty
// string and clicking the link does nothing. Like mailto/tel it is handed to
// the OS, never evaluated inside the renderer.
const SAFE_URL_PROTOCOLS = new Set(['http', 'https', 'mailto', 'tel', 'file', 'localfile', 'kit', 'dingtalk']);
const INTERNAL_URL_PROTOCOLS = new Set(['kit']);
/**
 * Inline image payloads stay renderable: shared documents and generated
 * markdown embed local pictures as `data:image/*`. Every other `data:` type —
 * notably `data:text/html`, which would be a scripting surface — stays blocked.
 */
const SAFE_DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+[;,]/i;
const LINK_CLASS_NAME = 'text-primary hover:text-primary-hover underline decoration-primary/50 hover:decoration-primary transition-colors break-words [overflow-wrap:anywhere]';
const LARGE_MARKDOWN_RENDER_THRESHOLD = 8 * 1024;
// 全量渲染硬闸：超过它的 markdown 一律截断后再渲染。这是「parse 本身都会死」
// 的极端值兜底（32MB），正常文件永远碰不到——虚拟化分块渲染（markdownChunking）
// 把 10MB 级文档的 parse+commit 摊到视口附近，硬闸只拦病态输入。
export const MARKDOWN_FULL_RENDER_LIMIT = 32 * 1024 * 1024;
const MARKDOWN_TRUNCATED_HEAD = 128 * 1024;
const MARKDOWN_TRUNCATED_TAIL = 32 * 1024;
// 超过它就启用分块虚拟化渲染：视口外的块渲染成高度占位，滚到哪渲染到哪
// （LazyRenderTurn 同款模式 + 上游 file-preview-modal 的 .code-chunk 思路）。
// 低于它的文档全量渲染没有感知成本，不值得挂观察器。
const MARKDOWN_VIRTUALIZE_THRESHOLD = 96 * 1024;
// 视口外块的高度估算：正文行高 32px（leading-[32px]），再摊入标题/列表的富余。
const MARKDOWN_CHUNK_ESTIMATED_LINE_HEIGHT = 34;
// 收起态的高度上限。旧值是 420px，配的是纯文本截断预览，用户看到的就是「一条窄窗、
// 底部还没看完就没了」。现在收起态渲染的是完整 markdown，上限放宽到 560px，
// 块内自己滚到底就能看完，既不截内容也不把整段会话撑长。
const LARGE_MARKDOWN_COLLAPSED_MAX_HEIGHT_CLASS = 'max-h-[560px]';
type MarkdownSpacing = 'normal' | 'compact';

export const shouldUseLargeMarkdownPreview = (content: string): boolean =>
  content.length > LARGE_MARKDOWN_RENDER_THRESHOLD;

const formatContentSize = (bytes: number): string => {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  return `${Math.ceil(bytes / 1024)} KB`;
};

const encodeLocalFileDestination = (value: string): string => {
  const normalized = /^[A-Za-z]:[\\/]/.test(value)
    ? value.replace(/\\/g, '/')
    : value;
  const encoded = encodeURI(normalized);
  return encoded
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
};

const encodeFileUrlDestination = (dest: string): string => {
  const trimmed = dest.trim();
  let core = trimmed;
  let prefix = '';
  let suffix = '';
  if (core.startsWith('<') && core.endsWith('>')) {
    prefix = '<';
    suffix = '>';
    core = core.slice(1, -1);
  }

  if (!/^(?:file:\/\/|[A-Za-z]:[\\/]|\/)/i.test(core)) {
    return dest;
  }

  const encoded = encodeLocalFileDestination(core);
  return dest.replace(trimmed, `${prefix}${encoded}${suffix}`);
};

const findMarkdownLinkEnd = (input: string, start: number): number => {
  let depth = 1;
  for (let i = start; i < input.length; i += 1) {
    const char = input[i];
    if (char === '\\') {
      i += 1;
      continue;
    }
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    if (char === '\n') {
      return -1;
    }
  }
  return -1;
};

const encodeFileUrlsInMarkdown = (content: string): string => {
  let result = '';
  let cursor = 0;
  while (cursor < content.length) {
    const openIndex = content.indexOf('](', cursor);
    if (openIndex === -1) {
      result += content.slice(cursor);
      break;
    }

    result += content.slice(cursor, openIndex + 2);
    const destStart = openIndex + 2;
    const destEnd = findMarkdownLinkEnd(content, destStart);
    if (destEnd === -1) {
      result += content.slice(destStart);
      break;
    }

    const dest = content.slice(destStart, destEnd);
    result += encodeFileUrlDestination(dest);
    result += ')';
    cursor = destEnd + 1;
  }
  return result;
};

/**
 * Normalize multi-line display math blocks for remark-math compatibility.
 * remark-math treats $$ like code fences: opening $$ must be on its own line,
 * and closing $$ must also be on its own line.
 * LLMs often output $$content\n...\ncontent$$ which breaks parsing and corrupts
 * all subsequent markdown. This function normalizes such blocks.
 */
const normalizeDisplayMath = (content: string): string => {
  return content.replace(/\$\$([\s\S]+?)\$\$/g, (match, inner) => {
    if (!inner.includes('\n')) {
      return match;
    }
    return `$$\n${inner.trim()}\n$$`;
  });
};

/**
 * Elements stripped from rehype-raw output. React never executes a `<script>`
 * created via createElement, but keeps embedded/foreign-content elements like
 * `<iframe>`/`<object>` live; drop them outright.
 */
const PRUNED_ELEMENTS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'style', 'base']);

/**
 * With rehype-raw active, raw HTML becomes real elements. React only binds
 * known camelCase event handlers; an all-lowercase `onerror`/`onload="..."`
 * attribute on a raw element is rendered as a plain DOM attribute and browsers
 * DO execute it, so delete every `on*` attribute.
 */
function rehypePruneDangerous() {
  return (tree: any): void => {
    const prune = (parent: any): void => {
      if (!parent || !Array.isArray(parent.children)) return;
      const kept: unknown[] = [];
      for (const child of parent.children) {
        if (child && typeof child === 'object' && child.type === 'element') {
          if (PRUNED_ELEMENTS.has(child.tagName)) {
            continue;
          }
          if (child.properties) {
            for (const key of Object.keys(child.properties)) {
              if (/^on/i.test(key)) delete child.properties[key];
            }
          }
        }
        prune(child);
        kept.push(child);
      }
      parent.children = kept;
    };
    prune(tree);
  };
}

/**
 * rehype-raw's position-based re-tokenization injects runs of `\n` text
 * characters around a GFM table that sits between a user's `<div>` open and
 * closing tags (~one newline per source line it jumps across). Collapse 3+
 * consecutive newlines to a single paragraph break, keeping `<pre>` verbatim.
 */
function rehypeCollapseLineBreaks() {
  return (tree: any): void => {
    const visit = (node: any, inPre: boolean): void => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'text') {
        collapse(node, inPre);
        return;
      }
      if (Array.isArray(node.children)) {
        visitChildren(node.children, inPre || (node.type === 'element' && node.tagName === 'pre'));
      }
    };
    // Merge adjacent text siblings first: the whitespace artifact arrives as
    // several small text nodes that concatenate into a long newline run in the
    // rendered HTML, so per-node collapsing never sees the full run.
    const visitChildren = (children: unknown[], inPre: boolean): void => {
      const merged: unknown[] = [];
      for (const child of children) {
        const last = merged[merged.length - 1] as any;
        if (
          child &&
          typeof child === 'object' &&
          (child as any).type === 'text' &&
          last &&
          typeof last === 'object' &&
          (last as any).type === 'text' &&
          typeof (last as any).value === 'string' &&
          typeof (child as any).value === 'string' &&
          !inPre
        ) {
          (last as any).value += (child as any).value;
          continue;
        }
        merged.push(child);
      }
      for (const child of merged) visit(child, inPre);
      children.length = 0;
      children.push(...merged);
    };
    const collapse = (node: any, inPre: boolean): void => {
      if (inPre || typeof node.value !== 'string') return;
      node.value = node.value.replace(/\n{3,}/g, '\n\n');
    };
    visit(tree, false);
  };
}

export const safeUrlTransform = (url: string): string => {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;

  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed;
  }

  const match = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!match) {
    return trimmed;
  }

  const protocol = match[1].toLowerCase();
  if (SAFE_URL_PROTOCOLS.has(protocol)) {
    return trimmed;
  }
  if (protocol === 'data' && SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }

  return '';
};

const getHrefProtocol = (href: string): string | null => {
  const trimmed = href.trim();
  const match = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!match) return null;
  return match[1].toLowerCase();
};

const isExternalHref = (href: string): boolean => {
  if (/^[A-Za-z]:[\\/]/.test(href.trim())) return false;
  const protocol = getHrefProtocol(href);
  if (!protocol) return false;
  if (INTERNAL_URL_PROTOCOLS.has(protocol)) return false;
  return protocol !== 'file' && protocol !== 'localfile';
};

export const isInternalHref = (href: string): boolean => {
  const protocol = getHrefProtocol(href);
  return !!protocol && INTERNAL_URL_PROTOCOLS.has(protocol);
};

const openExternalViaDefaultBrowser = async (url: string): Promise<boolean> => {
  const openExternal = (window as any)?.electron?.shell?.openExternal;
  if (typeof openExternal !== 'function') {
    return false;
  }

  try {
    const result = await openExternal(url);
    return !!result?.success;
  } catch (error) {
    console.error('Failed to open external link with system browser:', url, error);
    return false;
  }
};

const openExternalViaAnchorFallback = (url: string): void => {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
};

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const stripHashAndQuery = (value: string): string => value.split('#')[0].split('?')[0];

const stripFileProtocol = (value: string): string => {
  const protocolMatch = value.match(/^(?:file|localfile):\/\//i);
  let cleaned = protocolMatch ? value.slice(protocolMatch[0].length) : value;
  // `localfile://local/C:/x` 的占位 host 要一起剥掉（见 ArtifactLocalFileHost）。
  if (protocolMatch && /^localfile:/i.test(value)) {
    cleaned = cleaned.replace(/^(?:local|localhost)\//i, '');
  }
  cleaned = safeDecodeURIComponent(cleaned);
  if (/^\/[A-Za-z]:/.test(cleaned)) {
    cleaned = cleaned.slice(1);
  }
  return cleaned;
};

const hasFileExtension = (value: string): boolean => /\.[A-Za-z0-9]{1,6}$/.test(value);

const looksLikeDirectory = (value: string): boolean => {
  if (!value) return false;
  if (value.endsWith('/') || value.endsWith('\\')) return true;
  return !hasFileExtension(value);
};

const isLikelyLocalFilePath = (href: string): boolean => {
  if (!href) return false;
  if (/^file:\/\//i.test(href)) return true;
  if (/^localfile:\/\//i.test(href)) return true;
  if (/^[A-Za-z]:[\\/]/.test(href)) return true;
  if (href.startsWith('/') || href.startsWith('./') || href.startsWith('../')) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return false;

  const base = stripHashAndQuery(href);
  if (base.includes('/') || base.includes('\\')) return true;

  const extMatch = base.match(/\.([A-Za-z0-9]{1,6})$/);
  if (!extMatch) return false;
  const ext = extMatch[1].toLowerCase();
  const commonTlds = new Set(['com', 'net', 'org', 'io', 'cn', 'co', 'ai', 'app', 'dev', 'gov', 'edu']);
  return !commonTlds.has(ext);
};

const toFileHref = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, '/');
  const encoded = encodeLocalPathForUrl(normalized);
  if (/^[A-Za-z]:/.test(filePath)) {
    return `file:///${encoded}`;
  }
  if (normalized.startsWith('/')) {
    return `file://${encoded}`;
  }
  return `file://${encoded}`;
};

const encodeLocalPathForUrl = (filePath: string): string => {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .map((segment, index) => {
      if (index === 0 && segment === '') return '';
      if (/^[A-Za-z]:$/.test(segment)) return segment;
      return encodeURIComponent(segment).replace(/\(/g, '%28').replace(/\)/g, '%29');
    })
    .join('/');
};

const toLocalFileSrc = (filePath: string): string => {
  const normalized = stripFileProtocol(stripHashAndQuery(filePath.trim()));
  const encoded = encodeLocalPathForUrl(normalized);
  // 必须带 host，空 host 的 localfile:/// 在渲染进程里是 Invalid URL（见 ArtifactLocalFileHost）。
  const host = ArtifactLocalFileHost.Placeholder;
  if (encoded.startsWith('/')) {
    return `${ArtifactPreviewProtocol.LocalFile}://${host}${encoded}`;
  }
  return `${ArtifactPreviewProtocol.LocalFile}://${host}/${encoded}`;
};

const isRemoteOrInlineImageSrc = (src: string): boolean => {
  return /^(?:https?|data|blob):/i.test(src);
};

export const normalizeMarkdownLocalFilePath = (value: string): string => {
  const cleaned = stripHashAndQuery(value.trim());
  if (/^file:/i.test(cleaned)) return stripFileProtocol(cleaned);
  let normalized = cleaned.replace(/^localfile:\/\//i, '');
  if (/^\/[A-Za-z]:/.test(normalized)) normalized = normalized.slice(1);
  return safeDecodeURIComponent(normalized);
};

export const resolveMarkdownImageSrc = (
  src: unknown,
  alt: unknown,
  resolveLocalFilePath?: (href: string, text: string) => string | null
): string | undefined => {
  if (typeof src !== 'string') return undefined;

  const srcValue = src.trim();
  if (!srcValue || isRemoteOrInlineImageSrc(srcValue)) {
    return srcValue || undefined;
  }

  const altText = typeof alt === 'string' ? alt : '';
  const resolvedPath = resolveLocalFilePath ? resolveLocalFilePath(srcValue, altText) : null;
  if (resolvedPath) {
    return toLocalFileSrc(resolvedPath);
  }

  if (/^(?:file|localfile):\/\//i.test(srcValue)) {
    return toLocalFileSrc(srcValue);
  }

  if (srcValue.startsWith('/') && !srcValue.startsWith('//')) {
    return toLocalFileSrc(srcValue);
  }

  if (/^[A-Za-z]:[\\/]/.test(srcValue)) {
    return toLocalFileSrc(srcValue);
  }

  return srcValue;
};

const getLocalPathFromLink = (
  href: string | null,
  text: string,
  resolveLocalFilePath?: (href: string, text: string) => string | null
): string | null => {
  // href 允许为 null（如 [报告.docx]() ），但仍要把调用转给 resolver：它可能靠
  // 显示文字（text）解析出真实路径，见 MarkdownContent.test.ts 的空链接用例。
  const resolved = resolveLocalFilePath ? resolveLocalFilePath(href ?? '', text) : null;
  if (resolved) return resolved;
  if (!href) return null;
  if (!isLikelyLocalFilePath(href)) return null;
  const rawPath = stripFileProtocol(stripHashAndQuery(href));
  const decoded = safeDecodeURIComponent(rawPath);
  return decoded || rawPath || null;
};

const findFallbackPathFromContext = (
  anchor: HTMLAnchorElement | null,
  fileName: string,
  resolveLocalFilePath?: (href: string, text: string) => string | null
): string | null => {
  const trimmedName = fileName.trim();
  if (!trimmedName || trimmedName.includes('/') || trimmedName.includes('\\')) {
    return null;
  }

  if (!anchor || typeof anchor.closest !== 'function') return null;
  const container = anchor.closest('.markdown-content');
  if (!container) return null;

  const anchors = Array.from(container.querySelectorAll('a'));
  const index = anchors.indexOf(anchor);
  if (index <= 0) return null;

  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = anchors[i] as HTMLAnchorElement;
    const candidateHref = candidate.getAttribute('href');
    const candidateText = candidate.textContent ?? '';
    const basePath = getLocalPathFromLink(candidateHref, candidateText, resolveLocalFilePath);
    if (!basePath || !looksLikeDirectory(basePath)) {
      continue;
    }

    const normalizedBase = basePath.replace(/[\\/]+$/, '');
    return `${normalizedBase}/${trimmedName}`;
  }

  return null;
};

const createMarkdownComponents = (
  resolveLocalFilePath?: (href: string, text: string) => string | null,
  showRevealInFolderAction = false,
  onImageClick?: (image: { src: string; alt?: string | null }) => void,
  spacing: MarkdownSpacing = 'normal',
  rescueLocalFilePath?: LocalFileRescueResolver | null,
) => ({
  details: ({ node: _node, className: _className, children, ...props }: any) => (
    <div className="my-2" {...props}>{children}</div>
  ),
  summary: ({ node: _node, className: _className, children, ...props }: any) => (
    <p className="my-2 font-medium text-foreground" {...props}>{children}</p>
  ),
  p: ({ node: _node, className: _className, children, ...props }: any) => (
    // 段落只带 .markdown-paragraph 的字体规格（PingFang SC / 15px / 普通正文行高 20px，
    // 含硬换行的信息行取 22px + 行间 8px，均见 index.css），
    // 上下间距一律由外层决定——写死在此的 `my-3 first:mt-0 last:mb-0` 会顶掉紧凑间距。
    // 错误红字、次要色这类特例在调用处都带 `!important`（`[&_p]:!text-red-500` 等），仍能压过这里。
    <p className="markdown-paragraph" {...props}>
      {children}
    </p>
  ),
  strong: ({ node: _node, className: _className, children, ...props }: any) => (
    // 不加自己的颜色：正文色统一由 .markdown-content 容器决定（设计稿 #181818 / 深色 #868686）。
    <strong className="font-semibold" {...props}>
      {children}
    </strong>
  ),
  h1: ({ node: _node, className: _className, children, ...props }: any) => (
    <h1 className={`${spacing === 'compact' ? 'mt-3 mb-1.5' : 'mt-6 mb-3'} text-xl font-semibold leading-snug first:mt-0 text-foreground`} {...props}>
      {children}
    </h1>
  ),
  h2: ({ node: _node, className: _className, children, ...props }: any) => (
    <h2 className={`markdown-heading-h2 ${spacing === 'compact' ? 'mt-2.5 mb-1' : 'mt-5 mb-2.5'} first:mt-0 dark:text-foreground`} {...props}>
      {children}
    </h2>
  ),
  h3: ({ node: _node, className: _className, children, ...props }: any) => (
    <h3 className={`${spacing === 'compact' ? 'mt-2 mb-1' : 'mt-4 mb-2'} text-base font-semibold leading-snug first:mt-0 text-foreground`} {...props}>
      {children}
    </h3>
  ),
  h4: ({ node: _node, className: _className, children, ...props }: any) => (
    <h4 className={`${spacing === 'compact' ? 'mt-2 mb-1' : 'my-4'} text-[15px] font-semibold leading-6 first:mt-0`} {...props}>
      {children}
    </h4>
  ),
  ul: ({ node: _node, className: _className, children, ...props }: any) => (
    <ul className={`${spacing === 'compact' ? 'my-1 [li>&]:my-0.5' : 'my-3 [li>&]:my-1.5'} list-disc pl-5 first:mt-0 last:mb-0 marker:text-foreground/40`} {...props}>
      {children}
    </ul>
  ),
  ol: ({ node: _node, className: _className, children, ...props }: any) => (
    <ol className={`${spacing === 'compact' ? 'my-1 [li>&]:my-0.5' : 'my-3 [li>&]:my-1.5'} list-decimal pl-6 first:mt-0 last:mb-0 marker:text-foreground/55`} {...props}>
      {children}
    </ol>
  ),
  li: ({ node: _node, className: _className, children, ...props }: any) => (
    <li className={`${spacing === 'compact' ? 'my-0.5' : 'my-1.5'} pl-1`} {...props}>
      {children}
    </li>
  ),
  blockquote: ({ node: _node, className: _className, children, ...props }: any) => (
    <blockquote className={`${spacing === 'compact' ? 'my-1.5' : 'my-3'} border-l-4 border-primary pl-4 py-1 bg-surface-raised/30 rounded-r-lg text-foreground/90 overflow-x-auto`} {...props}>
      {children}
    </blockquote>
  ),
  pre: ({ node: _node, className: _className, children }: any) => (
    <>{children}</>
  ),
  code: CodeBlock,
  // 表格宽度：容器够宽时仍走 w-full 铺满（宽屏视觉不变）；容器不够宽时靠
  // 每个单元格的 min-w 撑开，由外层 overflow-x-auto 横向滚动。
  // 用 w-full + min-w（而不是 w-max）：w-max 取 max-content，长文本列（证据位置那种
  // 60+ 字）会把单列撑到 800px 以上，窄面板里要横滚好几屏；
  // min-w 只保证「每列至少 6rem」的可读下限，多余空间仍按内容分配。
  table: ({ node: _node, className: _className, children, ...props }: any) => (
    <div className={`${spacing === 'compact' ? 'my-2' : 'my-4'} overflow-x-auto rounded-xl border border-border`}>
      <table className="border-collapse w-max min-w-full" {...props}>
        {children}
      </table>
    </div>
  ),
  thead: ({ node: _node, className: _className, children, ...props }: any) => (
    <thead className="bg-surface-raised markdown-table-head" {...props}>
      {children}
    </thead>
  ),
  tbody: ({ node: _node, className: _className, children, ...props }: any) => (
    <tbody {...props}>
      {children}
    </tbody>
  ),
  tr: ({ node: _node, className: _className, children, ...props }: any) => (
    <tr className="divide-x divide-border h-10" {...props}>
      {children}
    </tr>
  ),
  // min-w-[6rem] 是列宽的「可读下限」：没有它时，中文每字都是合法断行点，
  // 窄容器下浏览器按 min-content 分宽，会把某一列压成「一个字一行」（右侧文件预览踩过）。
  // 6rem≈96px，一列能放 5-6 个汉字，配合外层 overflow-x-auto 整体横滚，不会挤压变形。
  th: ({ node: _node, className: _className, children, ...props }: any) => (
    <th className="markdown-table-head-cell min-w-[6rem] px-4 py-[9px] text-left dark:text-foreground" {...props}>
      {children}
    </th>
  ),
  td: ({ node: _node, className: _className, children, ...props }: any) => (
    <td className="markdown-table-cell min-w-[6rem] px-4 dark:text-foreground/90" {...props}>
      {children}
    </td>
  ),
  img: ({ node: _node, className: _className, src, alt, ...props }: any) => {
    const resolvedSrc = resolveMarkdownImageSrc(src, alt, resolveLocalFilePath);
    const altText = typeof alt === 'string' ? alt : null;
    return (
      <img
        className={`max-w-full max-h-96 object-contain rounded-xl ${spacing === 'compact' ? 'my-2' : 'my-4'}${onImageClick ? ' cursor-pointer hover:opacity-90 transition-opacity' : ''}`}
        src={resolvedSrc}
        alt={altText ?? undefined}
        onClick={onImageClick && resolvedSrc ? () => onImageClick({ src: resolvedSrc, alt: altText }) : undefined}
        {...props}
      />
    );
  },
  hr: ({ node: _node, ...props }: any) => (
    <hr className={`${spacing === 'compact' ? 'my-2' : 'my-5'} border-border`} {...props} />
  ),
  a: ({ node: _node, href, className: _className, children, ...props }: any) => {
    if (typeof href === 'string' && href.startsWith('#artifact-')) {
      return null;
    }

    const hrefValue = typeof href === 'string' ? href.trim() : '';
    const isInternalLink = !!hrefValue && isInternalHref(hrefValue);
    const isExternalLink = !!hrefValue && isExternalHref(hrefValue);
    const linkText = Array.isArray(children) ? children.join('') : String(children ?? '');
    const canResolveLocalPath = !!hrefValue || isLikelyLocalFilePath(linkText);
    const resolvedPath = canResolveLocalPath && !isInternalLink && !isExternalLink && resolveLocalFilePath
      ? resolveLocalFilePath(hrefValue, linkText)
      : null;
    const isLocalFilePath = !isInternalLink && !isExternalLink && (resolvedPath || (!!hrefValue && isLikelyLocalFilePath(hrefValue)));

    if (isInternalLink) {
      return (
        <span
          className="inline-flex max-w-full items-center rounded-md bg-surface-raised px-1.5 py-0.5 text-[0.9em] font-medium leading-normal text-foreground ring-1 ring-border/60 align-baseline"
          title={hrefValue}
        >
          <span className="min-w-0 truncate">{children}</span>
        </span>
      );
    }

    if (isLocalFilePath) {
      const rawPath = resolvedPath
        ?? stripFileProtocol(stripHashAndQuery(hrefValue));
      const decodedPath = safeDecodeURIComponent(rawPath);
      const filePath = decodedPath || rawPath;
      const isDirectoryLink = looksLikeDirectory(filePath);
      const fileAppearance = getMarkdownFileLinkAppearance(filePath);
      // 显示文字：模型把 percent-encode 的路径直接当链接文字写时（见
      // resolveFileLinkDisplayText），换成文件名。只影响显示，点击仍走 filePath。
      // 未命中时保持渲染 children，链接文字里的行内 Markdown（加粗等）不被降级成纯文本。
      const displayText = resolveFileLinkDisplayText(linkText, filePath);
      const linkLabel = displayText === linkText ? children : displayText;
      const shouldShowRevealInFolderAction = showRevealInFolderAction && !isDirectoryLink;
      // 「同名文件兜底」：模型手写的链接里目录可能被编错（现场见
      // services/artifactPathRescue.ts 顶部注释），打开失败后再按 basename 拉回真实
      // 路径重试一次。rescuePath 为 null 表示这条路不在兜底范围内（未挂 Provider、
      // 名字对不上或同名多份），此时行为与改动前完全一致。
      const rescuePath = (targetPath: string): string | null => (
        rescueLocalFilePath ? rescueLocalFilePath(targetPath) : null
      );
      // 「链接文字兜底」：href 打不开时，用 href 的目录 + 链接文字再拼一次（见
      // buildCandidateFromLinkText）。现场（2026-11-30 会话 bbe2c7d4）：模型手写的链接
      // 文字是完整文件名，href 的 percent-encode 却漏了一个字；文件是 exec 跑脚本生成的，
      // 不在 write/edit 入参索引里，同名兜底够不着 —— 靠链接文字才拉得回来。
      const candidateFromText = (targetPath: string): string | null => (
        buildCandidateFromLinkText(targetPath, linkText)
      );

      const handleClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
        e.preventDefault();
        const anchor = e.currentTarget;
        try {
          const result = await window.electron.shell.openPath(filePath);
          if (result?.success) {
            return;
          }

          // 先试同一条消息里上文给出的目录（`findFallbackPathFromContext`），再试同名
          // 文件兜底。顺序刻意如此：同轮上下文里的目录是模型当轮给出的，比按名字
          // 匹配更可能是它真正想指的那份。
          const fallbackPath = findFallbackPathFromContext(
            anchor,
            linkText,
            resolveLocalFilePath
          );
          if (fallbackPath) {
            const fallbackResult = await window.electron.shell.openPath(fallbackPath);
            if (!fallbackResult?.success) {
              const rescued = rescuePath(fallbackPath);
              if (rescued) {
                const rescuedResult = await window.electron.shell.openPath(rescued);
                if (rescuedResult?.success) return;
              }
              // 上文的目录不对时，回到 href 自己的目录，按链接文字再拼一次。
              const textCandidate = candidateFromText(filePath);
              if (textCandidate && textCandidate !== fallbackPath) {
                const candidateResult = await window.electron.shell.openPath(textCandidate);
                if (candidateResult?.success) return;
              }
              console.error('Failed to open file (fallback):', fallbackPath, fallbackResult?.error);
              // 带上实际试过的路径（2026-10-29）：客户点正文里的文件链接打不开时，提示原先
              // 只说「文件不存在」，他无法确认说的是哪条路径、也没法念回来核对。这里传的是
              // fallback 路径 —— 首选的 filePath 已经失败过一次，最后真正没打开的是它。
              showShellFailureToast(fallbackResult, 'openFileFailed', fallbackPath);
            }
          } else {
            const rescued = rescuePath(filePath);
            if (rescued) {
              const rescuedResult = await window.electron.shell.openPath(rescued);
              if (rescuedResult?.success) return;
            }
            const textCandidate = candidateFromText(filePath);
            if (textCandidate) {
              const candidateResult = await window.electron.shell.openPath(textCandidate);
              if (candidateResult?.success) return;
            }
            console.error('Failed to open file:', filePath, result?.error);
            // 报原路径：用户点的就是它，候选只是后台多试的一次。
            showShellFailureToast(result, 'openFileFailed', filePath);
          }
        } catch (error) {
          console.error('Failed to open file:', filePath, error);
          showToast(i18nService.t('openFileFailed'));
        }
      };

      const handleRevealInFolder = async (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        const anchor = e.currentTarget.parentElement?.querySelector('a');
        const linkedAnchor = anchor instanceof HTMLAnchorElement ? anchor : null;
        let lastResult: ShellActionResult | null = null;
        // 记下最后一次真正试过的路径，带进失败提示里（2026-10-29）：首选路径失败后会
        // 换 fallback 再试一次，界面上必须说清**最后没打开的是哪条**，否则客户拿到的
        // 路径跟他点的那个对不上。
        let lastAttemptedPath = filePath;

        const tryReveal = async (targetPath: string): Promise<boolean> => {
          lastAttemptedPath = targetPath;
          const result = await window.electron.shell.showItemInFolder(targetPath);
          lastResult = result ?? null;
          if (result?.success) {
            return true;
          }
          console.error('Failed to show item in folder:', targetPath, result?.error);
          return false;
        };

        try {
          if (await tryReveal(filePath)) {
            return;
          }

          const fallbackPath = findFallbackPathFromContext(
            linkedAnchor,
            linkText,
            resolveLocalFilePath
          );
          if (fallbackPath && fallbackPath !== filePath && await tryReveal(fallbackPath)) {
            return;
          }

          // 同名文件兜底：链接里的目录被模型编错时（见 artifactPathRescue.ts），
          // 「在文件夹中显示」也一并救回来 —— 否则点了只弹一句「文件不存在」。
          const rescueTarget = rescueLocalFilePath
            ? rescueLocalFilePath(fallbackPath ?? filePath)
            : null;
          if (rescueTarget && rescueTarget !== lastAttemptedPath && await tryReveal(rescueTarget)) {
            return;
          }

          // 链接文字兜底：回到 href 自己的目录，按链接文字再拼一次（见 candidateFromText）。
          const textCandidate = candidateFromText(filePath);
          if (textCandidate && await tryReveal(textCandidate)) {
            return;
          }

          showShellFailureToast(lastResult, 'showInFolderFailed', lastAttemptedPath);
        } catch (error) {
          console.error('Failed to show item in folder:', filePath, error);
          showToast(i18nService.t('showInFolderFailed'));
        }
      };

      return (
        <span className="group inline-flex max-w-full items-center gap-1 align-baseline">
          <a
            href={toFileHref(filePath)}
            onClick={handleClick}
            className={`markdown-file-chip cursor-pointer inline-flex min-w-0 max-w-full flex-nowrap items-center gap-1 rounded-[4px] px-1 py-0.5 no-underline break-words [overflow-wrap:anywhere] ${isDirectoryLink ? 'bg-[#294AFB]/[0.12] text-[#294AFB] hover:text-[#294AFB]' : ''}`}
            style={isDirectoryLink ? undefined : { color: fileAppearance.color, backgroundColor: fileAppearance.backgroundColor }}
            title={filePath}
            {...props}
          >
            {isDirectoryLink ? (
              <FolderIcon className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <img
                src={`${import.meta.env.BASE_URL}iconfont/artifacts/${fileAppearance.icon}.svg`}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="my-0 h-3.5 w-3.5 shrink-0 object-contain"
              />
            )}
            <span className="markdown-file-link min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{linkLabel}</span>
          </a>
          {shouldShowRevealInFolderAction && (
            <button
              type="button"
              onClick={handleRevealInFolder}
              className="inline-flex items-center justify-center rounded-md p-0.5 text-secondary hover:text-primary hover:bg-surface-hover opacity-0 pointer-events-none transition-all group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto"
              title={i18nService.t('showInFolder')}
              aria-label={i18nService.t('showInFolder')}
            >
              <FolderIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </span>
      );
    }

    if (isExternalLink) {
      const localServiceIcon = getLocalServiceLinkIcon(hrefValue);
      const handleExternalClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
        const openExternal = (window as any)?.electron?.shell?.openExternal;
        if (typeof openExternal !== 'function') {
          return;
        }

        e.preventDefault();
        const opened = await openExternalViaDefaultBrowser(hrefValue);
        if (!opened) {
          openExternalViaAnchorFallback(hrefValue);
        }
      };

      return (
        <a
          href={hrefValue}
          target="_blank"
          rel="noopener noreferrer"
          onClick={handleExternalClick}
          className={LINK_CLASS_NAME}
          {...props}
        >
          {localServiceIcon && (
            <img
              src={`${import.meta.env.BASE_URL}iconfont/artifacts/${localServiceIcon.inlineIcon}.svg`}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="my-0 mr-1 inline-block h-3.5 w-3.5 align-middle object-contain"
            />
          )}
          {children}
        </a>
      );
    }

    return (
      <a
        href={hrefValue}
        target="_blank"
        rel="noopener noreferrer"
        className={LINK_CLASS_NAME}
        {...props}
      >
        {children}
      </a>
    );
  },
});

interface MarkdownContentProps {
  content: string;
  className?: string;
  style?: React.CSSProperties;
  spacing?: MarkdownSpacing;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  showRevealInFolderAction?: boolean;
  enableLargePreview?: boolean;
  forceExpanded?: boolean;
  onImageClick?: (image: { src: string; alt?: string | null }) => void;
}

// ── 分块虚拟化渲染 ────────────────────────────────────────────────
// 超大 markdown（>96KB）的正文按安全边界切块（见 markdownChunking.ts），
// 视口外的块只渲染高度占位，进入视口（含 rootMargin 预渲染带）才真正过
// ReactMarkdown。这是 LazyRenderTurn 在长会话上验证过的同一套模式；
// 上游 file-preview-modal 的 .code-chunk 也是同思路（但那边放弃了 md 语义）。
// SSR / 无 IntersectionObserver 环境（renderToStaticMarkup 测试）直接全渲染。

// 块高度缓存：串到下一次打开同一份文档时省掉一次 layout。上限防长会话里
// 打开大量不同文档时无界增长（每份文档按块数存，不是按字符）。
const CHUNK_HEIGHT_CACHE_LIMIT = 2000;
const chunkHeightCache = new Map<string, number>();

const rememberChunkHeight = (chunkId: string, height: number): void => {
  if (chunkHeightCache.size >= CHUNK_HEIGHT_CACHE_LIMIT) {
    const oldest = chunkHeightCache.keys().next().value;
    if (oldest !== undefined) chunkHeightCache.delete(oldest);
  }
  chunkHeightCache.set(chunkId, height);
};

interface LazyMarkdownChunkProps {
  chunkId: string;
  chunk: string;
  estimatedLineCount: number;
  components: ReturnType<typeof createMarkdownComponents>;
  /** 首屏块（第一块）初始就渲染，避免挂载后闪一帧空白。 */
  initiallyVisible: boolean;
}

const LazyMarkdownChunk: React.FC<LazyMarkdownChunkProps> = ({
  chunkId,
  chunk,
  estimatedLineCount,
  components,
  initiallyVisible,
}) => {
  // SSR / jsdom（无 IntersectionObserver）初始即全渲染：renderToStaticMarkup
  // 不跑 effect，占位降级会让静态输出变成一堆空 div。
  const [visible, setVisible] = useState(
    () => initiallyVisible || typeof IntersectionObserver === 'undefined',
  );
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (visible) return undefined;
    const element = ref.current;
    if (!element) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
      }
    }, { rootMargin: '800px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || !ref.current) return undefined;
    const element = ref.current;
    rememberChunkHeight(chunkId, element.offsetHeight);
    return undefined;
  }, [chunkId, visible, chunk]);

  const estimatedHeight = chunkHeightCache.get(chunkId)
    ?? Math.max(estimatedLineCount * MARKDOWN_CHUNK_ESTIMATED_LINE_HEIGHT, 24);

  return (
    <div ref={ref} data-md-chunk={chunkId} style={visible ? undefined : { height: estimatedHeight }}>
      {visible
        ? <ReactMarkdown
            remarkPlugins={[REMARK_GFM_NO_SINGLE_TILDE, remarkMath]}
            rehypePlugins={[rehypeKatex, rehypeRaw, rehypePruneDangerous, rehypeCollapseLineBreaks]}
            urlTransform={safeUrlTransform}
            components={components}
          >
            {chunk}
          </ReactMarkdown>
        : null}
    </div>
  );
};

const MarkdownContent: React.FC<MarkdownContentProps> = ({
  content,
  className = '',
  style,
  spacing = 'normal',
  resolveLocalFilePath,
  showRevealInFolderAction = false,
  enableLargePreview = true,
  forceExpanded = false,
  onImageClick,
}) => {
  // 收起/展开只影响外层的纵向高度，正文一律**完整渲染**。
  // 旧实现是「收起 = 正文换成首 4KB + ... + 尾 8KB 的纯文本 <pre>」，表格会退化成
  // 一堆竖线、中间内容整段丢失，用户既看不到真内容也算不上收起（<pre> 不限高，
  // 会话还是被撑长）。现在收起态 = 完整 markdown + 高度上限 + 块内滚动。
  // 默认收起只发生在**挂载时就已超阈值**的历史消息上；流式正文是边生成边变长的，
  // 半路越过阈值不能自动收起——那正是用户抱怨的「底部还没展示完就收起来了」。
  const canUseLargePreview = enableLargePreview && shouldUseLargeMarkdownPreview(content);
  // 初值只取**挂载那一刻**的判定：一开始就超阈值（历史消息、产物落地）才默认收起。
  // 流式正文挂载时是短的，之后边生成边长过阈值也不会自动收起——那正是用户抱怨的
  // 「底部还没展示完就收起来了」；这种只多出一个「收起」入口，交给用户自己点。
  const [isCollapsed, setIsCollapsed] = useState(canUseLargePreview);
  // 同名文件兜底（见 services/artifactPathRescue.ts）。直接从 context 取，不走 prop：
  // 会渲染本地文件链接的入口有七八个，逐层加参数必漏。
  const rescueLocalFilePath = useLocalFileRescue();
  const collapseAvailable = canUseLargePreview && !forceExpanded;
  const collapsed = collapseAvailable && isCollapsed;
  const components = useMemo(
    () => createMarkdownComponents(
      resolveLocalFilePath,
      showRevealInFolderAction,
      onImageClick,
      spacing,
      rescueLocalFilePath,
    ),
    [resolveLocalFilePath, showRevealInFolderAction, onImageClick, spacing, rescueLocalFilePath]
  );
  // 正文行高按设计稿定为 32px（15px 字号）；紧凑态维持原有的收紧比例。
  const leadingClassName = spacing === 'compact' ? 'leading-[1.55]' : 'leading-[32px]';
  // 32MB 硬闸（病态输入兜底）：超限保留头尾两段，中段替换为省略标记。
  const overRenderLimit = content.length > MARKDOWN_FULL_RENDER_LIMIT;
  const renderableContent = useMemo(() => {
    if (!overRenderLimit) return content;
    const head = content.slice(0, MARKDOWN_TRUNCATED_HEAD);
    const tail = content.slice(-MARKDOWN_TRUNCATED_TAIL);
    return `${head}\n\n> ⋯ ${i18nService.t('markdownOversizedTruncated')} ⋯\n\n${tail}`;
  }, [content, overRenderLimit]);
  const normalizedContent = useMemo(
    () => preprocessMarkdown(normalizeDisplayMath(encodeFileUrlsInMarkdown(renderableContent))),
    [renderableContent]
  );
  // 96KB 以上启用分块虚拟化：切块在安全边界上，视口外占位、滚到才渲染。
  // 流式场景（content 持续变化）下切块随 useMemo 重算，已渲染块靠 IntersectionObserver
  // 保持，成本可控；SSR（无 IntersectionObserver）自动退化为全渲染。
  // 实测 3.1MB / 11 万行：preprocess + 切块 111ms（一次），切成 644 块，
  // 首屏只 parse 第一块 2.8KB——这就是从「永久卡死」到「秒开」的全部原因。
  const virtualizedChunks = useMemo(() => {
    if (renderableContent.length <= MARKDOWN_VIRTUALIZE_THRESHOLD) return null;
    return splitMarkdownIntoChunks(normalizedContent);
  }, [normalizedContent, renderableContent.length]);
  // 只有一块时虚拟化没有收益（照旧走全量渲染分支）。
  const useVirtualized = virtualizedChunks !== null && virtualizedChunks.length > 1;

  return (
    <div className={`markdown-content min-w-0 max-w-full text-[15px] ${leadingClassName} ${className}`} style={style}>
      {overRenderLimit && (
        <div className="mb-2 flex flex-wrap items-center justify-end gap-2 text-xs text-muted">
          <span>
            {i18nService.t('markdownOversizedNotice')} ({formatContentSize(content.length)})
          </span>
        </div>
      )}
      {collapseAvailable && (
        <div className="mb-2 flex flex-wrap items-center justify-end gap-2 text-xs text-muted">
          {collapsed && (
            <span>
              {i18nService.t('markdownLargePreviewNotice')} ({formatContentSize(content.length)})
            </span>
          )}
          <button
            type="button"
            className="text-xs text-primary hover:text-primary-hover"
            onClick={() => setIsCollapsed(prev => !prev)}
          >
            {i18nService.t(collapsed ? 'expand' : 'collapse')}
          </button>
        </div>
      )}
      {/* 收起态才加高度上限：展开时 y 轴完全放开，交给外层会话容器滚动。
          收起态限高但不截断——块内自带纵向滚动条，能一直滑到最底看完。

          ⚠️ 这个 div 会把上下滚动区域包住，滚动到底部时外层（会话）会先到底，
          以前的「底部内容被遮挡」就是这么来的，别把限高加回外层 wrapper。 */}
      <div
        className={collapsed
          ? `${LARGE_MARKDOWN_COLLAPSED_MAX_HEIGHT_CLASS} overflow-y-auto cowork-scrollbar`
          : undefined}
      >
        {useVirtualized && virtualizedChunks
          ? virtualizedChunks.map((chunk, index) => (
              <LazyMarkdownChunk
                key={`${index}:${chunk.length}:${chunk.slice(0, 24)}`}
                chunkId={`${index}:${chunk.length}:${chunk.slice(0, 24)}`}
                chunk={chunk}
                estimatedLineCount={chunk.split('\n').length}
                components={components}
                initiallyVisible={index === 0}
              />
            ))
          : (
            <ReactMarkdown
              remarkPlugins={[REMARK_GFM_NO_SINGLE_TILDE, remarkMath]}
              rehypePlugins={[rehypeKatex, rehypeRaw, rehypePruneDangerous, rehypeCollapseLineBreaks]}
              urlTransform={safeUrlTransform}
              components={components}
            >
              {normalizedContent}
            </ReactMarkdown>
          )}
      </div>
    </div>
  );
};

export default MarkdownContent;
