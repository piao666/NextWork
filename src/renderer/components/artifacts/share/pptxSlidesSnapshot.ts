/**
 * PPTX -> static HTML for the share snapshot, drawn by the same renderer as the
 * in-app slides editor (SlidesPackage -> buildSlideView -> renderSlide).
 *
 * The share page used to be produced by pptx-preview, a second, independent
 * PPTX renderer. Its chart reader ignores much of what generators write —
 * pptxgenjs' `c:multiLvlStrRef` categories (axes fell back to 0,1,2…),
 * `c:autoTitleDeleted` (a hard-coded "图表标题" appeared), data labels and axis
 * titles — and its text layout differs too (bullets, line breaks). Drawing the
 * snapshot with the editor's own renderer makes the shared page look like the
 * deck the user just saw in the app.
 *
 * The editor draws pictures from blob: URLs, which only resolve inside this
 * renderer process; here every picture is inlined as a data URL instead.
 */

import { i18nService } from '../../../services/i18n';
import { slideRefs } from '../../../services/office/slides/slidesDeck';
import { buildSlideView, type Fill, type ShapeView, type SlideView } from '../../../services/office/slides/slidesModel';
import { SlidesPackage } from '../../../services/office/slides/slidesPackage';
import { renderSlide, type SlideRenderLabels } from '../../../services/office/slides/slidesRender';
// @ts-ignore -- Vite inlines the stylesheet as a string.
import slideCss from '../../../services/office/slides/slidesSlide.css?raw';
import { browserXmlCodec } from '../../../services/office/slides/slidesXml';

/** Picture types a browser can show, as the editor maps them (EMF/WMF/TIFF are not among them). */
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp',
  svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon',
};

// Decoded picture bytes allowed into one snapshot. The HTML is base64'd once
// more for IPC (MAX_ARTIFACT_SHARE_CONTENT_CHARS, 30M chars) and zipped under
// the 22 MiB archive ceiling, so stay well below both — same budget as PDF.
const MAX_SNAPSHOT_IMAGE_TOTAL_BYTES = 12 * 1024 * 1024;

export interface PptxSlidesSnapshotOptions {
  /** Re-encode a picture before it is inlined (e.g. as WebP); returns the input when it can't do better. */
  repackImage?: (dataUrl: string, extension: string) => Promise<string>;
  /** Validate/clean a chart SVG; null drops the chart in favor of the "chart" placeholder. */
  sanitizeChartSvg?: (svg: string) => string | null;
  maxImageBytes?: number;
}

export interface PptxSlidesSnapshot {
  /** The slides, ready to drop into a page body. */
  body: string;
  /** Styles the body needs (the editor's slide stylesheet plus the page layout). */
  css: string;
  /** Scales each slide to the page width; the page also reads correctly without it. */
  script: string;
  warnings: string[];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(binary);
}

const extensionOf = (part: string): string => part.slice(part.lastIndexOf('.') + 1).toLowerCase();

function dataUrlBytes(dataUrl: string): number {
  return Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
}

function collectImageParts(view: SlideView, into: Set<string>): void {
  const addFill = (fill: Fill) => {
    if (fill.kind === 'image') into.add(fill.part);
  };
  const walk = (shapes: ShapeView[]) => {
    for (const shape of shapes) {
      addFill(shape.fill);
      if (shape.image) into.add(shape.image.part);
      shape.table?.rows.forEach(row => row.cells.forEach(cell => addFill(cell.fill)));
      if (shape.children) walk(shape.children);
    }
  };
  addFill(view.background);
  walk(view.shapes);
}

function renderLabels(): SlideRenderLabels {
  const t = (key: string) => i18nService.t(key);
  return {
    titlePrompt: t('slidesPromptTitle'), subtitlePrompt: t('slidesPromptSubtitle'), textPrompt: t('slidesPromptText'),
    chart: t('slidesChart'), diagram: t('slidesDiagram'), object: t('slidesObject'), picture: t('slidesPicture'),
  };
}

/** Swap every chart's SVG for its sanitized form, or for the placeholder the editor shows. */
function sanitizeCharts(slide: HTMLElement, sanitize: (svg: string) => string | null, label: string): number {
  let dropped = 0;
  for (const chart of Array.from(slide.querySelectorAll<HTMLElement>('.lobster-slide-chart'))) {
    const svg = chart.querySelector('svg');
    const clean = svg ? sanitize(svg.outerHTML) : null;
    if (clean) {
      chart.innerHTML = clean;
      continue;
    }
    chart.className = 'lobster-slide-graphic';
    chart.textContent = label;
    dropped += 1;
  }
  return dropped;
}

