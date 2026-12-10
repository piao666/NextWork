import type { ImageRegion } from '../../../../shared/imageEditing/types';

interface LayoutRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const COMPOSER_WIDTH = 288;
const COMPOSER_GAP = 8;

export function imageRegionComposerLayout(
  region: Pick<ImageRegion, 'x' | 'y' | 'width' | 'height'>,
  stage: LayoutRect,
  viewport: LayoutRect,
  insets: { top: number; bottom: number },
  measuredHeight: number,
) {
  const marginX = Math.min(COMPOSER_GAP, viewport.width / 2);
  const marginY = Math.min(COMPOSER_GAP, viewport.height / 2);
  const leftEdge = viewport.left + marginX;
  const rightEdge = viewport.left + viewport.width - marginX;
  const topEdge = viewport.top + Math.min(insets.top + marginY, viewport.height - marginY);
  const bottomEdge = Math.max(topEdge, viewport.top + viewport.height - insets.bottom - marginY);
  const width = Math.max(0, Math.min(COMPOSER_WIDTH, rightEdge - leftEdge));
  const maxHeight = Math.max(0, bottomEdge - topEdge);
  const height = Math.min(measuredHeight, maxHeight);
  const selectionLeft = stage.left + region.x * stage.width;
  const selectionRight = selectionLeft + region.width * stage.width;
  const selectionTop = stage.top + region.y * stage.height;
  const selectionBottom = selectionTop + region.height * stage.height;
  const preferredLeft = region.x + region.width / 2 > 0.5 ? selectionRight - width : selectionLeft;
  const below = selectionBottom + COMPOSER_GAP;
  const above = selectionTop - COMPOSER_GAP - height;
  const preferredTop = below + height <= bottomEdge ? below : above;

  return {
    left: Math.max(leftEdge, Math.min(preferredLeft, rightEdge - width)) - stage.left,
    top: Math.max(topEdge, Math.min(preferredTop, bottomEdge - height)) - stage.top,
    width,
    maxHeight,
  };
}
