export const LocalFileThumbnailFit = {
  Contain: 'contain',
  Cover: 'cover',
} as const;
export type LocalFileThumbnailFit = typeof LocalFileThumbnailFit[keyof typeof LocalFileThumbnailFit];

const ThumbnailEdges = [256, 512, 1024, 1536, 2048] as const;

export function snapLocalFileThumbnailEdge(pixels: number): number | null {
  if (!Number.isFinite(pixels) || pixels <= 0) return null;
  return ThumbnailEdges.find(edge => edge >= pixels) ?? null;
}
