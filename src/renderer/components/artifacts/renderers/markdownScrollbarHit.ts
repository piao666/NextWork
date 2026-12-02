/** The layout properties the hit test reads; a structural slice of HTMLElement. */
export interface ScrollableBox {
  readonly parentElement: ScrollableBox | null;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly clientLeft: number;
  readonly clientTop: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
}

export interface PointerPoint { readonly clientX: number; readonly clientY: number }

/**
 * Whether a pointer event landed on a native scrollbar of `target` or one of its
 * ancestors up to (and including) `boundary`.
 *
 * A press on a scrollbar targets the scrolling element itself, so the check walks
 * up from the target: clientWidth/clientHeight exclude the scrollbar, and the area
 * between them and the border box is the scrollbar track.
 */
export function isPointerOnScrollbar(target: ScrollableBox, boundary: ScrollableBox, point: PointerPoint): boolean {
  for (let node: ScrollableBox | null = target; node; node = node.parentElement) {
    if (hitsScrollbar(node, point)) return true;
    if (node === boundary) break;
  }
  return false;
}

function hitsScrollbar(element: ScrollableBox, point: PointerPoint): boolean {
  const scrollsX = element.scrollWidth > element.clientWidth;
  const scrollsY = element.scrollHeight > element.clientHeight;
  if (!scrollsX && !scrollsY) return false;
  const rect = element.getBoundingClientRect();
  if (point.clientX < rect.left || point.clientX > rect.right) return false;
  if (point.clientY < rect.top || point.clientY > rect.bottom) return false;
  const contentBottom = rect.top + element.clientTop + element.clientHeight;
  const contentRight = rect.left + element.clientLeft + element.clientWidth;
  return (scrollsX && point.clientY > contentBottom) || (scrollsY && point.clientX > contentRight);
}