const PAGE_CSS = `
  .pptx-deck { display: flex; flex-direction: column; align-items: center; gap: 16px; }
  .pptx-slide-frame { position: relative; width: 100%; overflow: hidden; background: #fff; border-radius: 4px; box-shadow: 0 4px 18px rgba(0,0,0,0.18); }
  .pptx-slide-frame > .lobster-slide { transform-origin: 0 0; }
  /* The editor locks text for its own selection handling; a shared page should let readers copy. */
  .pptx-deck .lobster-slide { user-select: text; cursor: auto; }
`;

// Slides are drawn at their own size (96 dpi). Each frame is as wide as the
// page allows, up to that size; the slide inside is scaled to the frame.
const FIT_SCRIPT = `
  (function () {
    var frames = document.querySelectorAll('.pptx-slide-frame');
    function fit() {
      for (var i = 0; i < frames.length; i++) {
        var frame = frames[i];
        var slide = frame.firstElementChild;
        var width = Number(frame.getAttribute('data-width'));
        if (!slide || !width) continue;
        slide.style.transform = 'scale(' + Math.min(1, frame.clientWidth / width) + ')';
      }
    }
    fit();
    window.addEventListener('resize', fit);
  })();
`;

/**
 * Draw every shown slide of a .pptx as HTML. Throws when the package can't be
 * read as a presentation; the caller then falls back to another renderer.
 */
export async function renderPptxSlidesSnapshot(
  data: ArrayBuffer,
  options: PptxSlidesSnapshotOptions = {},
): Promise<PptxSlidesSnapshot> {
  const warnings: string[] = [];
  const pkg = SlidesPackage.open(new Uint8Array(data), browserXmlCodec);
  const refs = slideRefs(pkg);
  // Hidden slides are skipped in a slide show; a shared deck is for its audience.
  const shown = refs.filter(ref => !ref.hidden);
  if (shown.length < refs.length) {
    warnings.push(`${refs.length - shown.length} hidden slide(s) were left out of the shared page.`);
  }
  if (shown.length === 0) throw new Error('The presentation has no slides to show');

  // Build every view first: a slide that can't be drawn should fail the whole
  // snapshot (and fall back), not leave a hole in the deck.
  const views = shown.map(ref => buildSlideView(pkg, ref.part));

  const parts = new Set<string>();
  views.forEach(view => collectImageParts(view, parts));
  const images = new Map<string, string>();
  const budget = options.maxImageBytes ?? MAX_SNAPSHOT_IMAGE_TOTAL_BYTES;
  let usedBytes = 0;
  let unsupported = 0;
  let overBudget = 0;
  for (const part of parts) {
    const bytes = pkg.bytes(part);
    const extension = extensionOf(part);
    const mime = IMAGE_TYPES[extension];
    if (!bytes || !mime) {
      unsupported += 1;
      continue;
    }
    let dataUrl = `data:${mime};base64,${bytesToBase64(bytes)}`;
    if (options.repackImage) dataUrl = await options.repackImage(dataUrl, `.${extension}`);
    const size = dataUrlBytes(dataUrl);
    if (usedBytes + size > budget) {
      overBudget += 1;
      continue;
    }
    usedBytes += size;
    images.set(part, dataUrl);
  }
  if (unsupported > 0) {
    warnings.push(`${unsupported} picture(s) are in a format the page can't show (e.g. EMF) and appear as placeholders.`);
  }
  if (overBudget > 0) {
    warnings.push(`${overBudget} picture(s) were left out to stay under the share size limit.`);
  }

  const labels = renderLabels();
  let droppedCharts = 0;
  const frames = views.map((view, index) => {
    const slide = renderSlide(view, { image: part => images.get(part), editing: false, labels });
    if (options.sanitizeChartSvg) droppedCharts += sanitizeCharts(slide, options.sanitizeChartSvg, labels.chart);
    const width = Math.round(view.width);
    const height = Math.round(view.height);
    return `<section class="pptx-slide-frame" data-slide="${index + 1}" data-width="${width}" style="max-width:${width}px;aspect-ratio:${width} / ${height}">${slide.outerHTML}</section>`;
  });
  if (droppedCharts > 0) {
    warnings.push(`${droppedCharts} chart(s) were replaced by placeholders after sanitizing.`);
  }

  return {
    body: `<div class="pptx-deck">${frames.join('')}</div>`,
    css: `${slideCss}\n${PAGE_CSS}`,
    script: FIT_SCRIPT,
    warnings,
  };
}
