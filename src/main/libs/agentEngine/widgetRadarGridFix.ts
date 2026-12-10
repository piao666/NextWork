import { CanvasRadarPalette } from '../../../shared/canvas/constants';

const RadarGridMarkup = { ChartKind: 'radar', GridClass: 'grid' } as const;

type Point = { x: number; y: number };
type Line = { tag: string; start: number; a: Point; b: Point };

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1] ?? null;
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const format = (value: number): string => String(Math.round(value * 10) / 10);

/**
 * Recover a missing radar scaffold from explicit, equally spaced spokes. Do not
 * infer a scale from data points: their maximum need not be the axis maximum.
 * Existing grids and transformed coordinate systems are left to their owner.
 */
export function fixWidgetRadarGrid(svg: string): { svg: string; fixed: number } {
  const unchanged = { svg, fixed: 0 };
  const root = /^<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!root || attr(root, 'data-chart') !== RadarGridMarkup.ChartKind || /\btransform\s*[=:]/i.test(svg)) return unchanged;
  const polygons = svg.match(/<polygon\b[^>]*>/gi) ?? [];
  // An unfilled polygon (including inherited fill) may already be a grid or an
  // outline benchmark. Never stack a guessed scale on top of either one.
  if (!polygons.length || polygons.some(tag => {
    const fill = /(?:^|;)\s*fill\s*:\s*([^;]+)/i.exec(attr(tag, 'style') ?? '')?.[1] ?? attr(tag, 'fill');
    return !fill || /^(none|transparent)$/i.test(fill.trim());
  })) return unchanged;
  // Path/polyline grids are valid too; this fallback only owns line-only grids.
  if (/<(?:path|polyline)\b/i.test(svg)) return unchanged;

  const lines: Line[] = [];
  for (const match of svg.matchAll(/<line\b[^>]*\/\s*>/gi)) {
    const coords = ['x1', 'y1', 'x2', 'y2'].map(name => {
      const raw = attr(match[0], name);
      return raw != null && raw.trim() ? Number(raw) : NaN;
    });
    if (!coords.every(Number.isFinite)) continue;
    lines.push({ tag: match[0], start: match.index, a: { x: coords[0], y: coords[1] }, b: { x: coords[2], y: coords[3] } });
  }
  let best: { center: Point; vertices: Point[]; radius: number } | null = null;
  for (const center of lines.flatMap(line => [line.a, line.b])) {
    const vertices: Point[] = [];
    for (const line of lines) {
      const end = distance(center, line.a) < 1 ? line.b : distance(center, line.b) < 1 ? line.a : null;
      if (end && distance(center, end) > 5 && !vertices.some(p => distance(p, end) < 1)) vertices.push(end);
    }
    if (vertices.length < 3 || vertices.length > 12) continue;
    const radii = vertices.map(p => distance(center, p));
    const radius = Math.max(...radii);
    if (radius / Math.min(...radii) > 1.04 || (best && radius <= best.radius)) continue;
    vertices.sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x));
    const angles = vertices.map(p => Math.atan2(p.y - center.y, p.x - center.x));
    if (angles.some((angle, i) => Math.abs((angles[(i + 1) % angles.length] - angle + 2 * Math.PI) % (2 * Math.PI)
      - 2 * Math.PI / angles.length) > 0.05)) continue;
    if (!polygons.every(tag => (attr(tag, 'points') ?? '').trim().split(/[\s,]+/).length === vertices.length * 2)) continue;
    best = { center, vertices, radius };
  }
  if (!best) return unchanged;
  const { center, vertices } = best;
  const rings = Array.from({ length: CanvasRadarPalette.GridLevels }, (_, i) => {
    const ratio = (i + 1) / CanvasRadarPalette.GridLevels;
    const points = vertices.map(p => `${format(center.x + (p.x - center.x) * ratio)},${format(center.y + (p.y - center.y) * ratio)}`).join(' ');
    return `<polygon points="${points}" style="fill:none;stroke:var(--viz-border-default, #cbd5e1);stroke-width:1;stroke-dasharray:none;stroke-opacity:1;opacity:1"/>`;
  }).join('\n');

  let out = svg;
  let fixed = CanvasRadarPalette.GridLevels;
  // A known bad draft drew additional "grid" fans from shifted centers, rather
  // than closed rings. Remove only explicitly marked off-center grid lines;
  // retain the real spokes, series, labels, annotations and their coordinates.
  for (const line of [...lines].reverse()) {
    if (!(attr(line.tag, 'class') ?? '').split(/\s+/).includes(RadarGridMarkup.GridClass)) continue;
    if (distance(center, line.a) < 1 || distance(center, line.b) < 1) continue;
    out = out.slice(0, line.start) + out.slice(line.start + line.tag.length);
    fixed += 1;
  }
  out = out.slice(0, root.length) + '\n' + rings + out.slice(root.length);
  return { svg: out, fixed };
}
