/**
 * 饼图 / 环形图几何校验（2026-11-24 新增）。
 *
 * 现场（会话 d17cc773，柱状图改饼图）：出图模型没按规范用 `<circle>` + `stroke-dasharray`
 * 分段，而是用 `<path>` 圆弧手算扇形，C 段（40%）的弧画坏，只剩左下一个小三角，左半边
 * 大片空白；原有几何校验只查标签压线 / 箭头，`geometry issues=0` 直接放行。
 *
 * 规范（常驻提示词「饼图 / 环形图」②）：周长 `C = 2πr`，第 i 段实画长 `Lᵢ − 2`
 * （`Lᵢ = C × 占比ᵢ`，扣 2px 当间隙），`stroke-dashoffset = −(L₁+…+Lᵢ₋₁)`。本模块按同一
 * 公式核对，打回时直接给出每段应写的数值，修一次就过。
 *
 * 只查三件事：
 *   1. 段用 `<path>` 圆弧画（手算扇形最容易画坏）→ 打回，要求改用 circle 分段
 *   2. circle 分段的长度 / 起点与 `data-pct` 不符，或各段合起来不是一整圈
 *   3. dasharray 一个周期（实画长 + 间隔）短于周长 → 同一段在一圈内重复出现、盖住别的段
 *      （2026-11-27 会话 e47ce8ff：r=120 的环形图每段写成 `段长 377`，间隔只有半圈；
 *      段长与起点都对，第 2 条全过，图上各段错位）
 */

import { dashPatternLength } from './widgetArcStrokeFix';

/** 每段两端合计扣掉的间隙（px），与提示词「实画长 Lᵢ − 2」同源。 */
export const PIE_SEGMENT_GAP_PX = 2;
/** 段长 / 起点允许的误差：周长的 2%（约 7°），吸收模型四舍五入。 */
const PIE_TOLERANCE_RATIO = 0.02;
/** 段长绝对误差下限（px），小环上 2% 只有一两像素，避免误报。 */
const PIE_MIN_TOLERANCE_PX = 3;
/** 一份 SVG 最多报几条段问题：多了模型也只会看前几条。 */
const MAX_SEGMENT_ISSUES = 6;

export type PieGeometryIssue = {
  kind: 'pie-arc-path' | 'pie-segment-mismatch';
  description: string;
  severe: boolean;
};

type PieSegment = {
  label: string;
  cx: number;
  cy: number;
  r: number;
  /** 实画长（stroke-dasharray 第一个数）。 */
  drawn: number;
  /** dasharray 一个重复周期的长度；解析不了为 null。 */
  pattern: number | null;
  /** stroke-dashoffset，缺省 0。 */
  offset: number;
  /** 段自身 transform 里的 rotate 角度（度），缺省 0。 */
  rotate: number;
  /** data-pct 解析出的占比（0–1），没标为 null。 */
  pct: number | null;
};

const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

