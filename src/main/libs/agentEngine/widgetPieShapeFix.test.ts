import { describe, expect, test } from 'vitest';

import { findPieBoundsIssues } from './widgetPieBounds';
import { findPieGeometryIssues } from './widgetPieGeometry';
import { fixWidgetPieShape, resolvePieShapeIntent } from './widgetPieShapeFix';

/**
 * 2026-11-26 会话 c8f62cd1：「分别饼图和环形图展示 A 20%、B 30%、C 10%、D 25%、E 15%，
 * 饼图 实心圆形，切分成扇形，环形图 中间空心的圆环」。两张图都画成 r=70 stroke-width=140 的实心饼，
 * `geometry issues=0` 放行。下面两段 SVG 即落盘的 cv_a55f2482 / cv_65072974 正文（中文原样）。
 */
const PIE_BRIEF = '数据占比 - 饼图\n标题：用饼图展示 A-E 数据占比\n图型：饼图（实心圆形，切分成扇形）\n数据：A 20%、B 30%、C 10%、D 25%、E 15%';
const DONUT_BRIEF = '数据占比 - 环形图\n标题：用环形图展示 A-E 数据占比\n图型：环形图（中间空心的圆环）\n数据：A 20%、B 30%、C 10%、D 25%、E 15%';

const center = (cy: number) =>
  `<text x="340" y="${cy - 14}" text-anchor="middle" dominant-baseline="central" style="font-size:12px;fill:var(--muted)" data-pie-center="label">合计</text>`
  + `<text x="340" y="${cy + 6}" text-anchor="middle" dominant-baseline="central" style="font-size:24px;font-weight:500" data-pie-center="value">100%</text>`
  + `<text x="340" y="${cy + 28}" text-anchor="middle" dominant-baseline="central" style="font-size:12px;fill:var(--muted)" data-pie-center="pct">100%</text>`;

const legend = (y: number, xs: number[]) => xs.map((x, index) =>
  `<rect x="${x}" y="${y}" width="12" height="12" rx="2" fill="var(--ok)"/><text x="${x + 18}" y="${y + 6}" dominant-baseline="central">${'ABCDE'[index]} ${[20, 30, 10, 25, 15][index]}%</text>`).join('');

/** cv_a55f2482：实心饼，dashoffset 按实画长累加、A 没扣间隙 → 段间无缝、12 点一道 8px 楔形。 */
const PIE = '<svg data-chart="pie" viewBox="0 0 680 460" width="100%" role="img">'
  + '<defs><marker id="arrow" viewBox="0 0 10 10"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>'
  + '<g data-chart="pie"><g transform="rotate(-90 340 190)">'
  + '<circle cx="340" cy="190" r="70" fill="none" stroke="var(--accent-fill)" stroke-width="140" stroke-linecap="butt" stroke-dasharray="87.96 439.82" stroke-dashoffset="0" data-x="A" data-y="20%" data-pct="20%"/>'
  + '<circle cx="340" cy="190" r="70" fill="none" stroke="var(--ok)" stroke-width="140" stroke-linecap="butt" stroke-dasharray="129.96 439.82" stroke-dashoffset="-87.96" data-x="B" data-y="30%" data-pct="30%"/>'
  + '<circle cx="340" cy="190" r="70" fill="none" stroke="var(--warn)" stroke-width="140" stroke-linecap="butt" stroke-dasharray="41.96 439.82" stroke-dashoffset="-217.92" data-x="C" data-y="10%" data-pct="10%"/>'
  + '<circle cx="340" cy="190" r="70" fill="none" stroke="var(--danger)" stroke-width="140" stroke-linecap="butt" stroke-dasharray="107.96 439.82" stroke-dashoffset="-259.88" data-x="D" data-y="25%" data-pct="25%"/>'
  + '<circle cx="340" cy="190" r="70" fill="none" stroke="var(--muted)" stroke-width="140" stroke-linecap="butt" stroke-dasharray="63.96 439.82" stroke-dashoffset="-367.84" data-x="E" data-y="15%" data-pct="15%"/>'
  + `</g>${center(190)}<g style="font-size:12px">${legend(388, [108, 208, 308, 408, 508])}</g></g></svg>`;

