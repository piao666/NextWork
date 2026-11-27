import { useEffect, useState } from 'react';

import { OFFICE_DOC_RENDER_SAFE_MAX_BYTES } from '@shared/office/core/officeFile';
import type { Artifact } from '@/types/artifact';

export function getExtension(name: string): string {
  const lastDot = name.lastIndexOf('.');
  return lastDot === -1 ? '' : name.slice(lastDot).toLowerCase();
}

/**
 * 超过该字节数的 Office 文档不自动渲染，先出确认闸（2026-11-23）。
 * 常量收口在 shared（OFFICE_DOC_RENDER_SAFE_MAX_BYTES），编辑器链同闸。
 */
export const OFFICE_DOC_AUTO_RENDER_MAX_BYTES = OFFICE_DOC_RENDER_SAFE_MAX_BYTES;

export function formatArtifactBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

/**
 * 把 data URL 转成 ArrayBuffer。
 *
 * 2026-11-23：原实现是 `atob` + 逐字节 `charCodeAt` 循环，10MB 文档就是 1000 万次
 * JS 调用，主线程直接冻结（诊断包 2eb16678：10MB docx 预览卡死）。改为
 * `fetch(dataUrl).arrayBuffer()`，解码交给浏览器内部完成，不再占 JS 主线程；
 * 环境不支持 data: URL 的 fetch 时退回同步实现，功能不丢。
 */
export async function dataUrlToArrayBuffer(dataUrl: string): Promise<ArrayBuffer> {
  try {
    const response = await fetch(dataUrl);
    if (response.ok || response.status === 0) {
      return await response.arrayBuffer();
    }
  } catch {
    // Fall through to the synchronous decoder below.
  }
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function normalizeLocalFilePath(filePath: string): string {
  let normalized = filePath;
  if (normalized.startsWith('file:///')) {
    normalized = normalized.slice(7);
  } else if (normalized.startsWith('file://')) {
    normalized = normalized.slice(7);
  } else if (normalized.startsWith('file:/')) {
    normalized = normalized.slice(5);
  }

  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }

  return normalized;
}

/** The bytes of a document artifact, from its inline content or its local file. */
export function useFileContent(artifact: Artifact): { data: ArrayBuffer | null; loading: boolean; error: string | null } {
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      // 2026-11-23 埋点：定位大文档在文件读取/解码阶段的耗时（诊断包 2eb16678）。
      const loadT0 = performance.now();
      if (artifact.content) {
        try {
          console.error(`[OfficeDocDiag] useFileContent inline decode start bytes≈${artifact.content.length}`);
          const buf = await dataUrlToArrayBuffer(artifact.content);
          console.error(`[OfficeDocDiag] useFileContent inline decode end elapsedMs=${Math.round(performance.now() - loadT0)} bytes=${buf.byteLength}`);
          if (!cancelled) { setData(buf); setLoading(false); }
        } catch (e) {
          if (!cancelled) { setError(e instanceof Error ? e.message : String(e)); setLoading(false); }
        }
        return;
      }

      if (artifact.filePath && window.electron?.dialog?.readFileAsDataUrl) {
        const filePath = normalizeLocalFilePath(artifact.filePath);
        try {
          console.error(`[OfficeDocDiag] useFileContent readFileAsDataUrl start path=${filePath}`);
          const result = await window.electron.dialog.readFileAsDataUrl(filePath);
          console.error(`[OfficeDocDiag] useFileContent readFileAsDataUrl end elapsedMs=${Math.round(performance.now() - loadT0)}`);
          if (cancelled) return;
          if (result?.success && result.dataUrl) {
            console.error(`[OfficeDocDiag] useFileContent data-url decode start chars=${result.dataUrl.length}`);
            const buf = await dataUrlToArrayBuffer(result.dataUrl);
            console.error(`[OfficeDocDiag] useFileContent data-url decode end elapsedMs=${Math.round(performance.now() - loadT0)} bytes=${buf.byteLength}`);
            setData(buf);
          } else {
            setError(result?.error || 'Failed to read file');
          }
        } catch (e) {
          if (!cancelled) setError(e instanceof Error ? e.message : String(e));
        }
        setLoading(false);
        return;
      }

      setError('No content available');
      setLoading(false);
    };

    load();
    return () => { cancelled = true; };
  }, [artifact.content, artifact.filePath]);

  return { data, loading, error };
}
