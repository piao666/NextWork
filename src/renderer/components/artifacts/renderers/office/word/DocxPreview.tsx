import React, { useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';

import { OFFICE_DOC_AUTO_RENDER_MAX_BYTES, useFileContent } from '../../documentFileContent';
import { docDiagEvent, docDiagStart } from '../docDiag';
import { type OfficePreviewZoomControlsConfig, useRegisterOfficePreviewZoomControls } from '../common/OfficePreviewActionsContext';
import { useOfficePreviewZoom } from '../common/OfficeZoomControls';
import { getDocxExpectedPageCount, repaginateDocx, waitForDocxLayout } from './docxPagination';

const t = (key: string) => i18nService.t(key);

const DOCX_BASE_WIDTH = 794; // A4 width in px at 96dpi
// 大文档闸见 documentFileContent.OFFICE_DOC_AUTO_RENDER_MAX_BYTES。
const DOCX_AUTO_RENDER_MAX_BYTES = OFFICE_DOC_AUTO_RENDER_MAX_BYTES;

/** Read-only .docx preview (docx-preview, high-fidelity rendering with true pagination). */
export const DocxPreview: React.FC<{ artifact: Artifact }> = ({ artifact }) => {
  const { data, loading, error: loadError } = useFileContent(artifact);
  const containerRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [pageCount, setPageCount] = useState(0);
  // 懒加载控制器：卸载时必须断开 IntersectionObserver。
  const lazyControllerRef = useRef<{ dispose: () => void } | null>(null);
  useEffect(() => () => { lazyControllerRef.current?.dispose(); lazyControllerRef.current = null; }, []);
  const { zoomFactor, zoomIn, zoomOut, resetZoom, handleWheelZoom } = useOfficePreviewZoom();
  const zoomControls = useMemo<OfficePreviewZoomControlsConfig | null>(() => {
    if (!rendered || pageCount <= 0) return null;
    return {
      zoomFactor,
      onZoomOut: zoomOut,
      onZoomIn: zoomIn,
      onResetZoom: resetZoom,
    };
  }, [pageCount, rendered, resetZoom, zoomFactor, zoomIn, zoomOut]);

  useRegisterOfficePreviewZoomControls(zoomControls);

  useEffect(() => {
    if (loadError) { setError(loadError); return; }
    if (!data || !containerRef.current) return;

    let cancelled = false;

    const render = async () => {
      const diag = docDiagStart('docx-preview render', data.byteLength);
      const container = containerRef.current;
      if (!container) return;
      try {
        setError(null);
        setRendered(false);
        setPageCount(0);
        container.innerHTML = '';

        const renderOptions = {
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
        };

        // 大文档（>8MB）直接走懒加载（2026-11-23 拍板：预览模块不弹确认卡，
        // 用户要看就直接看）：只渲视口附近的块，滚到哪渲到哪，界面全程可交互；
        // 普通文档仍走一次性 renderAsync。渲染完 controller.renderAll() 补齐剩余
        // 块（repaginateDocx 需要完整 DOM 算总页数；块间有帧让步，不会冻结）。
        const renderConfirmedLarge = data.byteLength > DOCX_AUTO_RENDER_MAX_BYTES;
        let wordDocument: unknown;
        if (renderConfirmedLarge) {
          docDiagEvent('docx-preview lazy-render chosen', { bytes: data.byteLength });
          const { renderDocxLazy } = await import('./docxLazyRender');
          if (cancelled) return;
          const result = await renderDocxLazy(data, container, renderOptions);
          wordDocument = result.wordDocument;
          lazyControllerRef.current = result.controller;
          const completeStage = docDiagStart('docx-preview lazy-render-all');
          await result.controller.renderAll();
          completeStage.end();
          // 打开即第一页（2026-11-23 拍板）：占位/补块过程中容器可能被滚离顶部。
          const scrollParent = wrapperRef.current;
          if (scrollParent) scrollParent.scrollTop = 0;
        } else {
          const importStage = docDiagStart('docx-preview import-lib');
          const { renderAsync } = await import('docx-preview');
          importStage.end();
          if (cancelled) return;
          const renderStage = docDiagStart('docx-preview renderAsync', data.byteLength);
          wordDocument = await renderAsync(data, container, undefined, renderOptions);
          renderStage.end();
        }
        if (cancelled) return;

        const layoutStage = docDiagStart('docx-preview layout-wait');
        await waitForDocxLayout(container);
        layoutStage.end();
        if (cancelled) return;

        const pagStage = docDiagStart('docx-preview repaginate');
        const paginationResult = repaginateDocx(container, {
          expectedPageCount: getDocxExpectedPageCount(wordDocument),
        });
        pagStage.end({ expected: paginationResult.expectedPageCount, actual: paginationResult.pageCount });
        const renderedPageCount = supplementDocxPageNumbers(container) || paginationResult.pageCount;
        if (!cancelled) {
          setPageCount(renderedPageCount);
          setRendered(true);
        }
        diag.end({ pages: renderedPageCount });
      } catch (e) {
        diag.end({ error: e instanceof Error ? e.message : String(e) });
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    };

    render();
    return () => { cancelled = true; };
  }, [data, loadError]);

  // Adaptive zoom based on container width
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || !rendered) return;

    const updateZoom = () => {
      const containerWidth = wrapper.clientWidth - 48; // account for document gutter
      const fitScale = containerWidth < DOCX_BASE_WIDTH ? containerWidth / DOCX_BASE_WIDTH : 1;
      if (containerRef.current) {
        containerRef.current.style.zoom = String(fitScale * zoomFactor);
      }
    };

    const ro = new ResizeObserver(updateZoom);
    ro.observe(wrapper);
    updateZoom();

    return () => ro.disconnect();
  }, [rendered, zoomFactor]);

  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-red-500 text-sm p-4">
        {t('artifactDocumentError')}: {error}
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        {t('artifactDocumentLoading')}
      </div>
    );
  }

  return (
    <div className="relative h-full flex flex-col overflow-hidden bg-[#f5f5f5]">
      {rendered && pageCount > 0 && (
        <div className="shrink-0 border-b border-[#e0e0e0] px-3 py-1.5 text-xs text-[#999]">
          <span>{pageCount} {t('artifactPdfPageCount')}</span>
        </div>
      )}
      <div ref={wrapperRef} className="flex-1 overflow-auto" onWheel={handleWheelZoom}>
        <div ref={containerRef} className="docx-container" />
      </div>
      <style>{`
        .docx-container {
          box-sizing: border-box;
          display: flex;
          flex-direction: column;
          align-items: center;
          min-width: 100%;
          /* 2026-11-23：24px 太空。页内间距由 section.docx-preview 的 padding
             承担（页是白底卡片，padding 在页上才是「纸张页边距」的正确位置）。 */
          padding: 8px 16px;
        }
        .docx-container .docx-preview-wrapper {
          background: transparent !important;
          display: flex !important;
          flex-direction: column !important;
          align-items: center !important;
          width: max-content !important;
          min-width: 100% !important;
          font-family: initial !important;
          font-size: initial !important;
          line-height: normal !important;
          letter-spacing: normal !important;
        }
        .docx-container section.docx-preview {
          background: white !important;
          color: #000;
          box-shadow: 0 2px 8px rgba(0,0,0,0.12);
          margin: 0 auto 16px !important;
          border-radius: 2px;
          box-sizing: border-box;
          font-family: initial !important;
          font-size: initial !important;
          line-height: normal !important;
          letter-spacing: normal !important;
          /* 2026-11-23：页内边距与行高 —— 之前正文贴边、无行距，没法阅读。
             padding 放在页（纸张）上而非外层容器：语义即 Word 页边距。 */
          /* 2026-11-24 拍板：四周统一 10px。 */
          padding: 10px !important;
        }
        .docx-container section.docx-preview p {
          line-height: 1.6 !important;
        }
        .docx-container .docx-preview table {
          width: auto;
          margin: 0;
        }
        .docx-container .docx-preview th,
        .docx-container .docx-preview td {
          padding: 0;
          border-color: currentColor;
        }
        .docx-container .docx-preview th {
          background-color: transparent;
          opacity: 1;
        }
      `}</style>
    </div>
  );
};

