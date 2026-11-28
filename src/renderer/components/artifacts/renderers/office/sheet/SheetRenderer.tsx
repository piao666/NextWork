import React, { useEffect, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';
import { openLocalPathWithToast } from '@/utils/localFileActions';

import { dataUrlToArrayBuffer, formatArtifactBytes, OFFICE_DOC_AUTO_RENDER_MAX_BYTES } from '../../documentFileContent';
import { localizeArtifactErrorText } from '../../errorText';
import { getSheetFileName } from './excelPreprocess';
import { SheetFallbackRenderer } from './SheetFallbackRenderer';

const t = (key: string) => i18nService.t(key);

interface SheetRendererProps {
  artifact: Artifact;
}

export const SheetRenderer: React.FC<SheetRendererProps> = ({ artifact }) => {
  const { data, loading, error } = useSheetFileContent(artifact);
  const fileName = getSheetFileName(artifact.fileName, artifact.filePath);
  // 2026-11-27 冻结点实测：12/16MB 样本预览物化 158–210 万格，主线程冻结
  // 11s+。超过预览字节闸（8MB，与 Word 同值）不自动解析，出确认闸；用户
  // 点头后走分块物化（SheetFallbackRenderer/runChunked），期间界面保持响应。
  const [renderConfirmed, setRenderConfirmed] = useState(false);
  useEffect(() => { setRenderConfirmed(false); }, [artifact.filePath, artifact.content]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        {t('artifactDocumentLoading')}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-sm text-red-500">
        {t('artifactDocumentError')}: {error || t('artifactNoPreview')}
      </div>
    );
  }

  if (data.byteLength > OFFICE_DOC_AUTO_RENDER_MAX_BYTES && !renderConfirmed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="text-sm font-medium">
          {t('artifactDocumentTooLargeTitle').replace('{size}', formatArtifactBytes(data.byteLength))}
        </div>
        <div className="max-w-md text-xs text-muted">{t('artifactSheetTooLargeBody')}</div>
        <div className="mt-1 flex items-center gap-2">
          {artifact.filePath && (
            <button
              onClick={() => { void openLocalPathWithToast(artifact.filePath!); }}
              className="rounded border border-[#d8d8d8] px-3 py-1.5 text-xs transition-colors hover:bg-[#f0f2f5]"
            >
              {t('artifactOpenWithApp')}
            </button>
          )}
          <button
            onClick={() => setRenderConfirmed(true)}
            className="rounded bg-primary px-3 py-1.5 text-xs text-white transition-colors hover:bg-primary/90"
          >
            {t('artifactDocumentTooLargeLoad')}
          </button>
        </div>
      </div>
    );
  }

  return <SheetFallbackRenderer data={data} fileName={fileName} error={error} />;
};

function useSheetFileContent(artifact: Artifact): { data: ArrayBuffer | null; loading: boolean; error: string | null } {
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError(null);
      setData(null);

      if (artifact.content) {
        try {
          const buf = await dataUrlToArrayBuffer(artifact.content);
          if (!cancelled) setData(buf);
        } catch (e) {
          if (!cancelled) setError(localizeArtifactErrorText(e instanceof Error ? e.message : String(e)));
        } finally {
          if (!cancelled) setLoading(false);
        }
        return;
      }

      if (artifact.filePath && window.electron?.dialog?.readFileAsDataUrl) {
        try {
          const result = await window.electron.dialog.readFileAsDataUrl(normalizeFilePath(artifact.filePath));
          if (cancelled) return;
          if (result?.success && result.dataUrl) {
            setData(await dataUrlToArrayBuffer(result.dataUrl));
          } else {
            setError(localizeArtifactErrorText(result?.error) || t('openFileFailed'));
          }
        } catch (e) {
          if (!cancelled) setError(localizeArtifactErrorText(e instanceof Error ? e.message : String(e)));
        } finally {
          if (!cancelled) setLoading(false);
        }
        return;
      }

      setError(t('artifactNoPreview'));
      setLoading(false);
    };

    load();
    return () => { cancelled = true; };
  }, [artifact.content, artifact.filePath]);

  return { data, loading, error };
}

function normalizeFilePath(filePath: string): string {
  let normalized = filePath;
  if (normalized.startsWith('file:///')) normalized = normalized.slice(7);
  else if (normalized.startsWith('file://')) normalized = normalized.slice(7);
  else if (normalized.startsWith('file:/')) normalized = normalized.slice(5);
  if (/^\/[A-Za-z]:/.test(normalized)) normalized = normalized.slice(1);
  return normalized;
}
