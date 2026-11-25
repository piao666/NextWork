import { DistillationErrorCode, DistillationLimits, type ParsedDocument } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import type { DistillationPrompts } from './prompts';

export type ImageText = (
  filePath: string,
  prompts: DistillationPrompts,
  signal: AbortSignal,
  expectedModel?: string,
  selectedModel?: string,
  imageData?: Uint8Array,
  locator?: string,
) => Promise<string>;

export async function recognizeDocumentImages(options: {
  filePath: string;
  parsed: ParsedDocument;
  prompts: DistillationPrompts;
  signal: AbortSignal;
  expectedModel?: string;
  selectedModel?: string;
  maxPages: number;
  imageText: ImageText;
}): Promise<{ parsed: ParsedDocument; recognizedPages: number }> {
  if (options.parsed.recognizedPages) {
    if (options.parsed.recognizedPages > options.maxPages) throw new DistillationError(DistillationErrorCode.VisionPagesExceeded);
    return { parsed: options.parsed, recognizedPages: options.parsed.recognizedPages };
  }
  if (options.parsed.image) {
    if (options.maxPages < 1) throw new DistillationError(DistillationErrorCode.VisionPagesExceeded);
    const text = await options.imageText(options.filePath, options.prompts, options.signal,
      options.expectedModel, options.selectedModel, undefined, 'image');
    if (!text.trim()) throw new DistillationError(DistillationErrorCode.Empty);
    return { parsed: { blocks: [{ id: 'image-1', locator: 'image (vision OCR)', text: text.trim() }] }, recognizedPages: 1 };
  }

  const pages = options.parsed.pageImages ?? [];
  if (pages.length > options.maxPages) throw new DistillationError(DistillationErrorCode.VisionPagesExceeded);
  if (!pages.length) return { parsed: options.parsed, recognizedPages: 0 };

  const recognized: ParsedDocument['blocks'] = [];
  for (const [index, page] of pages.entries()) {
    if (page.data.byteLength > DistillationLimits.PdfVisionPageBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
    const text = await options.imageText(options.filePath, options.prompts, options.signal,
      options.expectedModel, options.selectedModel, page.data, page.locator);
    if (!text.trim()) throw new DistillationError(DistillationErrorCode.Empty);
    recognized.push({ id: `vision-${index + 1}`, locator: `${page.locator} (vision OCR)`, text: text.trim() });
  }
  const blocks = [...options.parsed.blocks, ...recognized].sort((left, right) => {
    const pageNumber = (locator: string): number => Number(locator.match(/page\s+(\d+)/i)?.[1] ?? Number.MAX_SAFE_INTEGER);
    return pageNumber(left.locator) - pageNumber(right.locator);
  });
  return { parsed: { blocks }, recognizedPages: pages.length };
}