/** cv_65072974：说明书要环形却画成实心；data-x 写在 5 个透明叠加圆上；图例 y=286 压住外沿 290。 */
const DONUT = '<svg width="100%" viewBox="0 0 680 340" role="img" data-chart="pie">'
  + '<g transform="rotate(-90 340 150)" style="fill:none;stroke-linecap:butt">'
  + '<circle cx="340" cy="150" r="70" stroke="var(--accent-fill)" stroke-width="140" stroke-dasharray="85.96 439.82" stroke-dashoffset="0"/>'
  + '<circle cx="340" cy="150" r="70" stroke="var(--ok)" stroke-width="140" stroke-dasharray="129.94 439.82" stroke-dashoffset="-87.96"/>'
  + '<circle cx="340" cy="150" r="70" stroke="var(--warn)" stroke-width="140" stroke-dasharray="41.98 439.82" stroke-dashoffset="-219.91"/>'
  + '<circle cx="340" cy="150" r="70" stroke="var(--danger)" stroke-width="140" stroke-dasharray="107.95 439.82" stroke-dashoffset="-263.89"/>'
  + '<circle cx="340" cy="150" r="70" stroke="var(--muted)" stroke-width="140" stroke-dasharray="63.97 439.82" stroke-dashoffset="-373.85"/>'
  + '</g>'
  + ['A', 'B', 'C', 'D', 'E'].map((x, index) =>
    `<circle cx="340" cy="150" r="70" data-x="${x}" data-y="${[20, 30, 10, 25, 15][index]}%" data-pct="${[20, 30, 10, 25, 15][index]}%" style="fill:transparent;stroke:none"/>`).join('')
  + `${center(150)}<g style="font-size:12px">${legend(286, [150, 238, 326, 414, 502])}</g></svg>`;

const circles = (code: string) => [...code.matchAll(/<circle\b[^>]*>/g)].map(match => match[0]);
const num = (tag: string, name: string) => Number(new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]?.split(' ')[0]);

describe('resolvePieShapeIntent', () => {
  test('按说明书判断实心 / 环形；两样都提时看「改成」的目标；判断不了返回 null', () => {
    expect(resolvePieShapeIntent(PIE_BRIEF)).toBe('solid');
    expect(resolvePieShapeIntent(DONUT_BRIEF)).toBe('donut');
    expect(resolvePieShapeIntent('把环形图改成实心饼图')).toBe('solid');
    expect(resolvePieShapeIntent('饼图改为环形图')).toBe('donut');
    expect(resolvePieShapeIntent('用饼图展示四个季度营收占比')).toBeNull();
  });
});

