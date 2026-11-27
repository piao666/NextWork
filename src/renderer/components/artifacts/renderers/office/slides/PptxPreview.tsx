import React, { useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';

import { useFileContent } from '../../documentFileContent';
import { fixPptxData } from '../../../share/pptxFix';
import { type OfficePreviewZoomControlsConfig, useRegisterOfficePreviewZoomControls } from '../common/OfficePreviewActionsContext';
import { useOfficePreviewZoom } from '../common/OfficeZoomControls';

const t = (key: string) => i18nService.t(key);

const LegacyPptxSubRenderer: React.FC<{ artifact: Artifact }> = ({ artifact }) => {
  const { data, loading, error: loadError } = useFileContent(artifact);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mainPreviewerRef = useRef<{ slideCount?: number; destroy?: () => void } | null>(null);
  const thumbnailPreviewerRef = useRef<{ slideCount?: number; destroy?: () => void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [slideCount, setSlideCount] = useState(0);
  const [effectiveZoomFactor, setEffectiveZoomFactor] = useState(1);
  const { zoomFactor, zoomIn, zoomOut, resetZoom, handleWheelZoom, handleNativeWheelZoom } = useOfficePreviewZoom();
  const zoomControls = useMemo<OfficePreviewZoomControlsConfig | null>(() => {
    if (slideCount <= 0) return null;
    return {
      zoomFactor,
      displayZoomFactor: effectiveZoomFactor,
      onZoomOut: zoomOut,
      onZoomIn: zoomIn,
      onResetZoom: resetZoom,
    };
  }, [effectiveZoomFactor, resetZoom, slideCount, zoomFactor, zoomIn, zoomOut]);

  useRegisterOfficePreviewZoomControls(zoomControls);

  const PPTX_RENDER_WIDTH = 600;
  const PPTX_THUMBNAIL_WIDTH = 150;
  const PPTX_AUTO_FIT_USAGE = 0.86;
  const PPTX_MAX_AUTO_FIT_SCALE = 1.7;

  useEffect(() => {
    if (loadError) { setError(loadError); return; }
    if (!data) return;

    let cancelled = false;

    const render = async () => {
      try {
        const pptxPreview = await import('pptx-preview');
        const iframe = iframeRef.current;
        const iframeDoc = iframe?.contentDocument || iframe?.contentWindow?.document;
        if (cancelled || !iframeDoc) return;

        // Fix the PPTX data before passing to pptx-preview
        const fixedData = await fixPptxData(data);
        if (cancelled) return;

        mainPreviewerRef.current?.destroy?.();
        thumbnailPreviewerRef.current?.destroy?.();
        mainPreviewerRef.current = null;
        thumbnailPreviewerRef.current = null;
        setRendered(false);
        setEffectiveZoomFactor(1);

        iframeDoc.open();
        iframeDoc.write(`<!DOCTYPE html><html><head><style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          html, body { width: 100%; min-height: 100%; background: #f3f4f6; }
          body { padding: 16px; overflow-y: auto; }
          #pptx-layout { width: 100%; min-height: 100px; }
          #pptx-thumbnails { display: none; }
          #pptx-main {
            width: 100%;
            min-width: 0;
            overflow: auto;
            --pptx-main-scale: 1;
            --pptx-main-width: 600px;
            --pptx-main-padding-y: 0px;
          }
          .pptx-preview-wrapper { background: transparent !important; width: 100% !important; max-width: 100% !important; height: auto !important; overflow: visible !important; }
          #pptx-main .pptx-preview-wrapper {
            width: var(--pptx-main-width) !important;
            max-width: none !important;
            margin: 0 auto !important;
            zoom: var(--pptx-main-scale);
          }
          .pptx-preview-wrapper > div { margin-bottom: 16px; box-shadow: 0 2px 8px rgba(0,0,0,0.12); border-radius: 4px; overflow: hidden; }
          .pptx-preview-wrapper > div:last-child { margin-bottom: 0; }
          canvas { width: 100% !important; height: auto !important; display: block; }
          @media (min-width: 760px) {
            html, body { height: 100%; min-height: 100%; overflow: hidden; }
            body { padding: 16px; }
            #pptx-layout {
              display: grid;
              grid-template-columns: 168px minmax(0, 1fr);
              gap: 16px;
              height: 100%;
              min-height: 0;
            }
            #pptx-thumbnails {
              display: block;
              min-height: 0;
              overflow-y: auto;
              padding: 2px 4px 2px 0;
            }
            #pptx-main {
              min-height: 0;
              overflow: auto;
              display: block;
              padding: var(--pptx-main-padding-y) 12px;
            }
            #pptx-main .pptx-preview-wrapper {
              width: var(--pptx-main-width) !important;
              max-width: none !important;
              margin: 0 auto !important;
              zoom: var(--pptx-main-scale);
            }
            #pptx-main .pptx-preview-wrapper > div {
              display: none;
              width: 100% !important;
              margin: 0 !important;
              box-shadow: 0 4px 18px rgba(0,0,0,0.18);
            }
            #pptx-main .pptx-preview-wrapper > div.is-active-slide {
              display: block;
            }
            #pptx-thumbnails .pptx-preview-wrapper > div {
              position: relative;
              width: 100% !important;
              margin: 0 0 10px !important;
              border: 2px solid transparent;
              border-radius: 6px;
              box-shadow: 0 1px 4px rgba(0,0,0,0.12);
              cursor: pointer;
              opacity: 0.82;
              transition: border-color 120ms ease, opacity 120ms ease;
            }
            #pptx-thumbnails .pptx-preview-wrapper > div::before {
              content: attr(data-slide-number);
              position: absolute;
              left: 6px;
              top: 5px;
              z-index: 2;
              min-width: 18px;
              height: 18px;
              border-radius: 9px;
              background: rgba(17,24,39,0.72);
              color: #fff;
              font: 11px/18px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
              text-align: center;
            }
            #pptx-thumbnails .pptx-preview-wrapper > div.is-active-thumbnail {
              border-color: #3b82f6;
              opacity: 1;
            }
          }
        </style></head><body><div id="pptx-layout"><aside id="pptx-thumbnails"></aside><main id="pptx-main"></main></div></body></html>`);
        iframeDoc.close();

        const mainRoot = iframeDoc.getElementById('pptx-main');
        const thumbnailRoot = iframeDoc.getElementById('pptx-thumbnails');
        if (!mainRoot || !thumbnailRoot) {
          setError('render_failed');
          return;
        }

        const mainPreviewer = pptxPreview.init(mainRoot, { width: PPTX_RENDER_WIDTH, mode: 'list' });
        const thumbnailPreviewer = pptxPreview.init(thumbnailRoot, { width: PPTX_THUMBNAIL_WIDTH, mode: 'list' });
        mainPreviewerRef.current = mainPreviewer;
        thumbnailPreviewerRef.current = thumbnailPreviewer;
        await mainPreviewer.preview(fixedData);
        await thumbnailPreviewer.preview(fixedData.slice(0));

        if (cancelled) return;

        const mainSlides = Array.from(mainRoot.querySelectorAll('.pptx-preview-wrapper > div'));
        const thumbnailSlides = Array.from(thumbnailRoot.querySelectorAll('.pptx-preview-wrapper > div'));
        const count = mainPreviewer.slideCount || mainSlides.length || thumbnailSlides.length || 0;
        setSlideCount(count);

        if (count > 0 && !cancelled) {
          let selectedIndex = 0;
          const slideLabelTemplate = t('artifactSlideLabel');
          const setActiveSlide = (index: number) => {
            selectedIndex = Math.max(0, Math.min(index, count - 1));
            mainSlides.forEach((slide, slideIndex) => {
              slide.classList.toggle('is-active-slide', slideIndex === selectedIndex);
            });
            thumbnailSlides.forEach((slide, slideIndex) => {
              const isActive = slideIndex === selectedIndex;
              slide.classList.toggle('is-active-thumbnail', isActive);
              if (isActive) {
                slide.scrollIntoView({ block: 'nearest' });
              }
            });
          };

          mainSlides.forEach((slide, index) => {
            slide.classList.toggle('is-active-slide', index === selectedIndex);
          });
          thumbnailSlides.forEach((slide, index) => {
            const slideNumber = String(index + 1);
            slide.setAttribute('data-slide-number', slideNumber);
            slide.setAttribute('role', 'button');
            slide.setAttribute('tabindex', '0');
            slide.setAttribute('aria-label', slideLabelTemplate.replace('{n}', slideNumber));
            slide.addEventListener('click', () => setActiveSlide(index));
            slide.addEventListener('keydown', event => {
              const key = (event as KeyboardEvent).key;
              if (key === 'Enter' || key === ' ') {
                event.preventDefault();
                setActiveSlide(index);
              }
            });
            slide.classList.toggle('is-active-thumbnail', index === selectedIndex);
          });
          setRendered(true);
        } else {
          setError('render_failed');
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    };

    render();
    return () => {
      cancelled = true;
      mainPreviewerRef.current?.destroy?.();
      thumbnailPreviewerRef.current?.destroy?.();
      mainPreviewerRef.current = null;
      thumbnailPreviewerRef.current = null;
    };
  }, [data, loadError]);

  // Adaptive zoom for the rendered PPTX slides inside the iframe.
  useEffect(() => {
    const container = containerRef.current;
    const iframe = iframeRef.current;
    if (!container || !iframe || !rendered) return;

    const updateZoom = () => {
      const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
      const mainRoot = iframeDoc?.getElementById('pptx-main');
      if (!mainRoot) return;

      const mainStyle = iframe.contentWindow?.getComputedStyle(mainRoot);
      const horizontalPadding = (parseFloat(mainStyle?.paddingLeft || '0') || 0) + (parseFloat(mainStyle?.paddingRight || '0') || 0);
      const isDesktopLayout = Boolean(iframe.contentWindow?.matchMedia('(min-width: 760px)').matches);
      const minVerticalPadding = isDesktopLayout ? 12 : 0;
      const availableWidth = Math.max(160, mainRoot.clientWidth - horizontalPadding);
      const activeSlide = mainRoot.querySelector<HTMLElement>('.pptx-preview-wrapper > div.is-active-slide')
        || mainRoot.querySelector<HTMLElement>('.pptx-preview-wrapper > div');
      const previousSlideScale = parseFloat(mainStyle?.getPropertyValue('--pptx-main-scale') || '1') || 1;
      const baseSlideHeight = parseFloat(activeSlide?.style.height || '')
        || ((activeSlide?.getBoundingClientRect().height || 0) / previousSlideScale)
        || Math.round(PPTX_RENDER_WIDTH * 9 / 16);
      const availableHeight = Math.max(120, mainRoot.clientHeight - minVerticalPadding * 2);
      const widthFitScale = (availableWidth * PPTX_AUTO_FIT_USAGE) / PPTX_RENDER_WIDTH;
      const heightFitScale = (availableHeight * PPTX_AUTO_FIT_USAGE) / baseSlideHeight;
      const autoFitScale = isDesktopLayout
        ? Math.max(1, Math.min(PPTX_MAX_AUTO_FIT_SCALE, widthFitScale, heightFitScale))
        : Math.min(1, availableWidth / PPTX_RENDER_WIDTH);
      const slideScale = Number((autoFitScale * zoomFactor).toFixed(3));
      mainRoot.style.setProperty('--pptx-main-scale', String(slideScale));
      mainRoot.style.setProperty('--pptx-main-width', `${PPTX_RENDER_WIDTH}px`);
      setEffectiveZoomFactor(current => (Math.abs(current - slideScale) > 0.005 ? slideScale : current));

      const scaledSlideHeight = baseSlideHeight * slideScale;
      const centeredVerticalPadding = scaledSlideHeight > 0
        ? Math.max(minVerticalPadding, Math.floor((mainRoot.clientHeight - scaledSlideHeight) / 2))
        : minVerticalPadding;
      mainRoot.style.setProperty('--pptx-main-padding-y', `${centeredVerticalPadding}px`);
    };

    const ro = new ResizeObserver(updateZoom);
    ro.observe(container);
    updateZoom();

    return () => ro.disconnect();
  }, [rendered, zoomFactor]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !rendered) return;

    const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!iframeDoc) return;

    iframeDoc.addEventListener('wheel', handleNativeWheelZoom, { passive: false });
    return () => {
      iframeDoc.removeEventListener('wheel', handleNativeWheelZoom);
    };
  }, [handleNativeWheelZoom, rendered]);

  // Fallback: HTML slides or text extraction when pptx-preview fails
  if (error === 'render_failed') {
    return <PptxHtmlFallback artifact={artifact} data={data!} />;
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-red-500 text-sm p-4">
        {t('artifactDocumentError')}: {error}
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {slideCount > 0 && (
        <div className="shrink-0 border-b border-border px-4 py-1.5 text-xs text-muted">
          <span>{t('artifactSlideCount').replace('{count}', String(slideCount))}</span>
        </div>
      )}
      <div ref={containerRef} className="flex-1 relative min-h-0" onWheel={handleWheelZoom}>
        {(loading || !rendered) && (
          <div className="absolute inset-0 flex items-center justify-center text-muted text-sm z-10 bg-background">
            {t('artifactDocumentLoading')}
          </div>
        )}
        <iframe
          ref={iframeRef}
          className="w-full h-full border-0"
          sandbox="allow-scripts allow-same-origin"
          title={artifact.title || 'PPTX Preview'}
        />
      </div>
    </div>
  );
};

/** Read-only .pptx preview (pptx-preview), with an HTML and a text fallback. */
export const PptxPreview: React.FC<{ artifact: Artifact }> = ({ artifact }) => {
  return <LegacyPptxSubRenderer artifact={artifact} />;
};

// HTML slides fallback: load slideN.html files from the same directory
const PptxHtmlFallback: React.FC<{ artifact: Artifact; data: ArrayBuffer }> = ({ artifact, data }) => {
  const [slideHtmls, setSlideHtmls] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [useTextFallback, setUseTextFallback] = useState(false);

  useEffect(() => {
    if (!artifact.filePath) { setUseTextFallback(true); setLoading(false); return; }

    let cancelled = false;

    const loadSlideHtmls = async () => {
      let filePath = artifact.filePath!;
      if (filePath.startsWith('file:///')) filePath = filePath.slice(7);
      else if (filePath.startsWith('file://')) filePath = filePath.slice(7);
      else if (filePath.startsWith('file:/')) filePath = filePath.slice(5);
      // Strip leading / before Windows drive letter
      if (/^\/[A-Za-z]:/.test(filePath)) filePath = filePath.slice(1);

      const dir = filePath.substring(0, filePath.lastIndexOf('/'));
      const slidesDir = `${dir}/slides`;
      const htmls: string[] = [];

      for (let i = 1; i <= 20; i++) {
        const slidePath = `${slidesDir}/slide${i}.html`;
        try {
          const result = await window.electron?.dialog?.readFileAsDataUrl(slidePath);
          if (!result?.success || !result.dataUrl) break;
          const base64 = result.dataUrl.split(',')[1] || '';
          const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
          const html = new TextDecoder('utf-8').decode(bytes);
          htmls.push(html);
        } catch {
          break;
        }
      }

      if (cancelled) return;

      if (htmls.length > 0) {
        setSlideHtmls(htmls);
      } else {
        setUseTextFallback(true);
      }
      setLoading(false);
    };

    loadSlideHtmls();
    return () => { cancelled = true; };
  }, [artifact.filePath]);

  if (loading) {
    return <div className="flex items-center justify-center h-full text-muted text-sm">{t('artifactDocumentLoading')}</div>;
  }

  if (useTextFallback) {
    return <PptxTextFallback data={data} />;
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-3 py-1.5 text-xs text-muted border-b border-border shrink-0">
        {t('artifactSlideCount').replace('{count}', String(slideHtmls.length))}
      </div>
      <div className="flex-1 overflow-auto p-4 space-y-4 bg-[#f3f4f6]">
        {slideHtmls.map((html, i) => (
          <div key={i} className="shadow-lg rounded overflow-hidden">
            <iframe
              srcDoc={html}
              className="w-full border-0 rounded"
              style={{ aspectRatio: '16/9' }}
              sandbox="allow-scripts allow-same-origin"
              title={`Slide ${i + 1}`}
            />
          </div>
        ))}
      </div>
    </div>
  );
};

// Text extraction fallback for PPTX
interface SlideContent { index: number; texts: string[]; }

async function parsePptxSlides(data: ArrayBuffer): Promise<SlideContent[]> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(data);
  const slideFiles = Object.keys(zip.files)
    .filter(f => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => {
      const na = parseInt(a.match(/slide(\d+)/)?.[1] || '0');
      const nb = parseInt(b.match(/slide(\d+)/)?.[1] || '0');
      return na - nb;
    });

  const slides: SlideContent[] = [];
  const textRe = /<a:t>([^<]*)<\/a:t>/g;

  for (let i = 0; i < slideFiles.length; i++) {
    const xml = await zip.file(slideFiles[i])!.async('string');
    const texts: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = textRe.exec(xml)) !== null) {
      if (match[1].trim()) texts.push(match[1]);
    }
    textRe.lastIndex = 0;
    slides.push({ index: i + 1, texts });
  }
  return slides;
}