/** 读数值：属性优先，其次 `style="name: value"`（两种写法模型都常用）。 */
const readNumber = (attrs: string, name: string): number | null => {
  const fromAttr = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"\\s*(-?[\\d.]+)`).exec(attrs)?.[1];
  const fromStyle = new RegExp(`(?:^|[;"\\s])${name}\\s*:\\s*(-?[\\d.]+)`).exec(
    /\bstyle\s*=\s*"([^"]*)"/.exec(attrs)?.[1] ?? '',
  )?.[1];
  const raw = fromAttr ?? fromStyle;
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const readAttr = (attrs: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(attrs)?.[1] ?? null;

/** 读原始值：style 优先（CSS 覆盖属性），其次属性。 */
const readRaw = (attrs: string, name: string): string | null =>
  new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(readAttr(attrs, 'style') ?? '')?.[1]?.trim()
  ?? readAttr(attrs, name);

const hasDashArray = (attrs: string): boolean => /stroke-dasharray/i.test(attrs);

const parsePct = (raw: string | null): number | null => {
  if (!raw) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 && value <= 100 ? value / 100 : null;
};

const round = (value: number): number => Math.round(value * 10) / 10;

/** 是不是饼图：根节点标了 `data-chart="pie"`，或有段标了 `data-pct`。 */
const isPieChart = (svg: string): boolean =>
  /\bdata-chart\s*=\s*"pie"/i.test(svg) || /\bdata-pct\s*=/.test(svg);

type ArcPath = { start: string; annotated: boolean };

/**
 * 闭合的圆弧 path（`d` 含 A 命令且以 Z 结尾）—— 扇形 / 环形段的手画写法。
 * 连线即便用圆弧拐角也不闭合，不会被算进来。
 */
const parseClosedArcPaths = (svg: string): ArcPath[] => {
  const paths: ArcPath[] = [];
  for (const match of svg.matchAll(/<path\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    const d = readAttr(attrs, 'd');
    if (!d || !/[Aa]/.test(d) || !/[Zz]\s*$/.test(d)) continue;
    const start = /^\s*M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/i.exec(d);
    paths.push({
      start: start ? `${round(Number(start[1]))},${round(Number(start[2]))}` : '',
      annotated: /\bdata-(?:x|pct)\s*=/.test(attrs),
    });
  }
  return paths;
};

/**
 * 用 path 圆弧画的段数：标了饼图（data-chart="pie" / data-pct）时，带数据标注的或闭合的
 * 圆弧 path 都算；没标时只认「≥2 个闭合扇形共用同一个起点（圆心）」，避免误伤其他图。
 */
const countArcSegments = (svg: string, pieChart: boolean): number => {
  const paths = parseClosedArcPaths(svg);
  if (pieChart) return paths.length >= 2 || paths.some(path => path.annotated) ? paths.length : 0;
  const starts = new Map<string, number>();
  for (const path of paths) {
    if (path.start) starts.set(path.start, (starts.get(path.start) ?? 0) + 1);
  }
  const shared = Math.max(0, ...starts.values());
  return shared >= 2 ? shared : 0;
};

const parseSegments = (svg: string): PieSegment[] => {
  const all: Array<PieSegment & { annotated: boolean }> = [];
  for (const match of svg.matchAll(/<circle\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    if (!hasDashArray(attrs)) continue;
    const cx = readNumber(attrs, 'cx');
    const cy = readNumber(attrs, 'cy');
    const r = readNumber(attrs, 'r');
    const drawn = readNumber(attrs, 'stroke-dasharray');
    if (cx == null || cy == null || r == null || r <= 0 || drawn == null) continue;
    const rotate = /rotate\(\s*(-?[\d.]+)/.exec(readAttr(attrs, 'transform') ?? '')?.[1];
    all.push({
      label: readAttr(attrs, 'data-x') ?? '',
      cx,
      cy,
      r,
      drawn,
      pattern: dashPatternLength(readRaw(attrs, 'stroke-dasharray')),
      offset: readNumber(attrs, 'stroke-dashoffset') ?? 0,
      rotate: rotate ? Number.parseFloat(rotate) : 0,
      pct: parsePct(readAttr(attrs, 'data-pct')),
      annotated: /\bdata-(?:x|pct)\s*=/.test(attrs),
    });
  }
  const annotated = all.filter(segment => segment.annotated);
  if (annotated.length >= 2) return annotated;
  // 没标 data-*：取同圆心同半径、数量最多的一组 dasharray 圆。
  const groups = new Map<string, PieSegment[]>();
  for (const segment of all) {
    const key = `${round(segment.cx)},${round(segment.cy)},${round(segment.r)}`;
    groups.set(key, [...(groups.get(key) ?? []), segment]);
  }
  const largest = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  return largest.length >= 2 ? largest : [];
};

const normalizeDegrees = (value: number): number => ((value % 360) + 360) % 360;

const angleDiff = (a: number, b: number): number => {
  const diff = Math.abs(normalizeDegrees(a) - normalizeDegrees(b));
  return Math.min(diff, 360 - diff);
};

const segmentName = (segment: PieSegment, index: number): string =>
  segment.label ? `「${segment.label}」` : `第 ${index + 1} 段`;

const checkSegments = (segments: PieSegment[]): PieGeometryIssue[] => {
  const { r } = segments[0];
  const circumference = 2 * Math.PI * r;
  const tolerance = Math.max(circumference * PIE_TOLERANCE_RATIO, PIE_MIN_TOLERANCE_PX);
  const formula = `周长 C = 2π×${round(r)} = ${round(circumference)}；第 i 段 stroke-dasharray="(C×占比ᵢ − ${PIE_SEGMENT_GAP_PX}) ${round(circumference)}"，stroke-dashoffset="−(前面各段 C×占比 之和)"`;

  // 周期短于周长：这一段在一圈内会重复画、盖住后面的段。段长 / 起点对不对都要报。
  const shortPeriod = segments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => segment.pattern != null && segment.pattern < circumference - tolerance);
  const periodIssues: PieGeometryIssue[] = shortPeriod.length === 0 ? [] : [{
    kind: 'pie-segment-mismatch',
    severe: true,
    description: `饼图段${shortPeriod.slice(0, 3).map(({ segment, index }) => segmentName(segment, index)).join('、')}${shortPeriod.length > 3 ? ` 等 ${shortPeriod.length} 段` : ''}`
      + `的 stroke-dasharray 一个周期（实画长 + 间隔）只有 ${round(shortPeriod[0].segment.pattern ?? 0)}，短于周长 ${round(circumference)}，`
      + `同一段会在一圈内重复出现、盖住其他段。dasharray 第二个数（间隔）必须写周长 C 本身：${formula}。`,
  }];

  if (segments.some(segment => segment.pct == null)) {
    // 没有占比可对：只核对各段合起来是不是一整圈。
    const covered = segments.reduce((sum, segment) => sum + segment.drawn + PIE_SEGMENT_GAP_PX, 0);
    if (Math.abs(covered - circumference) <= tolerance) return periodIssues;
    return [...periodIssues, {
      kind: 'pie-segment-mismatch',
      severe: true,
      description: `饼图各段实画长 + 间隙合计 ${round(covered)}，与周长 ${round(circumference)} 不符（${covered < circumference ? '缺一块' : '首尾重叠'}）。请按公式重算：${formula}；并给每段补上 data-pct。`,
    }];
  }

  const issues: PieGeometryIssue[] = [...periodIssues];
  const pctSum = segments.reduce((sum, segment) => sum + (segment.pct ?? 0), 0);
  // 起点角：段自身 rotate + 由 dashoffset 换算的角度（父级统一的 rotate(-90) 对所有段相同，不影响比较）。
  const startOf = (segment: PieSegment) => segment.rotate - (segment.offset / circumference) * 360;
  const firstStart = startOf(segments[0]);
  let cumulative = 0;
  segments.forEach((segment, index) => {
    const pct = segment.pct ?? 0;
    const expectedDrawn = circumference * (pct / pctSum) - PIE_SEGMENT_GAP_PX;
    const expectedOffset = -cumulative;
    const expectedStart = firstStart + (cumulative / circumference) * 360;
    const lengthOff = Math.abs(segment.drawn - expectedDrawn) > tolerance;
    const startOff = angleDiff(startOf(segment), expectedStart) > (tolerance / circumference) * 360;
    if (lengthOff || startOff) {
      issues.push({
        kind: 'pie-segment-mismatch',
        severe: true,
        description: `饼图段${segmentName(segment, index)}（占比 ${round(pct * 100)}%）${lengthOff ? `实画长 ${round(segment.drawn)} 应为 ${round(expectedDrawn)}` : ''}${lengthOff && startOff ? '，' : ''}${startOff ? '起点与前一段没有首尾相接' : ''}：请改为 stroke-dasharray="${round(expectedDrawn)} ${round(circumference)}" stroke-dashoffset="${round(expectedOffset)}"（${formula}）。`,
      });
    }
    cumulative += circumference * (pct / pctSum);
  });
  return issues.slice(0, MAX_SEGMENT_ISSUES);
};

/** 校验饼图 / 环形图分段几何；不是饼图返回空数组。 */
export const findPieGeometryIssues = (rawSvg: string): PieGeometryIssue[] => {
  const svg = stripDefinitions(rawSvg);
  const pieChart = isPieChart(svg);
  const arcSegments = countArcSegments(svg, pieChart);
  if (arcSegments > 0) {
    return [{
      kind: 'pie-arc-path',
      severe: true,
      description: `饼图 / 环形图的段用 <path> 圆弧手算绘制（共 ${arcSegments} 段），扇形角度极易算错。请删掉这些 path，改用同心 <circle> + stroke-dasharray 分段：每段一个 <circle cx cy r>，fill="none"，stroke-width 取环宽，stroke 为段色；周长 C = 2πr，第 i 段 stroke-dasharray="(C×占比ᵢ − ${PIE_SEGMENT_GAP_PX}) C"、stroke-dashoffset="−(前面各段 C×占比 之和)"，整组 transform="rotate(-90 cx cy)"，stroke-linecap="butt"；每段保留 data-x / data-y / data-pct。`,
    }];
  }
  if (!pieChart) return [];
  const segments = parseSegments(svg);
  return segments.length >= 2 ? checkSegments(segments) : [];
};
