export interface ImageSize {
  width: number;
  height: number;
}

const ImageSizeCacheLimit = 500;
const imageSizeCache = new Map<string, ImageSize>();

export function getCachedImageSize(src: string): ImageSize | null {
  return imageSizeCache.get(src) ?? null;
}

export function rememberImageSize(src: string, width: number, height: number): void {
  if (!src || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  imageSizeCache.delete(src);
  imageSizeCache.set(src, { width, height });
  while (imageSizeCache.size > ImageSizeCacheLimit) {
    const oldest = imageSizeCache.keys().next().value;
    if (oldest === undefined) break;
    imageSizeCache.delete(oldest);
  }
}

export async function measureImageSizes(srcs: string[], timeoutMs = 5000): Promise<void> {
  if (typeof Image === 'undefined') return;
  const pending = [...new Set(srcs)].filter(src => src && !imageSizeCache.has(src));
  if (!pending.length) return;
  const measurements = pending.map(async src => {
    const image = new Image();
    image.src = src;
    try {
      await image.decode();
      rememberImageSize(src, image.naturalWidth, image.naturalHeight);
    } catch {
      // The regular image error UI handles unsupported sources.
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(measurements),
    new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}