describe('fixWidgetPieShape', () => {
  test('现场饼图：按 data-pct 重算各段（间隙均匀），实心饼中间不写字，图例不动', () => {
    // 原图漏检：每段只差 2–6px，在 2% 容差内
    expect(findPieGeometryIssues(PIE)).toEqual([]);
    const { code, fixed } = fixWidgetPieShape(PIE, PIE_BRIEF);
    expect(fixed).toBe(1);
    const segments = circles(code);
    expect(segments).toHaveLength(5);
    // 外沿 140 不变，仍是 r=70 stroke-width=140 的实心写法
    expect(segments.every(tag => num(tag, 'r') === 70 && num(tag, 'stroke-width') === 140)).toBe(true);
    // C = 439.82：A 实画 85.96 偏移 0，C 偏移 −(87.96+131.95)=−219.91，E 偏移 −373.85
    expect(segments[0]).toContain('stroke-dasharray="85.96 439.82" stroke-dashoffset="0"');
    expect(segments[2]).toContain('stroke-dashoffset="-219.91"');
    expect(segments[4]).toContain('stroke-dasharray="63.97 439.82" stroke-dashoffset="-373.85"');
    // 中心三行文字全部删掉；data-x / 图例保留
    expect(code).not.toContain('data-pie-center');
    expect(code).not.toContain('合计');
    expect(code).toContain('data-x="E" data-y="15%" data-pct="15%"');
    expect(code).toContain('<rect x="108" y="388"');
    expect(code).toContain('>A 20%</text>');
    expect(findPieGeometryIssues(code)).toEqual([]);
    expect(findPieBoundsIssues(code)).toEqual([]);
  });

  test('现场环形图：数据标注搬到分段上、实心改成环、为图例缩小外沿，中心文字保留', () => {
    const { code, fixed } = fixWidgetPieShape(DONUT, DONUT_BRIEF);
    expect(fixed).toBe(1);
    const segments = circles(code);
    // 5 个透明叠加圆删掉，标注逐个落到分段上（悬浮不再永远显示 E）
    expect(segments).toHaveLength(5);
    expect(code).not.toContain('fill:transparent');
    expect(segments.map(tag => /data-x="(\w)"/.exec(tag)?.[1])).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(segments[1]).toContain('stroke="var(--ok)"');
    expect(segments[1]).toContain('data-pct="30%"');
    const r = num(segments[0], 'r');
    const sw = num(segments[0], 'stroke-width');
    const outer = r + sw / 2;
    // 图例色块顶在 y=286：外沿 ≤ 286 − 12 − 150 = 124，且留出空心
    expect(outer).toBeLessThanOrEqual(124.05);
    expect(outer).toBeGreaterThan(100);
    expect(r - sw / 2).toBeCloseTo(outer * 0.6, 1);
    // 中心三行保留（环孔里）
    expect(code.match(/data-pie-center/g)).toHaveLength(3);
    expect(findPieGeometryIssues(code)).toEqual([]);
    expect(findPieBoundsIssues(code)).toEqual([]);
  });

  test('说明书要实心、模型画成环：改成 r = R/2、stroke-width = R，并删中心文字', () => {
    const C = 2 * Math.PI * 110;
    let cumulative = 0;
    const ring = '<svg viewBox="0 0 680 340" data-chart="pie"><g transform="rotate(-90 340 150)">'
      + [20, 30, 10, 25, 15].map((pct, index) => {
        const length = C * pct / 100;
        const tag = `<circle cx="340" cy="150" r="110" fill="none" stroke-width="40" stroke-dasharray="${(length - 2).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-cumulative).toFixed(2)}" data-x="${'ABCDE'[index]}" data-y="${pct}%" data-pct="${pct}%"/>`;
        cumulative += length;
        return tag;
      }).join('')
      + `</g>${center(150)}</svg>`;
    const { code } = fixWidgetPieShape(ring, PIE_BRIEF);
    const segment = circles(code)[0];
    expect(num(segment, 'r')).toBe(65);
    expect(num(segment, 'stroke-width')).toBe(130);
    expect(code).not.toContain('data-pie-center');
  });

  test('已经画对的环形图 / 说明书没说形状时不动', () => {
    const fixedDonut = fixWidgetPieShape(DONUT, DONUT_BRIEF).code;
    expect(fixWidgetPieShape(fixedDonut, DONUT_BRIEF)).toEqual({ code: fixedDonut, fixed: 0 });
    const fixedPie = fixWidgetPieShape(PIE, PIE_BRIEF).code;
    expect(fixWidgetPieShape(fixedPie, '用饼图展示占比')).toEqual({ code: fixedPie, fixed: 0 });
  });

  test('没说形状的实心饼同样不写中心字（实心即删）', () => {
    const { code } = fixWidgetPieShape(PIE, '用饼图展示占比');
    expect(code).not.toContain('data-pie-center');
  });

  test('非饼图的圆弧（进度环，没标 data-chart="pie" / data-pct）不动', () => {
    const progress = '<svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="60" fill="none" stroke-width="12" stroke-dasharray="200 376.99"/>'
      + '<circle cx="100" cy="100" r="60" fill="none" stroke-width="12" stroke-dasharray="100 376.99" stroke-dashoffset="-200"/>'
      + '<text x="100" y="100">53%</text></svg>';
    expect(fixWidgetPieShape(progress, DONUT_BRIEF)).toEqual({ code: progress, fixed: 0 });
  });
});

