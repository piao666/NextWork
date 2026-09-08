import { nativeImage } from 'electron';

// A captured thumbnail frame is "blank" only when every pixel is the same
// color (a uniform background fill). Byte-size heuristics false-positive on
// legitimate small thumbnails — a one-line .txt file renders to a mostly-white
// page whose PNG compresses to a couple KB, tripping a `< 4KB` floor even
// though real content was rendered. Sampling pixels directly distinguishes a
// true blank from a sparse-but-valid frame.

const isUniformBitmap = (bitmap: Buffer): boolean => {
  if (bitmap.length < 4) return true;
  const first = bitmap.readUInt32LE(0);
  for (let offset = 4; offset < bitmap.length; offset += 4) {
    if (bitmap.readUInt32LE(offset) !== first) return false;
  }
  return true;
};

export const isBlankImage = (image: Electron.NativeImage): boolean => {
  try {
    if (image.isEmpty()) return true;
    return isUniformBitmap(image.toBitmap());
  } catch {
    return true;
  }
};

export const isBlankPngBuffer = (buffer: Buffer): boolean => {
  try {
    return isBlankImage(nativeImage.createFromBuffer(buffer));
  } catch {
    return true;
  }
};
