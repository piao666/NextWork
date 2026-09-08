import { useEffect, useState } from 'react';

/**
 * 全局图片转 WebP 工具（含结果缓存，避免重复转换）。
 *
 * 用途：任何需要把图片（png/jpg/svg/gif 等）转成小体积 webp 的场景，
 * 例如头像、附件预览、卡片缩略图等。转换产物按原图地址缓存，
 * 重复调用直接命中缓存。
 *
 * 注意：转换仍需先下载原图才能绘制到 canvas，首次访问无法省略网络开销；
 * 但转换产物会缓存，后续访问直接命中。
 *
 * 错误处理：图片加载/转换失败时返回原地址，不抛异常，不中断调用方逻辑。
 */

const DEFAULT_MAX_SIZE = 256;
const DEFAULT_QUALITY = 0.85;

/** 原图地址 -> 转换后的 webp dataURL */
const webpCache = new Map<string, string>();
/** 进行中的转换，避免同一地址并发重复转换 */
const inflight = new Map<string, Promise<string>>();

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    image.src = src;
  });

/**
 * 将任意图片源（本地路径 / dataURL / http(s)）转为缩小的 webp dataURL。
 * 结果按 src 缓存，重复调用直接命中。
 * 转换失败时返回原 src，不抛异常。
 */
export async function toWebpDataUrl(
  src: string,
  maxSize = DEFAULT_MAX_SIZE,
  quality = DEFAULT_QUALITY,
): Promise<string> {
  if (!src) return src;

  const cached = webpCache.get(src);
  if (cached) return cached;

  const running = inflight.get(src);
  if (running) return running;

  const task = (async () => {
    const img = await loadImage(src);
    const srcWidth = img.naturalWidth || img.width || 1;
    const srcHeight = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, maxSize / Math.max(srcWidth, srcHeight, 1));
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return src;

    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/webp', quality);
    webpCache.set(src, dataUrl);
    return dataUrl;
  })();

  inflight.set(src, task);
  try {
    return await task;
  } catch {
    // 图片加载/转换失败，返回原地址，不中断调用方
    return src;
  } finally {
    inflight.delete(src);
  }
}

/**
 * React Hook：将图片源转成 webp 后返回，转换完成前回退到原地址，保证不白屏。
 * 转换失败时保持原地址展示。
 */
export function useWebpImage(src: string, maxSize = DEFAULT_MAX_SIZE): string {
  const [dataUrl, setDataUrl] = useState<string>(() => webpCache.get(src) || src);

  useEffect(() => {
    const cached = webpCache.get(src);
    if (cached) {
      setDataUrl(cached);
      return;
    }
    let alive = true;
    setDataUrl(src);
    toWebpDataUrl(src, maxSize)
      .then((next) => {
        if (alive && next !== src) setDataUrl(next);
      })
      .catch(() => {
        // 转换失败时保持原地址展示
      });
    return () => {
      alive = false;
    };
  }, [src, maxSize]);

  return dataUrl;
}