/**
 * 2026-11-27 会话 f8668490（cv_42045925）：说明书要求「每段环上标注类别 + 百分比，图例项为类别名」，
 * 出图模型照画 —— 图例只有 A–E、丢了百分比；环上只写了「B 30%」「E 15%」两段，叠在色块上。
 */
const LABELED_DONUT = '<svg data-chart="pie" viewBox="0 0 680 420" width="100%" role="img">'
  + '<g><g transform="rotate(-90 340 170)">'
  + '<circle cx="340" cy="170" r="110" fill="none" stroke-width="88" stroke-linecap="butt" stroke-dasharray="136.23 691.15" stroke-dashoffset="0" data-x="A" data-y="20%" data-pct="20%" style="stroke:var(--accent-fill)"/>'
  + '<circle cx="340" cy="170" r="110" fill="none" stroke-width="88" stroke-linecap="butt" stroke-dasharray="205.35 691.15" stroke-dashoffset="-138.23" data-x="B" data-y="30%" data-pct="30%" style="stroke:var(--ok)"/>'
  + '<circle cx="340" cy="170" r="110" fill="none" stroke-width="88" stroke-linecap="butt" stroke-dasharray="67.12 691.15" stroke-dashoffset="-345.58" data-x="C" data-y="10%" data-pct="10%" style="stroke:var(--warn)"/>'
  + '<circle cx="340" cy="170" r="110" fill="none" stroke-width="88" stroke-linecap="butt" stroke-dasharray="170.79 691.15" stroke-dashoffset="-414.69" data-x="D" data-y="25%" data-pct="25%" style="stroke:var(--danger)"/>'
  + '<circle cx="340" cy="170" r="110" fill="none" stroke-width="88" stroke-linecap="butt" stroke-dasharray="101.67 691.15" stroke-dashoffset="-587.48" data-x="E" data-y="15%" data-pct="15%" style="stroke:var(--muted)"/>'
  + '</g>'
  + '<text x="340" y="158" text-anchor="middle" dominant-baseline="central" font-size="24" font-weight="500" data-pie-center="value">100%</text>'
  + '<text x="340" y="186" text-anchor="middle" dominant-baseline="central" font-size="13" data-pie-center="label">合计</text>'
  + '<g font-size="13"><text x="340" y="76" text-anchor="middle" dominant-baseline="central">B 30%</text>'
  + '<text x="340" y="272" text-anchor="middle" dominant-baseline="central">E 15%</text></g>'
  + '<g font-size="12">'
  + [152, 240, 320, 400, 480].map((x, index) =>
    `<rect x="${x}" y="352" width="12" height="12" rx="3"/><text x="${x + 18}" y="362" dominant-baseline="central">${'ABCDE'[index]}</text>`).join('')
  + '</g></g></svg>';

describe('fixWidgetPieShape：段标签与图例', () => {
  test('现场环形图：删掉环上的「B 30%」「E 15%」，图例补成「A 20%」…，环不因段标签缩小', () => {
    const { code, fixed } = fixWidgetPieShape(LABELED_DONUT, DONUT_BRIEF);
    expect(fixed).toBe(1);
    expect(code).not.toContain('y="76"');
    expect(code).not.toContain('y="272"');
    for (const label of ['A 20%', 'B 30%', 'C 10%', 'D 25%', 'E 15%']) {
      expect(code.match(new RegExp(`>${label}</text>`, 'g'))).toHaveLength(1);
    }
    expect(code).toContain('<text x="170" y="362" dominant-baseline="central">A 20%</text>');
    // 中心文字保留；环几何（外沿 154，图例顶 352 − 12 − 170 = 170 以内）不动
    expect(code.match(/data-pie-center/g)).toHaveLength(2);
    expect(code.match(/r="110"/g)).toHaveLength(5);
    expect(code.match(/stroke-width="88"/g)).toHaveLength(5);
    expect(fixWidgetPieShape(code, DONUT_BRIEF)).toEqual({ code, fixed: 0 });
  });

  test('图例已带数值、或只有部分图例对得上名称时不改图例', () => {
    const partial = LABELED_DONUT.replace('dominant-baseline="central">C</text>', 'dominant-baseline="central">C 类</text>');
    const { code } = fixWidgetPieShape(partial, DONUT_BRIEF);
    expect(code).toContain('>A</text>');
    expect(code).toContain('>C 类</text>');
  });

  test('图例文字（左侧紧挨色块）不当段标签删', () => {
    const { code } = fixWidgetPieShape(PIE, PIE_BRIEF);
    for (const label of ['A 20%', 'B 30%', 'C 10%', 'D 25%', 'E 15%']) expect(code).toContain(`>${label}</text>`);
  });
});

