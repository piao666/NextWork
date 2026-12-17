#!/usr/bin/env node
/**
 * build_template.js — 参数化 structured deck 构建器。
 *
 * 为什么有这个脚本（实测教训，2026-11-30）：
 *   一场 PPT 能力评测里，被测产品生成 5 页 PPT 耗时 8m47s，竞品 3m40s。
 *   拆解耗时：**现写两个长脚本的思考时间 189s + 现写 QA 循环 110s，占总耗时 57%**。
 *   也就是说，一半以上的时间花在每次从零造框架上，而不是内容本身。
 *
 *   本脚本把「页型骨架 + 版式栅格 + 字号自适应 + 色板分发」固化成一次调用，
 *   模型只负责填内容（一个 JSON），不再现写 addText/addShape 坐标。
 *
 * 用法：
 *   node build_template.js spec.json -o deck.pptx
 *   node build_template.js - -o deck.pptx < spec.json
 *   node build_template.js --example           # 打印一份完整示例 spec
 *   node build_template.js --palettes          # 打印内置色板
 *
 * spec 结构：
 *   {
 *     "layout": "wide",                 // wide(13.33×7.5, 默认) | 16x9(10×5.625)
 *     "meta": { "title": "...", "author": "...", "company": "...", "subject": "...", "footer": "..." },
 *     "palette": "teal-exec",           // 内置色板名，或给 "colors": {...} 覆盖
 *     "colors": { ... },                // 与内置色板同结构，浅合并
 *     "fonts": { "head": "微软雅黑", "body": "微软雅黑" },   // 默认值；见构造函数里的 nextclaw-mod 说明
 *                                       // 可选 "headLatin"/"bodyLatin"（默认 Arial）：只影响主题
 *                                       // theme1.xml 的 <a:latin>，run 级 fontFace 仍是 head/body
 *     "theme": true,                    // 是否把色板写回 ppt/theme（默认 true；含字体方案，--no-theme 可关）
 *     "slides": [ { "type": "cover", ... }, ... ]
 *   }
 *
 * 页型（type）：
 *   cover      封面 — kicker / title / subtitle / meta / notes
 *   toc        目录 — title / items[{title,desc}] | items[str]
 *   content    图文页 — title / kicker? / bullets[] / visual{type:stats|cards|icons, items[]}
 *   chart      图表页 — title / chart{type,labels,series[{name,values}]} / takeaway?
 *   table      表格页 — title / headers[] / rows[][]
 *   compare    对比页 — title / left{title,items[]} / right{title,items[]}
 *   conclusion 结论页 — title / points[] / cta?
 *
 * 色板是评测胜因：内置色板一律 ≥4 个强调色，模板按「分类 / 涨跌 / 重点」分发
 * 不同强调色，绝不做单色系。--strict-palette 会在强调色不足 3 个或非法 hex 时报错。
 *
 * 依赖：pptxgenjs（本技能目录 node_modules 已装，脚本内按 __dirname 解析，
 * 不依赖 NODE_PATH —— 它可能被宿主剥离，也可能由 shim 注入）。
 */