function supplementDocxPageNumbers(container: HTMLElement): number {
  const pages = Array.from(container.querySelectorAll<HTMLElement>('section.docx-preview'));
  const totalPages = pages.length;

  pages.forEach((page, index) => {
    const pageNumber = index + 1;
    const scopes = Array.from(page.querySelectorAll<HTMLElement>('header, footer'));

    scopes.forEach(scope => {
      const textBlocks = Array.from(scope.querySelectorAll<HTMLElement>('p'));
      const targets = textBlocks.length > 0 ? textBlocks : [scope];

      targets.forEach(target => {
        const originalText = target.textContent || '';
        const supplementedText = supplementDocxPageNumberText(originalText, pageNumber, totalPages);
        if (supplementedText !== originalText) {
          target.textContent = supplementedText;
        }
      });
    });
  });

  return totalPages;
}

function supplementDocxPageNumberText(text: string, pageNumber: number, totalPages: number): string {
  let result = text;
  result = result.replace(/第\s*页/g, `第 ${pageNumber} 页`);
  result = result.replace(/共\s*页/g, `共 ${totalPages} 页`);

  if (/^\s*Page\s*of\s*$/i.test(result)) {
    return result.replace(/Page\s*of/i, `Page ${pageNumber} of ${totalPages}`);
  }

  if (/^\s*Page\s*$/i.test(result)) {
    return result.replace(/Page/i, `Page ${pageNumber}`);
  }

  return result;
}