const PptxTextFallback: React.FC<{ data: ArrayBuffer }> = ({ data }) => {
  const [slides, setSlides] = useState<SlideContent[]>([]);
  const [parsed, setParsed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    parsePptxSlides(data).then(result => {
      if (!cancelled) { setSlides(result); setParsed(true); }
    }).catch(() => { if (!cancelled) setParsed(true); });
    return () => { cancelled = true; };
  }, [data]);

  if (!parsed) {
    return <div className="flex items-center justify-center h-full text-muted text-sm">{t('artifactDocumentLoading')}</div>;
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-3 py-1.5 text-xs text-muted border-b border-border shrink-0">
        {t('artifactSlideCount').replace('{count}', String(slides.length))}
      </div>
      <div className="flex-1 overflow-auto p-4 space-y-3">
        {slides.map(slide => (
          <div key={slide.index} className="border border-border rounded-lg p-4 bg-surface">
            <div className="text-xs text-muted mb-2 font-medium">
              {t('artifactSlideLabel').replace('{n}', String(slide.index))}
            </div>
            {slide.texts.length > 0 ? (
              <div className="space-y-1">
                {slide.texts.map((text, i) => (
                  <div key={i} className="text-sm text-foreground">{text}</div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-muted italic">{t('artifactSlideNoText')}</div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