'use strict';

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// pptxgenjs 载入：优先本目录，其次根 node_modules，最后给 __dirname 绝对路径提示
// ---------------------------------------------------------------------------
function loadPptxgenjs() {
  try {
    // 本脚本所在技能目录的 node_modules（脚本自包含，不依赖 NODE_PATH）
    return require(path.join(__dirname, '..', 'node_modules', 'pptxgenjs'));
  } catch (err) {
    try {
      return require('pptxgenjs');
    } catch {
      throw new Error(
        `找不到 pptxgenjs（${err.code || err.message}）。它应在 SKILLs/pptx/node_modules 下。` +
        ' NODE_PATH 可能被环境剥离或由 shim 注入，不要依赖；若在别处执行，' +
        '请在脚本内用绝对路径 require，或 cp 本脚本旁的依赖解析路径；' +
        ' 不要现场 npm install（客户端常离线，半装的 node_modules 会让应用起不来）。'
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 内置色板。每个色板 ≥4 个强调色（红线：多强调色分明，不做单色系）。
// 结构：
//   bg/surface/ink/muted/line   —— 底色层次
//   accents[]                   —— 分类 / 强调用，按顺序分发
//   up/down/warn                —— 涨跌与警示
//   dark{bg,ink,muted}          —— 深色页（封面 / 结论）
// ---------------------------------------------------------------------------
const PALETTES = {
  // 评测胜出的配色：teal 主调 + 蓝/琥珀/砖红 三档对比。
  'teal-exec': {
    name: 'Teal Executive',
    bg: 'FFFFFF', surface: 'F8FAFC', ink: '0F172A', muted: '64748B', line: 'E2E8F0',
    accents: ['0F766E', '0D9488', '3B82A0', 'D97706', 'B94A55', '7C3AED', '0891B2'],
    up: '0F766E', down: 'B94A55', warn: 'D97706',
    dark: { bg: '0B1220', ink: 'F8FAFC', muted: '94A3B8' },
  },
  'midnight-exec': {
    name: 'Midnight Executive',
    bg: 'FFFFFF', surface: 'F1F5F9', ink: '1E2761', muted: '64748B', line: 'CBD5E1',
    accents: ['1E2761', '3B5BDB', '5C7CFA', 'F59F00', 'E03131', '0CA678', '7048E8'],
    up: '0CA678', down: 'E03131', warn: 'F59F00',
    dark: { bg: '141A3D', ink: 'E8EDFF', muted: 'A5B1D6' },
  },
  'forest-moss': {
    name: 'Forest & Moss',
    bg: 'FFFFFF', surface: 'F4F7F2', ink: '1B3320', muted: '5C7A63', line: 'D5E1D2',
    accents: ['2C5F2D', '4F8A3E', '97BC62', 'C9772E', 'A63D40', '3E7C8A', '7A5C3E'],
    up: '4F8A3E', down: 'A63D40', warn: 'C9772E',
    dark: { bg: '16281A', ink: 'EFF5EC', muted: 'A9BFA6' },
  },
  'coral-energy': {
    name: 'Coral Energy',
    bg: 'FFFFFF', surface: 'FDF6F6', ink: '2F3C7E', muted: '6B6F8D', line: 'F3D6D6',
    accents: ['F96167', 'D64545', '2F3C7E', 'F9A03F', '4C9F70', '8E5AA8', 'E9C46A'],
    up: '4C9F70', down: 'D64545', warn: 'F9A03F',
    dark: { bg: '232B5C', ink: 'FFF6F4', muted: 'C9CEE8' },
  },
  'warm-terracotta': {
    name: 'Warm Terracotta',
    bg: 'FFFFFF', surface: 'F7F4EC', ink: '3A2A24', muted: '7A655C', line: 'E4DACB',
    accents: ['B85042', 'D07C4A', 'A7BEAE', '5C7A6B', '8C5A2B', '4A6FA5', 'C9A227'],
    up: '5C7A6B', down: 'B85042', warn: 'C9A227',
    dark: { bg: '2E211B', ink: 'F5EFE6', muted: 'C2B0A3' },
  },
  'ocean-gradient': {
    name: 'Ocean Gradient',
    bg: 'FFFFFF', surface: 'F0F6F9', ink: '10233A', muted: '5A7186', line: 'CFE0E9',
    accents: ['065A82', '1C7293', '21295C', '2A9D8F', 'E9A13B', 'C1554A', '6C63A6'],
    up: '2A9D8F', down: 'C1554A', warn: 'E9A13B',
    dark: { bg: '081A2B', ink: 'EAF3F8', muted: '9DB4C6' },
  },
  'berry-cream': {
    name: 'Berry & Cream',
    bg: 'FFFFFF', surface: 'FAF5F0', ink: '3B1A28', muted: '7A5B66', line: 'EADDCF',
    accents: ['6D2E46', 'A26769', 'C08552', '4F6D7A', '8E6C88', 'B08A5A', '5E7A5E'],
    up: '5E7A5E', down: 'A26769', warn: 'C08552',
    dark: { bg: '2B1220', ink: 'F7EDE4', muted: 'C9AEAE' },
  },
  'sage-calm': {
    name: 'Sage Calm',
    bg: 'FFFFFF', surface: 'F3F7F5', ink: '1F3330', muted: '5F7A74', line: 'D5E3DE',
    accents: ['50808E', '69A297', '84B59F', 'C08552', '9A5B5B', '6A6FA0', 'B3A369'],
    up: '69A297', down: '9A5B5B', warn: 'C08552',
    dark: { bg: '1B2B28', ink: 'EFF5F3', muted: 'A8BDB7' },
  },
  'cherry-bold': {
    name: 'Cherry Bold',
    bg: 'FFFFFF', surface: 'FDF3F3', ink: '2F1B22', muted: '77555E', line: 'F0D5D5',
    accents: ['990011', 'C41E3A', '2F3C7E', 'E0A458', '3E7C59', '8A4FA0', 'B5651D'],
    up: '3E7C59', down: '990011', warn: 'E0A458',
    dark: { bg: '24080D', ink: 'FCEFEF', muted: 'C9A5A5' },
  },
  'charcoal-minimal': {
    name: 'Charcoal Minimal',
    bg: 'FFFFFF', surface: 'F4F4F5', ink: '212121', muted: '666666', line: 'DDDDDD',
    accents: ['36454F', '5B6B78', '2E86AB', 'E4A11B', 'C1443C', '4B8F8C', '7D6B9E'],
    up: '4B8F8C', down: 'C1443C', warn: 'E4A11B',
    dark: { bg: '181A1C', ink: 'F2F2F2', muted: 'A8A8A8' },
  },
};

const DEFAULT_PALETTE = 'teal-exec';

// ---------------------------------------------------------------------------
// 版式栅格（设计空间 = LAYOUT_WIDE 的英寸：13.3333 × 7.5）
// 所有坐标写在这个空间里，再用 S 缩放到目标画布。
// ---------------------------------------------------------------------------
const DESIGN_W_IN = 13.3333;
const DESIGN_H_IN = 7.5;

const GRID = {
  margin: 0.6,
  contentW: DESIGN_W_IN - 1.2,      // 12.1333
  // 页眉：kicker 顶边留 0.32"（≥0.3" 页边距）；标题紧接其下。
  kickerY: 0.32,
  kickerH: 0.28,
  kickerSize: 11,
  titleY: 0.66,
  titleH: 0.88,
  titleSize: 32,
  bodyY: 1.82,
  bodyBottom: 6.62,
  footerY: 6.94,
  footerH: 0.3,
  footerSize: 9,
  gap: 0.33,
  lineHeight: 1.2,
};

// ---------------------------------------------------------------------------
// 文字尺寸估算 —— 与 SKILLs/office-base/geometry.py 同一判据
// （中文/全角 × 字号，西文数字 × 0.6 × 字号；行高 × 1.2）
// ---------------------------------------------------------------------------
const CJK_RE = /[\u2e80-\ufeff\uff00-\uffef\u3000-\u303f]/;

function charWidthEm(ch, fontPt) {
  if (ch === '\t') return fontPt * 2.4;
  return CJK_RE.test(ch) ? fontPt : fontPt * 0.6;
}

function textWidthPt(text, fontPt) {
  let w = 0;
  for (const ch of String(text)) w += charWidthEm(ch, fontPt);
  return w;
}

function wrapLines(text, fontPt, availPt) {
  const s = String(text || '');
  if (!s) return 1;
  if (availPt <= 0) return Math.max(1, [...s].length);
  let lines = 1;
  let cur = 0;
  for (const ch of s) {
    const cw = charWidthEm(ch, fontPt);
    if (cur + cw > availPt && cur > 0) { lines += 1; cur = cw; } else { cur += cw; }
  }
  return lines;
}

/** 估算一组段落在给定框内的排版高度（英寸）。 */
function measureBlock(paragraphs, fontPt, boxWIn) {
  const availPt = boxWIn * 72;
  let lines = 0;
  for (const p of paragraphs) lines += wrapLines(p, fontPt, availPt);
  return { lines, heightIn: (lines * fontPt * GRID.lineHeight) / 72 };
}

/**
 * 自适应字号：从 startPt 往下找，直到内容能装进 boxHIn；到 minPt 仍装不下就返回
 * overflow=true（由调用方决定报错还是记录警告）。
 */
function fitSize(paragraphs, boxWIn, boxHIn, startPt, minPt, lineGapIn = 0) {
  const floor = Math.max(6, minPt);
  let size = Math.max(floor, startPt);
  while (size > floor) {
    const m = measureBlock(paragraphs, size, boxWIn);
    if (m.heightIn + lineGapIn * Math.max(0, paragraphs.length - 1) <= boxHIn + 1e-9) {
      return { size, ...m, overflow: false };
    }
    size -= 1;
  }
  const m = measureBlock(paragraphs, floor, boxWIn);
  return {
    size: floor,
    ...m,
    overflow: m.heightIn + lineGapIn * Math.max(0, paragraphs.length - 1) > boxHIn + 1e-9,
  };
}

// ---------------------------------------------------------------------------
// 色板校验（红线：≥3 个对比强调色）
// ---------------------------------------------------------------------------
const HEX6 = /^[0-9A-Fa-f]{6}$/;

function resolvePalette(spec) {
  const baseName = spec.palette || DEFAULT_PALETTE;
  const base = PALETTES[baseName];
  if (!base) {
    throw new Error(`未知色板 ${JSON.stringify(baseName)}。可用：${Object.keys(PALETTES).join(', ')}`);
  }
  const merged = { ...base, ...(spec.colors || {}) };
  if (spec.colors && spec.colors.dark) merged.dark = { ...base.dark, ...spec.colors.dark };
  return merged;
}

function validatePalette(palette, strict) {
  const problems = [];
  const slots = ['bg', 'surface', 'ink', 'muted', 'line', 'up', 'down', 'warn'];
  for (const k of slots) {
    if (!HEX6.test(String(palette[k] || ''))) {
      problems.push(`colors.${k} 必须是 6 位十六进制（不要 #），收到 ${JSON.stringify(palette[k])}`);
    }
  }
  for (const k of ['bg', 'ink', 'muted']) {
    if (palette.dark && !HEX6.test(String(palette.dark[k] || ''))) {
      problems.push(`colors.dark.${k} 必须是 6 位十六进制，收到 ${JSON.stringify(palette.dark && palette.dark[k])}`);
    }
  }
  if (!Array.isArray(palette.accents) || palette.accents.length < 3) {
    problems.push(`colors.accents 至少要 3 个强调色（评测胜因：多强调色分明），当前 ${(palette.accents || []).length} 个`);
  }
  (palette.accents || []).forEach((c, i) => {
    if (!HEX6.test(String(c))) problems.push(`colors.accents[${i}] 必须是 6 位十六进制，收到 ${JSON.stringify(c)}`);
  });
  if (new Set((palette.accents || []).map((c) => String(c).toUpperCase())).size < 3) {
    problems.push('colors.accents 至少要 3 个互不相同的颜色（去重后不足 3 个）');
  }
  if (problems.length) {
    const err = new Error(`色板校验失败：\n  - ${problems.join('\n  - ')}`);
    err.paletteProblems = problems;
    if (strict) throw err;
    return problems;
  }
  return [];
}

// ---------------------------------------------------------------------------
// 构建器
// ---------------------------------------------------------------------------
class DeckBuilder {
  constructor(spec, opts = {}) {
    this.spec = spec;
    this.opts = opts;
    this.warnings = [];
    this.palette = resolvePalette(spec);
    this.paletteProblems = validatePalette(this.palette, opts.strictPalette);

    this.layout = spec.layout || 'wide';
    if (!['wide', '16x9'].includes(this.layout)) {
      throw new Error(`layout 必须是 "wide"(13.33×7.5) 或 "16x9"(10×5.625)，收到 ${JSON.stringify(this.layout)}`);
    }
    this.deckWIn = this.layout === '16x9' ? 10 : DESIGN_W_IN;
    this.deckHIn = this.layout === '16x9' ? 5.625 : DESIGN_H_IN;
    this.S = this.deckWIn / DESIGN_W_IN;   // 设计空间 → 目标画布的缩放

    // nextclaw-mod: 2026-12-01 默认字体从 Cambria/Arial 改为微软雅黑。
    // 原因：pptxgenjs 的 fontFace 会把 <a:latin>/<a:ea>/<a:cs> 三处写成同一个
    // typeface（实测 slide3.xml：三个 typeface 全是 Cambria）。Cambria 与 Arial
    // **都没有中文字形**，中文会落到系统级回退（不同 Windows / Office / WPS 版本
    // 结果不同），行高也随之变化，可能直接截断。
    // 微软雅黑同时含中文字形与可用的西文字形，是混排场景唯一稳的单选。
    // 上游默认值是纯西文 deck 的取值，spec.fonts 仍可整体覆盖（含覆盖回 Cambria）。
    this.fonts = { head: '微软雅黑', body: '微软雅黑', ...(spec.fonts || {}) };
    this.P = loadPptxgenjs();
    this.pres = new this.P();
    // 4.x 把 ShapeType / ChartType 放在实例的 getter 上（静态属性是 undefined），
    // 提前取出来，避免每个页型都写 this.pres.ShapeType。
    this.ShapeType = this.pres.ShapeType;
    this.ChartType = this.pres.ChartType;
    // pptxgenjs 的 layout 键名是 LAYOUT_16x9（小写 x），写成 LAYOUT_16X9 会抛 UNKNOWN-LAYOUT。
    this.pres.layout = this.layout === '16x9' ? 'LAYOUT_16x9' : 'LAYOUT_WIDE';
    this.pres.theme = { headFontFace: this.fonts.head, bodyFontFace: this.fonts.body };
    const meta = spec.meta || {};
    if (meta.title) this.pres.title = meta.title;
    if (meta.author) this.pres.author = meta.author;
    if (meta.company) this.pres.company = meta.company;
    if (meta.subject) this.pres.subject = meta.subject;
    this.slideNo = 0;
  }

  // -- 单位换算 ---------------------------------------------------------
  // 坐标按 S 等比缩放到目标画布（设计空间 13.3333×7.5 → 16x9 的 10×5.625）。
  u(v) { return v * this.S; }
  // 字号随画布等比缩放（16x9 = wide 的 75%）：这样「设计空间里量出的行数」与
  // 「实际渲染的行数」一致，fitSize 的判定才可信。但设 10pt 硬下限——再小就不可读，
  // 此时宁可让 fitSize 报溢出 warning 提示减字，也不把字压到 8pt 硬塞进去。
  pt(v) { return Math.max(10, Math.round(v * this.S * 10) / 10); }
  // 满幅形状（色条、背景轨）必须贴死画布边：用设计空间的 13.3333" 乘 S 会引入
  // 浮点误差（16x9 下算出 10.000025"，比画布宽 23 EMU），PowerPoint 虽看不见，
  // 但几何门禁会判「越界」。满幅一律取实际画布尺寸。
  fullW() { return this.deckWIn; }
  fullH() { return this.deckHIn; }

  accent(i) {
    const a = this.palette.accents;
    return a[i % a.length];
  }

  /**
   * 跨度优先的强调色分发。
   *
   * accents 数组通常把同色系的深浅排在相邻位（teal 0F766E / 0D9488 挨着），
   * 按 0,1,2 顺序取色会让并列的编号、卡片看起来几乎同色 —— 评测里「多强调色
   * 分明」正是靠对比拉开。这里按 0,3,5,2,4,1 的顺序取，保证相邻两项在色相上
   * 尽量远；数组短于 6 个时退化为顺序取，不会越界。
   */
  accentSpread(i) {
    const a = this.palette.accents || [];
    if (!a.length) return this.palette.ink;
    const ORDER = [0, 3, 5, 2, 4, 1];
    const MAX = Math.min(ORDER.length, a.length);
    return a[ORDER[i % MAX] % a.length];
  }

  // -- 公共元件 ---------------------------------------------------------
  /** 每页统一页眉：kicker + title。返回 title 底部 y（设计单位）。 */
  addHead(slide, { kicker, title, onDark = false, titleSize = GRID.titleSize }) {
    const ink = onDark ? this.palette.dark.ink : this.palette.ink;
    let y = GRID.titleY;
    if (kicker) {
      // kickerY 已经换成画布英寸，不能再过一次 u()（那会二次缩放）。
      // 上边距取「缩放后」与「0.32"」的较大者：16x9 下 0.32×0.75=0.24" 会跌破
      // 0.3" 页边距（qa_deck.py 的 G1 会报），字贴顶边也难看。
      const kickerY = Math.max(this.u(GRID.kickerY), GRID.kickerY);
      slide.addText(String(kicker).toUpperCase(), {
        x: this.u(GRID.margin), y: kickerY,
        w: this.u(GRID.contentW), h: this.u(GRID.kickerH),
        fontSize: this.pt(GRID.kickerSize), bold: true, color: this.accent(0),
        charSpacing: 1.2, margin: 0, isTextBox: true,
        objectName: 'kicker', valign: 'middle',
      });
      y = (kickerY / this.S) + GRID.kickerH + 0.06;   // 换回设计单位给标题定位
    }
    const titleW = GRID.contentW;
    // 标题框高度固定，避免与正文抢空间；溢出由 fitSize 报 warning
    const fitted = fitSize([title || ''], titleW, GRID.titleH, titleSize, 20);
    // 折行时把框高按实际行数放大，再让正文起点跟着下移 —— 否则第 2 行会溢出标题框，
    // 与正文撞在一起（p6 的 QA 曾报过这类串行）。
    const lines = Math.max(1, fitted.lines || 1);
    const boxH = Math.min(GRID.titleH, (fitted.size * GRID.lineHeight * lines) / 72 + 0.06);
    slide.addText(String(title || ''), {
      x: this.u(GRID.margin), y: this.u(y),
      w: this.u(titleW), h: this.u(boxH),
      fontSize: this.pt(fitted.size), bold: true, color: ink,
      fontFace: this.fonts.head, margin: 0, isTextBox: true, valign: 'top',
      objectName: 'slide-title', wrap: true,
    });
    if (fitted.overflow) {
      this.warnings.push(`第 ${this.slideNo} 页标题在最小字号 ${this.pt(20)}pt 下仍偏长，请缩短：${String(title).slice(0, 40)}`);
    }
    return y + boxH;
  }

  /** 页脚：页码 + 可选署名。 */
  addFooter(slide, onDark = false) {
    const color = onDark ? this.palette.dark.muted : this.palette.muted;
    const meta = this.spec.meta || {};
    if (meta.footer) {
      const f = fitSize([String(meta.footer)], GRID.contentW - 1.2, GRID.footerH, GRID.footerSize, 7);
      slide.addText(String(meta.footer), {
        x: this.u(GRID.margin), y: this.u(GRID.footerY),
        w: this.u(GRID.contentW - 1.2), h: this.u(GRID.footerH),
        fontSize: this.pt(f.size), color, margin: 0, isTextBox: true,
        valign: 'middle', objectName: 'footer-text',
      });
    }
    slide.addText(String(this.slideNo), {
      x: this.u(DESIGN_W_IN - GRID.margin - 0.8), y: this.u(GRID.footerY),
      w: this.u(0.8), h: this.u(GRID.footerH),
      fontSize: this.pt(GRID.footerSize), color, align: 'right', margin: 0,
      isTextBox: true, valign: 'middle', objectName: 'page-number',
    });
  }

  /** 带「标题 + 正文」的普通文字块，自动缩字号。 */
  addTextBlock(slide, paragraphs, box, opts = {}) {
    const {
      startSize = 16, minSize = 11, color = this.palette.ink, bold = false,
      bullets = false, lineGap = 0.12, objectName = 'text', valign = 'top',
      fontFace = this.fonts.body, accentFirst = false,
    } = opts;
    const fitted = fitSize(paragraphs, box.w, box.h, startSize, minSize, lineGap);
    if (fitted.overflow) {
      this.warnings.push(`第 ${this.slideNo} 页 ${objectName} 在 ${this.pt(minSize)}pt 下仍溢出，请减字或加高容器`);
    }
    const runs = paragraphs.map((text, i) => ({
      text: String(text),
      options: {
        fontSize: this.pt(fitted.size),
        color: accentFirst && i === 0 ? this.accent(0) : color,
        bold: bold || (accentFirst && i === 0),
        fontFace,
        breakLine: i < paragraphs.length - 1,
        ...(bullets ? { bullet: { indent: 14 } } : {}),
        ...(lineGap ? { paraSpaceAfter: Math.round(this.pt(lineGap * 72)) } : {}),
      },
    }));
    slide.addText(runs, {
      x: this.u(box.x), y: this.u(box.y), w: this.u(box.w), h: this.u(box.h),
      margin: 0, isTextBox: true, valign, objectName, wrap: true,
    });
    return fitted;
  }

  // -- 页型：封面 --------------------------------------------------------
  addCover(slide, s) {
    const dark = this.palette.dark;
    slide.background = { color: dark.bg };
    slide.addShape(this.ShapeType.rect, {
      x: this.u(0), y: this.u(0), w: this.u(0.22), h: this.fullH(),
      fill: { color: this.accent(0) }, line: { width: 0 }, objectName: 'cover-rail',
    });
    const x = GRID.margin + 0.35;
    const w = GRID.contentW - 0.7;
    if (s.kicker) {
      slide.addText(String(s.kicker).toUpperCase(), {
        x: this.u(x), y: this.u(1.72), w: this.u(w), h: this.u(0.32),
        fontSize: this.pt(12), bold: true, color: this.accent(1),
        charSpacing: 1.4, margin: 0, isTextBox: true, valign: 'middle',
        objectName: 'cover-kicker',
      });
    }
    const titleFit = fitSize([s.title || ''], w, 2.1, 44, 26);
    if (titleFit.overflow) this.warnings.push(`封面标题过长：${String(s.title).slice(0, 40)}`);
    slide.addText(String(s.title || ''), {
      x: this.u(x), y: this.u(2.16), w: this.u(w), h: this.u(2.1),
      fontSize: this.pt(titleFit.size), bold: true, color: dark.ink,
      fontFace: this.fonts.head, margin: 0, isTextBox: true, valign: 'top',
      objectName: 'cover-title', wrap: true,
    });
    if (s.subtitle) {
      const subFit = fitSize([String(s.subtitle)], w, 1.1, 17, 12);
      slide.addText(String(s.subtitle), {
        x: this.u(x), y: this.u(4.42), w: this.u(w), h: this.u(1.1),
        fontSize: this.pt(subFit.size), color: dark.muted, margin: 0,
        isTextBox: true, valign: 'top', objectName: 'cover-subtitle', wrap: true,
      });
    }
    if (s.meta) {
      slide.addText(String(s.meta), {
        x: this.u(x), y: this.u(6.42), w: this.u(w), h: this.u(0.36),
        fontSize: this.pt(11), color: dark.muted, margin: 0,
        isTextBox: true, valign: 'middle', objectName: 'cover-meta',
      });
    }
  }

  // -- 页型：目录 --------------------------------------------------------
  addToc(slide, s) {
    const top = this.addHead(slide, { kicker: s.kicker || 'CONTENTS', title: s.title || '目录' });
    const items = (s.items || []).slice(0, 6);
    const startY = Math.max(top + 0.34, 2.0);
    const availH = GRID.bodyBottom - startY;
    // 行高随条目数自适应：条目少时铺开填满版心，避免底部大片空白；
    // 上限 1.05" 防止条目过少时行距夸张。
    const rowH = items.length ? Math.min(availH / items.length, 1.05) : 0.78;
    items.forEach((item, i) => {
      const y = startY + i * rowH;
      const num = String(i + 1).padStart(2, '0');
      slide.addText(num, {
        x: this.u(GRID.margin), y: this.u(y), w: this.u(0.86), h: this.u(0.5),
        fontSize: this.pt(24), bold: true, color: this.accentSpread(i), fontFace: this.fonts.head,
        margin: 0, isTextBox: true, valign: 'middle', objectName: `toc-num-${i + 1}`,
      });
      const label = typeof item === 'string' ? item : item.title;
      const desc = typeof item === 'string' ? '' : (item.desc || '');
      const textX = GRID.margin + 1.0;
      const textW = GRID.contentW * 0.62;   // 目录文字限宽，右侧留白呼吸
      // 标题占 0.36"，说明从标题下沿 +0.04" 起，避免两个文本框 bbox 相交
      const titleH = 0.36;
      const fitLabel = fitSize([label], textW, titleH, 18, 12);
      slide.addText(String(label), {
        x: this.u(textX), y: this.u(y), w: this.u(textW), h: this.u(titleH),
        fontSize: this.pt(fitLabel.size), bold: true, color: this.palette.ink,
        margin: 0, isTextBox: true, valign: 'middle', objectName: `toc-title-${i + 1}`,
      });
      if (desc) {
        const descY = y + titleH + 0.04;
        const fitDesc = fitSize([desc], textW, 0.26, 11, 8);
        slide.addText(String(desc), {
          x: this.u(textX), y: this.u(descY), w: this.u(textW), h: this.u(0.26),
          fontSize: this.pt(fitDesc.size), color: this.palette.muted, margin: 0,
          isTextBox: true, valign: 'middle', objectName: `toc-desc-${i + 1}`, wrap: true,
        });
      }
    });
  }

  // -- 页型：图文页 ------------------------------------------------------
  addContent(slide, s) {
    const top = this.addHead(slide, { kicker: s.kicker, title: s.title });
    const bodyY = Math.max(top + 0.3, GRID.bodyY);
    const bodyH = GRID.bodyBottom - bodyY;
    const visual = s.visual || null;
    const hasVisual = Boolean(visual);

    const leftW = hasVisual ? 5.85 : GRID.contentW;
    this.addTextBlock(
      slide,
      (s.bullets || []).map((b) => (typeof b === 'string' ? b : b.text)),
      { x: GRID.margin, y: bodyY, w: leftW, h: bodyH },
      { startSize: s.bodySize || 16, minSize: 11, bullets: true, lineGap: 0.22, objectName: 'body-bullets' }
    );

    if (!hasVisual) return;
    const vx = GRID.margin + leftW + GRID.gap;
    const vw = DESIGN_W_IN - GRID.margin - vx;
    this.addVisual(slide, visual, { x: vx, y: bodyY, w: vw, h: bodyH });
  }

  /** 右栏视觉块：stats（纵向指标）/ cards（2×2 卡片）/ icons（图标行） */
  addVisual(slide, visual, box) {
    const type = visual.type || 'stats';
    const items = visual.items || [];

    if (type === 'stats') {
      const n = Math.min(items.length, 3);
      if (!n) return;
      const gap = 0.24;
      const h = (box.h - gap * (n - 1)) / n;
      for (let i = 0; i < n; i++) {
        const it = items[i];
        const y = box.y + i * (h + gap);
        const value = String(it.value || '');
        const label = String(it.label || '');
        // 语义色优先：涨（+ / 正数）走 up，跌（- / 负数）走 down，warn 显式指定时优先。
        // 没有符号的指标（如「2.86 亿」）才回退到 accents 分类色，保证一页里仍然多色分明。
        const accent = it.tone === 'warn' ? this.palette.warn
          : it.tone === 'up' || /^\s*[+]/.test(value) ? this.palette.up
            : it.tone === 'down' || /^\s*[-−]/.test(value) ? this.palette.down
              : this.accent(i);
        slide.addShape(this.ShapeType.roundRect, {
          x: this.u(box.x), y: this.u(y), w: this.u(box.w), h: this.u(h),
          fill: { color: this.palette.surface },
          line: { color: this.palette.line, width: 0.75 }, rectRadius: 0.06,
          objectName: `stat-card-${i + 1}`,
        });
        slide.addShape(this.ShapeType.rect, {
          x: this.u(box.x), y: this.u(y + 0.12), w: this.u(0.06), h: this.u(h - 0.24),
          fill: { color: accent }, line: { width: 0 }, objectName: `stat-rail-${i + 1}`,
        });
        const textX = box.x + 0.28;
        const textW = box.w - 0.46;
        // 卡片内纵向分两段：上段 value（占 44%），下段 label，中间留 0.06" 空白，
        // 保证两个文本框 bbox 不相交（QA 的 G2 会查这一条）。
        const padTop = h * 0.10;
        const valueH = h * 0.44;
        const labelY = y + padTop + valueH + 0.06;
        const labelH = h - padTop - valueH - 0.06 - h * 0.08;
        const valueFit = fitSize([value], textW, valueH, 30, 14);
        slide.addText(value, {
          x: this.u(textX), y: this.u(y + padTop), w: this.u(textW), h: this.u(valueH),
          fontSize: this.pt(valueFit.size), bold: true, color: accent, fontFace: this.fonts.head,
          margin: 0, isTextBox: true, valign: 'bottom', objectName: `stat-value-${i + 1}`,
        });
        const labelFit = fitSize([label], textW, labelH, 11, 8);
        slide.addText(label, {
          x: this.u(textX), y: this.u(labelY), w: this.u(textW), h: this.u(labelH),
          fontSize: this.pt(labelFit.size), color: this.palette.muted, margin: 0,
          isTextBox: true, valign: 'top', objectName: `stat-label-${i + 1}`, wrap: true,
        });
      }
      return;
    }

    if (type === 'cards') {
      const n = Math.min(items.length, 4);
      const cols = n <= 1 ? 1 : 2;
      const rows = Math.ceil(n / cols);
      const gap = 0.24;
      const cw = (box.w - gap * (cols - 1)) / cols;
      const ch = (box.h - gap * (rows - 1)) / rows;
      for (let i = 0; i < n; i++) {
        const it = items[i];
        const r = Math.floor(i / cols);
        const c = i % cols;
        const x = box.x + c * (cw + gap);
        const y = box.y + r * (ch + gap);
        const accent = this.accentSpread(i);
        slide.addShape(this.ShapeType.roundRect, {
          x: this.u(x), y: this.u(y), w: this.u(cw), h: this.u(ch),
          fill: { color: this.palette.surface },
          line: { color: this.palette.line, width: 0.75 }, rectRadius: 0.08,
          objectName: `card-${i + 1}`,
        });
        const titleTxt = String(it.title || '');
        const bodyTxt = String(it.body || '');
        const innerX = x + 0.22;
        const innerW = cw - 0.44;
        // 标题 / 正文两块文本框几何必须不相交（qa_deck G2 会查这一条）。
        // 旧写法标题 y+0.2 高 ch*0.34、正文 y+0.4ch 起，ch<3.33 时标题底边
        // 越过正文顶边（默认 4.8" 高、2×2 卡 ch=2.28 → 重叠 0.063"），
        // 用只要 cards 就必报 4 条 G2 warning。改为标题定高、正文从其下 0.06" 起。
        const padTop = 0.2;
        const padBottom = 0.16;
        const titleH = Math.max(0.26, Math.min(ch * 0.34, ch - padTop - padBottom - 0.06 - 0.3));
        const bodyY = y + padTop + titleH + 0.06;
        const bodyH = Math.max(0.24, ch - (padTop + titleH + 0.06) - padBottom);
        const titleFit = fitSize([titleTxt], innerW, titleH, 15, 10);
        slide.addText(titleTxt, {
          x: this.u(innerX), y: this.u(y + padTop), w: this.u(innerW), h: this.u(titleH),
          fontSize: this.pt(titleFit.size), bold: true, color: accent, margin: 0,
          isTextBox: true, valign: 'top', objectName: `card-title-${i + 1}`, wrap: true,
        });
        if (bodyTxt) {
          const bodyFit = fitSize([bodyTxt], innerW, bodyH, 11, 8);
          slide.addText(bodyTxt, {
            x: this.u(innerX), y: this.u(bodyY), w: this.u(innerW), h: this.u(bodyH),
            fontSize: this.pt(bodyFit.size), color: this.palette.muted, margin: 0,
            isTextBox: true, valign: 'top', objectName: `card-body-${i + 1}`, wrap: true,
          });
        }
      }
      return;
    }

    // icons：图标行（圆点 + 标题 + 说明）
    const n = Math.min(items.length, 4);
    if (!n) return;
    const rowH = box.h / n;
    for (let i = 0; i < n; i++) {
      const it = items[i];
      const accent = this.accentSpread(i);
      const y = box.y + i * rowH;
      slide.addShape(this.ShapeType.ellipse, {
        x: this.u(box.x), y: this.u(y + 0.1), w: this.u(0.4), h: this.u(0.4),
        fill: { color: accent }, line: { width: 0 }, objectName: `icon-dot-${i + 1}`,
      });
      const tx = box.x + 0.58;
      const tw = box.w - 0.58;
      const label = String(it.title || '');
      slide.addText(label, {
        x: this.u(tx), y: this.u(y + 0.08), w: this.u(tw), h: this.u(0.32),
        fontSize: this.pt(13), bold: true, color: this.palette.ink, margin: 0,
        isTextBox: true, valign: 'middle', objectName: `icon-title-${i + 1}`, wrap: true,
      });
      if (it.body) {
        slide.addText(String(it.body), {
          x: this.u(tx), y: this.u(y + 0.4), w: this.u(tw), h: this.u(Math.max(rowH - 0.46, 0.1)),
          fontSize: this.pt(10), color: this.palette.muted, margin: 0,
          isTextBox: true, valign: 'top', objectName: `icon-desc-${i + 1}`, wrap: true,
        });
      }
    }
  }

  // -- 页型：图表页 ------------------------------------------------------
  addChart(slide, s) {
    const top = this.addHead(slide, { kicker: s.kicker, title: s.title });
    const bodyY = Math.max(top + 0.3, GRID.bodyY);
    const bodyH = GRID.bodyBottom - bodyY;
    const chart = s.chart || {};
    const hasTakeaway = Boolean(s.takeaway);

    const chartW = hasTakeaway ? 7.9 : GRID.contentW;
    const chartType = this.ChartType[chart.type || 'bar'] || this.ChartType.bar;
    const series = (chart.series || []).map((ser) => ({
      name: String(ser.name || ''),
      labels: (chart.labels || []).map(String),
      values: (ser.values || []).map(Number),
    }));
    if (!series.length) throw new Error('chart 页缺少 chart.series');

    const multi = series.length > 1;
    const chartColors = multi
      ? series.map((_, i) => this.accent(i))
      : (chart.labels || []).map((_, i) => this.accent(i));

    slide.addChart(chartType, series, {
      x: this.u(GRID.margin), y: this.u(bodyY),
      w: this.u(chartW), h: this.u(bodyH),
      chartColors,
      showTitle: false,
      showLegend: multi,
      legendPos: 'b',
      legendColor: this.palette.muted,
      legendFontFace: '+mn-lt',
      legendFontSize: this.pt(10),
      showValue: true,
      dataLabelPosition: chart.type === 'line' ? 't' : 'outEnd',
      dataLabelColor: this.palette.ink,
      dataLabelFontFace: '+mn-lt',
      dataLabelFontSize: this.pt(9),
      catAxisLabelColor: this.palette.muted,
      catAxisLabelFontFace: '+mn-lt',
      catAxisLabelFontSize: this.pt(10),
      valAxisLabelColor: this.palette.muted,
      valAxisLabelFontFace: '+mn-lt',
      valAxisLabelFontSize: this.pt(10),
      valGridLine: { color: this.palette.line, size: 0.75 },
      catGridLine: { style: 'none' },
      valAxisLineColor: this.palette.line,
      catAxisLineColor: this.palette.line,
      barGapWidthPct: 60,
      objectName: 'chart-main',
    });

    if (hasTakeaway) {
      const px = GRID.margin + chartW + 0.3;
      const pw = DESIGN_W_IN - GRID.margin - px;
      slide.addShape(this.ShapeType.roundRect, {
        x: this.u(px), y: this.u(bodyY), w: this.u(pw), h: this.u(bodyH),
        fill: { color: this.palette.surface }, line: { color: this.palette.line, width: 0.75 },
        rectRadius: 0.08, objectName: 'takeaway-panel',
      });
      const innerX = px + 0.26;
      const innerW = pw - 0.52;
      slide.addText(String(s.takeawayLabel || '关键结论'), {
        x: this.u(innerX), y: this.u(bodyY + 0.28), w: this.u(innerW), h: this.u(0.32),
        fontSize: this.pt(11), bold: true, color: this.accent(1), charSpacing: 1,
        margin: 0, isTextBox: true, valign: 'middle', objectName: 'takeaway-label',
      });
      const points = Array.isArray(s.takeaway) ? s.takeaway.map(String) : [String(s.takeaway)];
      this.addTextBlock(slide, points, {
        x: innerX, y: bodyY + 0.72, w: innerW, h: bodyH - 0.96,
      }, {
        startSize: 13, minSize: 9, bullets: true, lineGap: 0.18,
        color: this.palette.ink, objectName: 'takeaway-body',
      });
    }
  }

  // -- 页型：表格页 ------------------------------------------------------
  addTable(slide, s) {
    const top = this.addHead(slide, { kicker: s.kicker, title: s.title });
    const bodyY = Math.max(top + 0.3, GRID.bodyY);
    const bodyH = GRID.bodyBottom - bodyY;
    const headers = (s.headers || []).map(String);
    const rows = (s.rows || []).map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]));
    if (!headers.length) throw new Error('table 页缺少 headers');
    const colCount = headers.length;
    const rowCount = rows.length + 1;
    const rowH = Math.min(0.46, bodyH / rowCount);

    const head = headers.map((h) => ({
      text: h,
      options: {
        bold: true, color: 'FFFFFF', fill: { color: this.accent(0) },
        fontSize: this.pt(12), fontFace: this.fonts.body, align: 'left', valign: 'middle',
      },
    }));
    const body = rows.map((r, ri) => r.map((cell, ci) => ({
      text: String(cell),
      options: {
        fontSize: this.pt(11),
        color: this.palette.ink,
        fill: { color: ri % 2 === 0 ? this.palette.bg : this.palette.surface },
        bold: ci === 0,
        fontFace: this.fonts.body, align: 'left', valign: 'middle',
      },
    })));

    slide.addTable([head, ...body], {
      x: this.u(GRID.margin), y: this.u(bodyY), w: this.u(GRID.contentW),
      colW: Array(colCount).fill(this.u(GRID.contentW) / colCount),
      rowH: this.u(rowH),
      border: { type: 'solid', color: this.palette.line, pt: 0.5 },
      autoPage: false,
      objectName: 'table-main',
    });
  }

  // -- 页型：对比页 ------------------------------------------------------
  addCompare(slide, s) {
    const top = this.addHead(slide, { kicker: s.kicker, title: s.title });
    const bodyY = Math.max(top + 0.3, GRID.bodyY);
    const bodyH = GRID.bodyBottom - bodyY;
    const gap = 0.32;
    const cw = (GRID.contentW - gap) / 2;
    // 语义色由 spec 决定，不硬编码左右。「看得见的好」在左边，但它是 up；
    // 「藏着的隐忧」在右边，它是 down —— 先前按位置写死 down/up 把语义用反了。
    const sides = [
      {
        data: s.left || {},
        x: GRID.margin,
        accent: (s.left && s.left.tone === 'down') ? this.palette.down
          : (s.left && s.left.tone === 'up') ? this.palette.up
            : this.palette.down,
      },
      {
        data: s.right || {},
        x: GRID.margin + cw + gap,
        accent: (s.right && s.right.tone === 'down') ? this.palette.down
          : (s.right && s.right.tone === 'up') ? this.palette.up
            : this.palette.up,
      },
    ];
    sides.forEach((side, i) => {
      const { data, x, accent } = side;
      slide.addShape(this.ShapeType.roundRect, {
        x: this.u(x), y: this.u(bodyY), w: this.u(cw), h: this.u(bodyH),
        fill: { color: this.palette.surface }, line: { color: this.palette.line, width: 0.75 },
        rectRadius: 0.08, objectName: `compare-panel-${i + 1}`,
      });
      slide.addText(String(data.title || ''), {
        x: this.u(x + 0.28), y: this.u(bodyY + 0.26), w: this.u(cw - 0.56), h: this.u(0.44),
        fontSize: this.pt(17), bold: true, color: accent, fontFace: this.fonts.head,
        margin: 0, isTextBox: true, valign: 'middle', objectName: `compare-title-${i + 1}`, wrap: true,
      });
      const items = (data.items || []).map(String);
      if (items.length) {
        this.addTextBlock(slide, items, {
          x: x + 0.28, y: bodyY + 0.84, w: cw - 0.56, h: bodyH - 1.05,
        }, {
          startSize: 13, minSize: 9, bullets: true, lineGap: 0.16,
          color: this.palette.ink, objectName: `compare-body-${i + 1}`,
        });
      }
    });
  }

  // -- 页型：结论页 ------------------------------------------------------
  addConclusion(slide, s) {
    const dark = this.palette.dark;
    slide.background = { color: dark.bg };
    slide.addShape(this.ShapeType.rect, {
      x: this.u(0), y: this.u(0), w: this.fullW(), h: this.u(0.14),
      fill: { color: this.accent(0) }, line: { width: 0 }, objectName: 'conclusion-rule',
    });
    if (s.kicker) {
      slide.addText(String(s.kicker).toUpperCase(), {
        x: this.u(GRID.margin), y: this.u(0.66), w: this.u(GRID.contentW), h: this.u(0.3),
        fontSize: this.pt(11), bold: true, color: this.accent(1), charSpacing: 1.2,
        margin: 0, isTextBox: true, valign: 'middle', objectName: 'conclusion-kicker',
      });
    }
    const titleFit = fitSize([s.title || ''], GRID.contentW, 1.5, 34, 20);
    if (titleFit.overflow) this.warnings.push(`结论页标题过长：${String(s.title).slice(0, 40)}`);
    // 标题按估算行数给足高度：折行时 ym 必须跟着往下走，否则第 2 行会压到要点区。
    // 折成 2 行时上限 0.9"（34pt × 1.2 × 2 ≈ 1.13"，先按 fitSize 的实际字号算）。
    const titleLines = Math.max(1, titleFit.lines || 1);
    const titleBoxH = Math.min(1.5, (titleFit.size * 1.2 * titleLines) / 72 + 0.08);
    if (titleLines > 2) {
      this.warnings.push(`结论页标题折成 ${titleLines} 行，建议缩短到 2 行以内`);
    }
    slide.addText(String(s.title || ''), {
      x: this.u(GRID.margin), y: this.u(1.02), w: this.u(GRID.contentW), h: this.u(titleBoxH),
      fontSize: this.pt(titleFit.size), bold: true, color: dark.ink,
      fontFace: this.fonts.head, margin: 0, isTextBox: true, valign: 'top',
      objectName: 'conclusion-title', wrap: true,
    });
    // 要点区起点跟随标题实际高度；终点必须给 CTA 让位（CTA 在 6.24"，高 0.40"，
    // 两者之间至少留 0.16"），否则三条要点一拉高就压到 CTA 上。
    const ctaY = 6.24;
    const ctaH = 0.40;
    const pointsTop = Math.max(1.02 + titleBoxH + 0.42, 2.6);
    const pointsBottom = s.cta ? ctaY - 0.18 : GRID.bodyBottom;
    const points = (s.points || []).map(String);
    if (points.length) {
      const n = Math.min(points.length, 3);
      const gap = 0.3;
      const cw = (GRID.contentW - gap * (n - 1)) / n;
      const numH = 0.56;
      const textGap = 0.10;
      // 先量出这一组「编号 + 正文」的自然高度，再在标题与 CTA 之间垂直居中，
      // 避免要点贴在标题下、下面空一大片（渲染图里最显眼的版面失衡）。
      let natTextH = 0;
      const fits = points.slice(0, n).map((t) => {
        const f = fitSize([t], cw, pointsBottom - pointsTop - numH - textGap, 14, 9);
        natTextH = Math.max(natTextH, (f.size * 1.2 * Math.max(1, f.lines)) / 72);
        return f;
      });
      const blockH = numH + textGap + natTextH;
      const slack = pointsBottom - pointsTop - blockH;
      const y = pointsTop + Math.max(0, slack) * 0.42;
      const ch = natTextH + 0.06;
      for (let i = 0; i < n; i++) {
        const x = GRID.margin + i * (cw + gap);
        const accent = this.accentSpread(i);
        slide.addText(String(i + 1).padStart(2, '0'), {
          x: this.u(x), y: this.u(y), w: this.u(cw), h: this.u(numH),
          fontSize: this.pt(26), bold: true, color: accent, fontFace: this.fonts.head,
          margin: 0, isTextBox: true, valign: 'middle', objectName: `conclusion-num-${i + 1}`,
        });
        const fit = fits[i];
        if (fit.overflow) this.warnings.push(`结论页第 ${i + 1} 条过长`);
        slide.addText(points[i], {
          x: this.u(x), y: this.u(y + numH + textGap), w: this.u(cw), h: this.u(ch),
          fontSize: this.pt(fit.size), color: dark.ink, margin: 0,
          isTextBox: true, valign: 'top', objectName: `conclusion-point-${i + 1}`, wrap: true,
        });
      }
    }
    if (s.cta) {
      slide.addText(String(s.cta), {
        x: this.u(GRID.margin), y: this.u(ctaY), w: this.u(GRID.contentW), h: this.u(ctaH),
        fontSize: this.pt(13), bold: true, color: this.accent(1), margin: 0,
        isTextBox: true, valign: 'middle', objectName: 'conclusion-cta', wrap: true,
      });
    }
  }

  // -- 主流程 ------------------------------------------------------------
  build() {
    const slides = this.spec.slides || [];
    if (!slides.length) throw new Error('spec.slides 为空，没有可生成的页面');

    const handlers = {
      cover: (slide, s) => this.addCover(slide, s),
      toc: (slide, s) => { this.addToc(slide, s); },
      content: (slide, s) => { this.addContent(slide, s); },
      chart: (slide, s) => { this.addChart(slide, s); },
      table: (slide, s) => { this.addTable(slide, s); },
      compare: (slide, s) => { this.addCompare(slide, s); },
      conclusion: (slide, s) => { this.addConclusion(slide, s); },
    };

    for (const s of slides) {
      const type = s.type || 'content';
      const handler = handlers[type];
      if (!handler) {
        throw new Error(`未知页型 ${JSON.stringify(type)}。可用：${Object.keys(handlers).join(', ')}`);
      }
      this.slideNo += 1;
      const slide = this.pres.addSlide();
      handler(slide, s);
      if (s.notes) slide.addNotes(String(s.notes));
    }
    return this;
  }

  async write(outPath) {
    await this.pres.writeFile({ fileName: outPath });
    // 主题写回（pptxgenjs 不写主题配色，只能生成后补）。
    // nextclaw-mod: 2026-12-01 除配色外强制写回字体方案（D6b r4 残留）：pres.theme 只写
    // theme1.xml 的 <a:latin>，<a:ea> 为空、script="Hans" 仍是「等线 Light / 等线」。
    // run 全显式雅黑时暂无影响，但图表 +mn-lt 继承、模板编辑、换机器缺字体时会按 Hans
    // 映射漂到等线。这里把 major/minor 的 latin+ea+Hans 一起设为 fonts.head/body + Arial
    // 配对（signatures/general-deck.json fonts.* 同源）。--no-theme / spec.theme:false 关闭。
    if (this.spec.theme !== false && !this.opts.noTheme) {
      try {
        const { applyTheme } = require(path.join(__dirname, 'apply_theme.js'));
        await applyTheme(outPath, {
          name: String(this.palette.name || 'Deck'),
          colors: {
            dk1: this.palette.ink, lt1: 'FFFFFF',
            dk2: this.palette.ink, lt2: this.palette.surface,
            accent1: this.palette.accents[0], accent2: this.palette.accents[1],
            accent3: this.palette.accents[2], accent4: this.palette.accents[3],
            accent5: this.palette.accents[4] || this.palette.accents[0],
            accent6: this.palette.accents[5] || this.palette.accents[1],
            hlink: this.palette.accents[2], folHlink: this.palette.muted,
          },
          fonts: {
            head: this.fonts.head, body: this.fonts.body,
            headLatin: this.fonts.headLatin || 'Arial',
            bodyLatin: this.fonts.bodyLatin || 'Arial',
          },
        });
      } catch (err) {
        this.warnings.push(`主题未写回（${err.message}）—— deck 仍可用，但 scheme 色会退回 Office 默认色、中文主题回退仍是等线。`);
      }
    }
    return this;
  }

  report() {
    return {
      layout: this.layout,
      canvas_in: { w: this.deckWIn, h: this.deckHIn },
      palette: this.palette.name,
      accents: this.palette.accents,
      slides: this.slideNo,
      warnings: this.warnings,
      palette_problems: this.paletteProblems,
    };
  }
}

// ---------------------------------------------------------------------------
// 示例 spec
// ---------------------------------------------------------------------------
function exampleSpec() {
  return {
    layout: 'wide',
    meta: {
      title: '华东区零售增长复盘',
      author: '数据策略组',
      company: 'Northwind Analytics',
      subject: '2026 Q3 增长复盘与下一步动作',
      footer: 'Northwind Analytics · 内部资料',
    },
    palette: 'teal-exec',
    // nextclaw-mod: 2026-12-01 示例随默认值改为微软雅黑，避免示例误导成纯西文字体。
    fonts: { head: '微软雅黑', body: '微软雅黑' },
    slides: [
      {
        type: 'cover',
        kicker: '2026 Q3 复盘',
        title: '华东区零售增长复盘',
        subtitle: '客流回升带动成交，但高价值客群正在流失 —— 下一步要在留存上补课。',
        meta: '汇报人：数据策略组 · 2026 年 11 月',
        notes: '开场先给结论：增长来自客流，风险来自留存。',
      },
      {
        type: 'toc',
        kicker: 'CONTENTS',
        title: '本次复盘的四条主线',
        items: [
          { title: '整体表现', desc: '营收、客流、客单价三条曲线' },
          { title: '渠道拆解', desc: '线上与门店的贡献变化' },
          { title: '客群结构', desc: '高价值客群的流失信号' },
          { title: '下一步动作', desc: '三个季度的落地节奏' },
        ],
      },
      {
        type: 'content',
        kicker: '整体表现',
        title: '营收同比增长 12.4%，主要由客流驱动',
        bullets: [
          '季度营收 2.86 亿元，同比增长 12.4%，环比增长 4.1%',
          '到店客流同比 +18.7%，是增长的第一驱动力',
          '客单价同比 -5.3%，说明增长更多来自「量」而非「质」',
          '线上渠道占比提升到 31%，但复购率低于门店 9 个百分点',
        ],
        visual: {
          type: 'stats',
          items: [
            { value: '2.86 亿', label: '季度营收（同比 +12.4%）' },
            { value: '+18.7%', label: '到店客流同比' },
            { value: '-5.3%', label: '客单价同比（预警）' },
          ],
        },
      },
      {
        type: 'chart',
        kicker: '渠道拆解',
        title: '门店仍是主战场，线上增速更快但基数小',
        chart: {
          type: 'bar',
          labels: ['Q1', 'Q2', 'Q3'],
          series: [
            { name: '门店', values: [118, 124, 131] },
            { name: '线上', values: [52, 61, 74] },
          ],
        },
        takeaway: [
          '门店贡献稳定增长，Q3 环比 +5.6%',
          '线上环比 +21.3%，但绝对贡献仍不足门店的 60%',
          '建议：把线上增长的运营动作复制到门店私域',
        ],
      },
      {
        type: 'table',
        kicker: '客群结构',
        title: '高价值客群（年消费 ≥ 2 万）连续两个季度净流出',
        headers: ['客群', 'Q1 人数', 'Q3 人数', '变化', '留存率'],
        rows: [
          ['高价值', '18,420', '16,930', '-8.1%', '72.4%'],
          ['中价值', '62,150', '64,880', '+4.4%', '81.2%'],
          ['价格敏感', '103,470', '110,260', '+6.6%', '76.8%'],
        ],
      },
      {
        type: 'compare',
        kicker: '诊断',
        title: '增长的质量问题：量升价跌，高价值客群在流失',
        left: {
          title: '看得见的好',
          tone: 'up',
          items: [
            '客流 +18.7%，门店动销明显改善',
            '线上增速 +21.3%，新客获取效率提升',
            '整体营收 +12.4%，超额完成季度目标',
          ],
        },
        right: {
          title: '藏着的隐忧',
          tone: 'down',
          items: [
            '客单价 -5.3%，折扣依赖在加深',
            '高价值客群净流出 8.1%，留存率跌到 72.4%',
            '增长结构向价格敏感客群倾斜，毛利承压',
          ],
        },
      },
      {
        type: 'conclusion',
        kicker: '下一步',
        title: '增长质量问题：先补留存，再谈拉新',
        points: [
          'Q4：上线高价值客群专属权益，止住净流出',
          'Q1：门店私域复刻线上的分层运营动作',
          'Q2：把客单价拉回同比持平，验证增长质量',
        ],
        cta: '下周一同市场部对齐权益方案与预算。',
        notes: '收口时强调：这不是增长问题，是增长质量问题。',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function usage(code = 0) {
  const text = `build_template.js — 参数化 structured deck 构建器

用法：
  node build_template.js <spec.json> -o <deck.pptx>
  node build_template.js - -o <deck.pptx> < spec.json
  node build_template.js --example            # 打印示例 spec
  node build_template.js --palettes           # 列出内置色板

选项：
  -o, --out <path>      输出 .pptx 路径（必填，除非 --example/--palettes）
  --strict-palette      色板不合规（强调色 <3 或非法 hex）时直接报错
  --no-theme            跳过收尾的主题写回（配色 + 字体方案），调试用；默认写回
  --json                把构建报告以 JSON 打到 stdout
  -h, --help            显示本帮助

页型：cover / toc / content / chart / table / compare / conclusion
`;
  process.stdout.write(text);
  process.exit(code);
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) usage(0);
  if (args.includes('--example')) {
    process.stdout.write(`${JSON.stringify(exampleSpec(), null, 2)}\n`);
    return 0;
  }
  if (args.includes('--palettes')) {
    for (const [key, p] of Object.entries(PALETTES)) {
      process.stdout.write(`${key.padEnd(18)} ${p.name.padEnd(20)} accents: ${p.accents.join(' ')}\n`);
    }
    return 0;
  }

  let specPath = null;
  let outPath = null;
  let strictPalette = false;
  let jsonReport = false;
  let noTheme = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out') { outPath = args[++i]; continue; }
    if (a === '--strict-palette') { strictPalette = true; continue; }
    if (a === '--no-theme') { noTheme = true; continue; }
    if (a === '--json') { jsonReport = true; continue; }
    if (a.startsWith('-') && a !== '-') { process.stderr.write(`Error: 未知选项 ${a}\n`); return 2; }
    if (specPath === null) { specPath = a; continue; }
    process.stderr.write(`Error: 多余的参数 ${a}\n`);
    return 2;
  }

  if (!specPath) { process.stderr.write('Error: 缺少 spec 路径（或 --example / --palettes）\n'); return 2; }
  if (!outPath) { process.stderr.write('Error: 缺少 -o <deck.pptx>\n'); return 2; }

  let raw;
  try {
    raw = specPath === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(specPath, 'utf8');
  } catch (err) {
    process.stderr.write(`Error: 无法读取 spec ${specPath}: ${err.message}\n`);
    return 2;
  }
  let spec;
  try {
    spec = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`Error: spec 不是合法 JSON: ${err.message}\n`);
    return 2;
  }

  const outAbs = path.resolve(outPath);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });

  let builder;
  try {
    builder = new DeckBuilder(spec, { strictPalette, noTheme });
    builder.build();
    await builder.write(outAbs);
  } catch (err) {
    process.stderr.write(`Error: 构建失败：${err.message}\n`);
    return 1;
  }

  const report = builder.report();
  if (jsonReport) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`已生成 ${outAbs}\n`);
    process.stdout.write(`  画布 ${report.canvas_in.w}" × ${report.canvas_in.h}"（${report.layout}）\n`);
    process.stdout.write(`  色板 ${report.palette}：${report.accents.length} 个强调色 ${report.accents.join(' ')}\n`);
    process.stdout.write(`  ${report.slides} 页\n`);
    for (const w of report.warnings) process.stdout.write(`  ! ${w}\n`);
    for (const p of report.palette_problems) process.stdout.write(`  ! 色板: ${p}\n`);
  }
  return report.palette_problems.length && strictPalette ? 1 : 0;
}

module.exports = {
  PALETTES, DEFAULT_PALETTE, GRID, DESIGN_W_IN, DESIGN_H_IN,
  DeckBuilder, exampleSpec,
  textWidthPt, wrapLines, measureBlock, fitSize, resolvePalette, validatePalette,
};

if (require.main === module) {
  main(process.argv).then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write(`Error: ${err && err.stack ? err.stack : err}\n`); process.exitCode = 1; },
  );
}
