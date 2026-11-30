import fs from 'node:fs/promises';
import path from 'node:path';

import type { CanvasDocumentFetchResult } from '../../shared/canvas/constants';

const CANVAS_DOCUMENT_PATH_PREFIX = '/__openclaw__/canvas/documents/';
const FETCH_TIMEOUT_MS = 5_000;
const MAX_HTML_CHARS = 2_000_000;

/**
 * Only relative Canvas document paths are accepted. The host is always built
 * from the local gateway port, so a renderer-supplied value cannot be used to
 * reach an arbitrary origin (SSRF) or escape the documents directory.
 */
export const isAllowedCanvasDocumentPath = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const path = value.trim();
  if (!path.startsWith(CANVAS_DOCUMENT_PATH_PREFIX)) return false;
  if (path.includes('://') || path.includes('..') || path.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  return path.length <= 2_048;
};

/**
 * 2026-11-13：引擎未就绪时 gateway 不监听，历史对话里的可视化卡片全部
 * `fetch failed`。而 gateway 对该路径只是把 `stateDir/canvas/documents/` 下的
 * 文件原样返回（`openclaw/src/canvas/serve.runtime.ts`），主进程直接读盘即可，
 * 不依赖引擎。
 *
 * 只读 `.html`，解析后的真实路径（含符号链接）必须仍在 documents 目录内。
 * 读不到返回 null，由调用方回退到 gateway。
 */
export const readCanvasDocumentHtmlFromDisk = async (
  stateDir: string,
  rawPath: string,
): Promise<string | null> => {
  const filePath = await resolveCanvasDocumentFileOnDisk(stateDir, rawPath);
  if (!filePath) return null;
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size > MAX_HTML_CHARS * 4) return null;
    const html = await fs.readFile(filePath, 'utf8');
    return html.length > MAX_HTML_CHARS ? null : html;
  } catch {
    return null;
  }
};

/**
 * 用另一份 canvas 文档的 HTML 覆盖目标文档（2026-11-25 诊断包 a956a423：几何重驱后的新版
 * 比旧版更差时，退回旧版）。两端路径的校验与 readCanvasDocumentHtmlFromDisk 同一套 ——
 * 只认 documents 目录内的 `.html`，目标必须已存在（只覆盖、不新建）。成功返回 true。
 */
export const copyCanvasDocumentHtmlOnDisk = async (
  stateDir: string,
  fromRawPath: string,
  toRawPath: string,
): Promise<boolean> => {
  const html = await readCanvasDocumentHtmlFromDisk(stateDir, fromRawPath);
  if (html == null) return false;
  const target = await resolveCanvasDocumentFileOnDisk(stateDir, toRawPath);
  if (!target) return false;
  try {
    await fs.writeFile(target, html, 'utf8');
    return true;
  } catch {
    return false;
  }
};

const resolveCanvasDocumentFileOnDisk = async (
  stateDir: string,
  rawPath: string,
): Promise<string | null> => {
  if (!stateDir || !isAllowedCanvasDocumentPath(rawPath)) return null;
  const relative = rawPath.trim().replace(/[?#].*$/, '').slice(CANVAS_DOCUMENT_PATH_PREFIX.length);
  const segments: string[] = [];
  for (const segment of relative.split('/')) {
    if (!segment) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (!decoded || decoded === '.' || decoded === '..' || /[\\/:\u0000]/.test(decoded)) return null;
    segments.push(decoded);
  }
  if (segments.length < 2) return null;
  if (!/\.html?$/i.test(segments[segments.length - 1])) return null;

  try {
    const documentsDir = await fs.realpath(path.join(stateDir, 'canvas', 'documents'));
    const filePath = await fs.realpath(path.join(documentsDir, ...segments));
    if (!filePath.startsWith(`${documentsDir}${path.sep}`)) return null;
    return filePath;
  } catch {
    return null;
  }
};

/**
 * Fetches a Canvas document with the gateway bearer token. Browsers cannot add
 * an Authorization header to iframe subresource requests, so the main process
 * retrieves the HTML and the renderer renders it through srcDoc instead.
 */
export const fetchCanvasDocumentHtml = async (
  port: number,
  token: string,
  rawPath: string,
): Promise<CanvasDocumentFetchResult> => {
  if (!isAllowedCanvasDocumentPath(rawPath)) {
    return { success: false, error: 'Invalid canvas document path' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${rawPath.trim()}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/html',
      },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) {
      return { success: false, error: `Canvas document HTTP ${response.status}` };
    }
    const html = await response.text();
    if (html.length > MAX_HTML_CHARS) {
      return { success: false, error: 'Canvas document exceeds size limit' };
    }
    return { success: true, html };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch canvas document',
    };
  } finally {
    clearTimeout(timer);
  }
};