/** 2026-11-27 会话 6432d534（cv_4e5b89a1）：说明书「每个弧形段旁标注百分比数值」，环外写了 5 个裸百分比。 */
const BARE_PCT_DONUT = '<svg data-chart="pie" width="100%" viewBox="0 0 680 440" role="img">'
  + '<defs><style>.lbl { font-size: 12px; }</style></defs>'
  + '<g transform="rotate(-90 340 170)">'
  + [['A', 20, '98.53', '0'], ['B', 30, '148.8', '-100.53'], ['C', 10, '48.27', '-251.33'], ['D', 25, '123.66', '-301.59'], ['E', 15, '73.4', '-427.26']]
    .map(([x, pct, dash, offset]) => `<circle cx="340" cy="170" r="80" fill="none" stroke-width="40" stroke-linecap="butt"\n stroke-dasharray="${dash} 502.66" stroke-dashoffset="${offset}"\n data-x="${x}" data-y="${pct}%" data-pct="${pct}%"/>`).join('')
  + '</g>'
  + '<text x="340" y="158" text-anchor="middle" class="ctr-sm" data-pie-center="label">合计</text>'
  + '<text x="340" y="186" text-anchor="middle" class="ctr-big" data-pie-center="value">100%</text>'
  + '<text x="340" y="206" text-anchor="middle" class="ctr-sm" data-pie-center="pct">100%</text>'
  + '<text x="410.6" y="72.9" text-anchor="middle" class="lbl">20%</text>'
  + '<text x="460" y="174" text-anchor="start" class="lbl" style="font-weight:500">30%</text>'
  + '<text x="463.4" y="212.6" text-anchor="start" class="lbl">10%</text>'
  + '<text x="377.5" y="296.9" text-anchor="middle" class="lbl">25%</text>'
  + '<text x="283.3" y="293.3" text-anchor="middle" class="lbl">15%</text>'
  + '<g>' + [140, 232, 324, 416, 508].map((x, index) =>
    `<rect x="${x}" y="344" width="12" height="12" rx="2"/><text x="${x + 18}" y="354" class="leg">${'ABCDE'[index]} ${[20, 30, 10, 25, 15][index]}%</text>`).join('')
  + '</g></svg>';

describe('fixWidgetPieShape：环外裸百分比', () => {
  test('现场环形图：环外 5 个「20%」「30%」…全部删掉，图例与中心「100%」保留', () => {
    const { code, fixed } = fixWidgetPieShape(BARE_PCT_DONUT, DONUT_BRIEF);
    expect(fixed).toBe(1);
    expect(code).not.toContain('class="lbl"');
    expect(code.match(/data-pie-center/g)).toHaveLength(3);
    for (const label of ['A 20%', 'B 30%', 'C 10%', 'D 25%', 'E 15%']) expect(code).toContain(`>${label}</text>`);
  });

  test('不是任何一段数值的文字（如「数据来源：2026」）不删', () => {
    const svg = BARE_PCT_DONUT.replace('</g></svg>', '</g><text x="340" y="40" text-anchor="middle">数据来源：2026</text></svg>');
    expect(fixWidgetPieShape(svg, DONUT_BRIEF).code).toContain('数据来源：2026');
  });
});

/**
 * 2026-11-27 会话 e47ce8ff（cv_890a3fb1）：环形图 r=120（C≈753.98），每段 dasharray 写成「段长 377」——
 * 间隔只有半圈，各段在一圈内重复两次互相盖住（D、E 各出现两块，A、B 只剩一半）。段长 / 起点都对，
 * 周期 < 90% 周长使 isArcSegment 不认，修正与校验全部放行。下面是落盘 SVG 正文。
 */
const HALF_GAP_DONUT = '<svg data-chart="pie" width="100%" viewBox="0 0 680 460" role="img">'
  + '<g data-chart="pie" transform="rotate(-90 250 180)">'
  + [['A', 20, '149.2', '0', 'style="stroke:var(--accent-fill)"'], ['B', 30, '224.2', '-150.8', 'style="stroke:var(--ok)"'],
    ['C', 10, '73.7', '-376.99', 'stroke="var(--warn)"'], ['D', 25, '186.5', '-452.39', 'stroke="var(--danger)"'],
    ['E', 15, '111.1', '-640.88', 'stroke="var(--muted)"']]
    .map(([x, pct, dash, offset, color]) => `<circle cx="250" cy="180" r="120" fill="none" stroke-width="60" stroke-linecap="butt"\n      stroke-dasharray="${dash} 377" stroke-dashoffset="${offset}"\n      data-x="${x}" data-y="${pct}%" data-pct="${pct}%" data-series="${x}" ${color}/>`).join('')
  + '</g>'
  + '<text x="250" y="166" text-anchor="middle" dominant-baseline="central" style="font-size:13px" data-pie-center="label">合计</text>'
  + '<text x="250" y="188" text-anchor="middle" dominant-baseline="central" style="font-size:24px" data-pie-center="value">100%</text>'
  + '<g style="font-size:12px">' + [86, 120, 154, 188, 222].map((y, index) =>
    `<rect x="430" y="${y}" width="12" height="12" rx="2"/><text x="450" y="${y + 6}" dominant-baseline="central">${'ABCDE'[index]} ${[20, 30, 10, 25, 15][index]}%</text>`).join('')
  + '</g></svg>';

describe('fixWidgetPieShape：dasharray 间隔不足一整圈', () => {
  test('现场环形图：校验报周期过短；修正按 data-pct 重算成「段长 C」，修完零 issue', () => {
    const before = findPieGeometryIssues(HALF_GAP_DONUT);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ kind: 'pie-segment-mismatch', severe: true });
    expect(before[0].description).toContain('短于周长 754');

    const { code, fixed } = fixWidgetPieShape(HALF_GAP_DONUT, DONUT_BRIEF);
    expect(fixed).toBe(1);
    const segments = circles(code);
    expect(segments).toHaveLength(5);
    // 环几何不动（外沿 150、内沿 90），只改 dash：C = 753.98
    expect(segments.every(tag => num(tag, 'r') === 120 && num(tag, 'stroke-width') === 60)).toBe(true);
    expect(segments[0]).toContain('stroke-dasharray="148.8 753.98" stroke-dashoffset="0"');
    expect(segments[3]).toContain('stroke-dasharray="186.5 753.98" stroke-dashoffset="-452.39"');
    expect(segments[4]).toContain('stroke-dasharray="111.1 753.98" stroke-dashoffset="-640.88"');
    expect(code.match(/data-pie-center/g)).toHaveLength(2);
    expect(findPieGeometryIssues(code)).toEqual([]);
    expect(findPieBoundsIssues(code)).toEqual([]);
    expect(fixWidgetPieShape(code, DONUT_BRIEF)).toEqual({ code, fixed: 0 });
  });
});

/**
 * 2026-11-27「春节出行方式占比」环形图：中心「74.6亿人次」24px，内沿只有外沿的三分之一，
 * 字压在环上；悬浮时中心换成「公路营业性客运」等更长的名称，同样压环。
 */
const TRAVEL = [['自驾出行', '74.6亿人次', 79.3], ['公路营业性客运', '12.8亿人次', 13.6], ['铁路', '5.38亿人次', 5.7], ['民航', '0.94亿人次', 1.4]] as const;
const travelDonut = (r: number, sw: number) => {
  const C = 2 * Math.PI * r;
  let cumulative = 0;
  return '<svg data-chart="pie" viewBox="0 0 680 420"><g transform="rotate(-90 340 170)">'
    + TRAVEL.map(([x, y, pct]) => {
      const length = C * pct / 100;
      const tag = `<circle cx="340" cy="170" r="${r}" fill="none" stroke-width="${sw}" stroke-dasharray="${(length - 2).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-cumulative).toFixed(2)}" data-x="${x}" data-y="${y}" data-pct="${pct}%"/>`;
      cumulative += length;
      return tag;
    }).join('')
    + '</g>'
    + '<text x="340" y="152" text-anchor="middle" dominant-baseline="central" style="font-size:12px;fill:var(--muted)" data-pie-center="label">自驾出行</text>'
    + '<text x="340" y="176" text-anchor="middle" dominant-baseline="central" style="font-size:24px;font-weight:500" data-pie-center="value">74.6亿人次</text>'
    + '<text x="340" y="198" text-anchor="middle" dominant-baseline="central" style="font-size:12px;fill:var(--muted)" data-pie-center="pct">79.3%</text>'
    + '</svg>';
};
const ringOf = (code: string) => {
  const tag = circles(code)[0];
  const r = num(tag, 'r');
  const sw = num(tag, 'stroke-width');
  return { outer: r + sw / 2, inner: r - sw / 2 };
};
const centerAttr = (code: string, role: string, pattern: RegExp) => {
  const tag = new RegExp(`<text\\b[^>]*data-pie-center="${role}"[^>]*>`).exec(code)?.[0] ?? '';
  return Number(pattern.exec(tag)?.[1]);
};
const fontOf = (code: string, role: string) => centerAttr(code, role, /font-size:([0-9.]+)px/);

describe('fixWidgetPieShape：环形图中心文字放不进空心', () => {
  test('现场：外沿不变，内沿扩到放得下中心文字（含悬浮换上的长名称），字号不动', () => {
    const before = travelDonut(95, 90); // 外沿 140、内沿 50
    const { code, fixed } = fixWidgetPieShape(before, '春节出行方式占比环形图');
    expect(fixed).toBe(1);
    const { outer, inner } = ringOf(code);
    expect(outer).toBeCloseTo(140, 1);
    // 「74.6亿人次」24px 宽约 130，框角离圆心约 67；加 4px 余量
    expect(inner).toBeGreaterThan(70);
    expect(inner).toBeLessThan(75);
    expect(fontOf(code, 'value')).toBe(24);
    expect(findPieGeometryIssues(code)).toEqual([]);
    expect(fixWidgetPieShape(code, '春节出行方式占比环形图')).toEqual({ code, fixed: 0 });
  });

  test('环太小、内沿扩到 0.7R 仍放不下：按比例缩小中心文字与行距', () => {
    const { code } = fixWidgetPieShape(travelDonut(55, 50), '环形图'); // 外沿 80、内沿 30
    const { outer, inner } = ringOf(code);
    expect(inner).toBeCloseTo(outer * 0.7, 1);
    const value = fontOf(code, 'value');
    expect(value).toBeLessThan(24);
    expect(value).toBeGreaterThan(16);
    expect(fontOf(code, 'label')).toBeLessThan(12);
    // 行距跟着收：value 行仍在 label 行下方、离圆心更近
    const y = (role: string) => centerAttr(code, role, /\sy="([0-9.]+)"/);
    expect(y('label')).toBeGreaterThan(152);
    expect(y('pct')).toBeLessThan(198);
    expect(fixWidgetPieShape(code, '环形图')).toEqual({ code, fixed: 0 });
  });

  test('中心文字本来就放得下时不动', () => {
    const roomy = travelDonut(115, 50); // 外沿 140、内沿 90
    expect(fixWidgetPieShape(roomy, '环形图').fixed).toBe(0);
  });
});
