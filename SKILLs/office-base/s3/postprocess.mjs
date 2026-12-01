/**
 * postprocess.mjs — html-to-docx 输出后处理：页号域注入。
 *
 * 背景（实测事实）：
 *   @turbodocx/html-to-docx 只把 {PAGE} 当普通文本写进页脚；pageNumber:true 时
 *   它另在页脚末尾追加一个「空的」fldSimple PAGE（无结果 run，Word 里显示为空）。
 *   {TOTAL_PAGES} 完全没有实现。
 *   因此本模块接管：关闭 pageNumber，自行把 {PAGE} / {TOTAL_PAGES} 文本占位符
 *   替换成真正的 fldSimple 域（PAGE / NUMPAGES），并保留一个占位结果 run。
 *
 * JSZip 陷阱（实测踩过）：
 *   zip.remove("word/") 会递归删掉整个目录内容。改包一律「新建 zip 只搬条目」，
 *   绝不对已有 zip 调 remove。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * 依赖解析：优先 ESM 直连，失败则按 NODE_PATH / 给定目录逐个用 CJS require 解析。
 * （ESM 的 import 不支持 NODE_PATH，测试时靠这个兜住。）
 * @param {string} name 包名
 * @param {string[]} [extraDirs] 额外 node_modules 候选目录
 */
export async function resolveDependency(name, extraDirs = []) {
  try {
    return await import(name);
  } catch {
    /* 落到 CJS 解析 */
  }
  const { createRequire } = await import('node:module');
  const dirs = [
    ...extraDirs,
    ...(process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean),
    process.env.S3_MODULE_DIR,
    // nextclaw-mod 2026-11-27：技能自带 node_modules（构建期 installSkillDependencies 装的）。
    // office-base 此前没有 package.json，两个依赖只存在于仓库根，客户端执行 cwd 是用户
    // 工作目录，永远解析不到 → convert.mjs 必然 MODULE_NOT_FOUND。这是 S3 被绕过的物理根因。
    path.resolve(HERE, '..'),          // SKILLs/office-base
    path.resolve(HERE, '../..'),       // SKILLs（技能根，兼容扁平部署）
    // 该变量里的每一项已经是 node_modules 目录本身，取父目录才能作 require 基准。
    ...(process.env.LOBSTERAI_SKILL_NODE_PATH || '')
      .split(path.delimiter).filter(Boolean).map((p) => path.dirname(p)),
    process.cwd(),
    HERE,
  ].filter(Boolean);
  const errors = [];
  for (const dir of dirs) {
    try {
      const req = createRequire(path.join(dir, '__s3_resolve__.js'));
      return req(name);
    } catch (e) {
      errors.push(`${dir}: ${e.code || e.message}`);
    }
  }
  throw new Error(
    `无法解析依赖 ${name}。已尝试：${dirs.join(', ')}。` +
    '请装依赖，或设置 NODE_PATH / S3_MODULE_DIR 指向含 node_modules 的目录。'
  );
}

/** 支持的占位符 -> OOXML 域指令（顺序敏感：长 token 在前） */
const PLACEHOLDERS = [
  { token: '{TOTAL_PAGES}', instr: 'NUMPAGES' },
  { token: '{PAGE}', instr: 'PAGE' },
];

/** 只处理页眉页脚 part，正文里的 {PAGE} 属普通文本，不碰 */
const HF_PART = /^word\/(?:header|footer)\d*\.xml$/;

function hasPlaceholder(text) {
  return PLACEHOLDERS.some((p) => text.includes(p.token));
}

/** 把文本按占位符切片，保留原始（已转义的）文本片段 */
function splitByPlaceholders(text) {
  const re = new RegExp(
    PLACEHOLDERS.map((p) => p.token.replace(/[{}]/g, '\\$&')).join('|'),
    'g'
  );
  const segs = [];
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) segs.push({ kind: 'text', value: text.slice(last, m.index) });
    const hit = PLACEHOLDERS.find((p) => p.token === m[0]);
    segs.push({ kind: 'field', instr: hit.instr });
    last = m.index + m[0].length;
  }
  if (last < text.length) segs.push({ kind: 'text', value: text.slice(last) });
  return segs;
}

/** 原文用默认命名空间无前缀，插入带前缀的元素前必须补 xmlns:w 声明 */
function ensureWPrefix(xml) {
  if (/xmlns:w\s*=/.test(xml)) return xml;
  const m = xml.match(/<([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/);
  if (!m) return xml;
  const [whole, tag, attrs] = m;
  if (!/^(?:w:)?(?:hdr|ftr)$/.test(tag)) return xml;
  const patched = `<${tag}${attrs} xmlns:w="${W_NS}">`;
  return xml.slice(0, m.index) + patched + xml.slice(m.index + whole.length);
}

/** 把单个 part 里含占位符的 run 拆成「文本 run + fldSimple 域」 */
function rewritePart(xml) {
  if (!hasPlaceholder(xml)) return { xml, instrs: [] };
  const instrs = [];
  const runRe = /<(?:w:)?r(?:\s[^>]*)?>[\s\S]*?<\/(?:w:)?r>/g;

  const out = xml.replace(runRe, (run) => {
    const inner = run.slice(run.indexOf('>') + 1, run.lastIndexOf('<'));
    const tMatch = inner.match(/<(?:w:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:w:)?t>/);
    if (!tMatch || !hasPlaceholder(tMatch[1])) return run;

    const rPrMatch = inner.match(/<(?:w:)?rPr>[\s\S]*?<\/(?:w:)?rPr>/);
    const rPr = rPrMatch ? rPrMatch[0] : '';
    const text = tMatch[1];

    return splitByPlaceholders(text)
      .map((seg) => {
        if (seg.kind === 'text') {
          return `<w:r>${rPr}<w:t xml:space="preserve">${seg.value}</w:t></w:r>`;
        }
        instrs.push(seg.instr);
        // 域内放占位结果：不认域的阅读器显示 1，Word 打开后按实际页数重算
        return (
          `<w:fldSimple w:instr="${seg.instr}">` +
          `<w:r>${rPr}<w:t>1</w:t></w:r>` +
          `</w:fldSimple>`
        );
      })
      .join('');
  });

  if (instrs.length === 0) return { xml, instrs };
  return { xml: ensureWPrefix(out), instrs };
}

/**
 * 缺陷 5（本层实测新发现）：HTML 表格带 <thead> 时，引擎会在同一个 w:tbl 里
 * 生成两个 w:tblGrid（第二个插在第一个 w:tr 之后），违反 CT_Tbl 的 sequence，
 * XSD 报 "tblGrid: This element is not expected"。
 * 修法：同层 tbl 只保留第一个 tblGrid，其余删除。嵌套表各自独立计数。
 */
export function dedupeTableGrids(xml) {
  const tokenRe =
    /<(\/?)w:tbl(?:\s[^>]*)?>|<w:tblGrid\b[^>]*\/>|<w:tblGrid\b[^>]*>[\s\S]*?<\/w:tblGrid>/g;
  const stack = []; // 每层 tbl：{ seenGrid: boolean }
  const cuts = []; // [start, end) 待删除区间
  let removed = 0;
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    const tok = m[0];
    if (tok.startsWith('</w:tbl')) {
      stack.pop();
    } else if (tok.startsWith('<w:tblGrid')) {
      const top = stack[stack.length - 1];
      if (!top) continue; // 层级不明，保守不动
      if (top.seenGrid) {
        cuts.push([m.index, m.index + tok.length]);
        removed += 1;
      } else {
        top.seenGrid = true;
      }
    } else {
      stack.push({ seenGrid: false });
    }
  }
  if (removed === 0) return { xml, removed: 0 };
  let out = '';
  let last = 0;
  for (const [s, e] of cuts) {
    out += xml.slice(last, s);
    last = e;
  }
  out += xml.slice(last);
  return { xml: out, removed };
}

/**
 * 中文字体归位 + 中西文配对（第 5 类引擎缺陷，2026-11-27 实测发现；
 * 2026-12-01 更正配对口径）。
 *
 * html-to-docx 把 --font 只写进 w:ascii，同时留下
 *   w:eastAsiaTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"
 * 中文汉字的字形由 **w:eastAsia** 决定，主题字体 minorHAnsi 是西文字体 →
 * 无论传「宋体」还是「仿宋_GB2312」，中文实际都渲染成默认西文回退字体。
 * 实测：公文 --font 仿宋_GB2312 产物里 styles.xml 只有 w:ascii="仿宋_GB2312"，
 * 全文零个 w:eastAsia 中文字体声明 —— 国标字体要求完全没落地。
 *
 * nextclaw-mod 2026-12-01 更正（原实现的配对口径是反的）：
 *   原实现把 w:hAnsi 也统一成 --font 的中文字体，注释给的理由是「避免中英混排
 *   时两套字形」。这个理由本身站不住：中英混排**恰恰就应该两套字形**——
 *   中文走 w:eastAsia（宋体 / 仿宋_GB2312），西文与数字走 w:ascii / w:hAnsi
 *   （Times New Roman / Arial），这是排版惯例，不是要消灭的差异。
 *   把 hAnsi 指到中文字体的实际后果是：英文与数字去中文字体里取西文字形位，
 *   实测渲染成宋体/仿宋自带的拉丁回退字形（数字发虚、字重偏细、与正文声明的
 *   西文字体不一致），且无法通过参数纠正。
 *
 *   现行口径（CT_Fonts 三个属性各司其职）：
 *     w:eastAsia = 中文字体（--font，默认宋体）
 *     w:ascii    = 西文字体（--font-latin，默认 Times New Roman）
 *     w:hAnsi    = 西文字体（同 w:ascii）
 *   已有显式 w:eastAsia 的仍尊重原值不动（模板/signature 可能单独指定中文族）。
 *
 * @param {string} xml
 * @param {string} [font] 中文字体；省略时取该 rFonts 自己的 w:ascii
 * @param {string} [latinFont] 西文字体；省略时用 DEFAULT_LATIN_FONT
 */
export const DEFAULT_LATIN_FONT = 'Times New Roman';

/** 设置/替换 rFonts 上的一个属性（不存在的追加在 `/>` 前） */
function setRFontAttr(tag, name, value) {
  const re = new RegExp(`\\bw:${name}="[^"]*"`);
  if (re.test(tag)) return tag.replace(re, `w:${name}="${value}"`);
  return tag.replace(/\/>$/, ` w:${name}="${value}"/>`);
}

export function fixEastAsiaFont(xml, font, latinFont) {
  const latin = latinFont || DEFAULT_LATIN_FONT;
  let fixed = 0;
  const out = xml.replace(/<w:rFonts\b[^>]*\/>/g, (tag) => {
    const ascii = /\bw:ascii="([^"]*)"/.exec(tag)?.[1];
    const target = font || ascii;
    if (!target) return tag;
    if (/\bw:eastAsia="/.test(tag)) return tag; // 已显式声明，尊重原值
    // 引擎把 --font 直接 echo 进 w:ascii（中文名占着西文位）才需要改成西文字体；
    // 若 ascii 已是别的家族（标题被引擎写成 黑体），那是按 heading 配置有意为之，
    // 保持不动，并让 hAnsi 跟它同族——否则标题西文会被拽回正文字体。
    const asciiIsEcho = font ? !ascii || ascii === font : !ascii;
    const latinTarget = asciiIsEcho ? latin : ascii;
    // 去掉主题引用：主题优先级高于显式属性时会把设定整个盖掉
    const next = ['eastAsiaTheme', 'hAnsiTheme', 'asciiTheme']
      .reduce((acc, name) => acc.replace(new RegExp(`\\s*\\bw:${name}="[^"]*"`, 'g'), ''), tag);
    let patched = setRFontAttr(next, 'ascii', latinTarget);
    patched = setRFontAttr(patched, 'hAnsi', latinTarget);
    patched = setRFontAttr(patched, 'eastAsia', target);
    fixed += 1;
    return patched;
  });
  return { xml: out, fixed };
}

// ---------------------------------------------------------------------------
// 图片限高（第 6 类引擎缺陷，2026-12-01 实测发现）
//
// @turbodocx/html-to-docx 只按「版心宽」钳制图片，钳宽后重算高，**没有页高校验**。
// 竖图（如 600×1200）钳到版心宽 554px 后高 = 1108px ≈ 293mm，而 A4 版心高只有
// 246.2mm → 必然跨页截断。目前靠模型在 S2 主动缩图避开，不是机制保证。
//
// 口径：超限就「按高反算宽」（保持宽高比），而不是直接 FAIL——因为缩放是唯一
// 不损失信息、且不需要模型重新出图的修法。只有拿不到 extent（<img> 没写显式
// 宽高）时才 FAIL，因为那意味着无从推断原比例，必须回 S2 补。
//
// 单位（写死常量，不凭记忆）：
//   1 inch = 914400 EMU = 1440 twip → 1 twip = 635 EMU
//   96 DPI              → 1 px   = 9525 EMU
// ---------------------------------------------------------------------------
const EMU_PER_TWIP = 635;
const EMU_PER_PX = 9525;

/** 图片缺陷专用错误：携带「回 S2」的处置建议 */
export class ImageHeightError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImageHeightError';
    this.s2Action = '请在 S2 给 <img> 写显式 width / height（像素字面量），并让高 ≤ 版心高';
  }
}

/**
 * 从 document.xml 的 sectPr 实算版心高（EMU）。取最后一个 sectPr（body 级）。
 * @param {string} documentXml
 * @returns {number|null} 版心高（EMU）；sectPr/pgSz/pgMar 缺失时返回 null
 */
export function readTextHeightEmu(documentXml) {
  const sects = [...documentXml.matchAll(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g)];
  if (sects.length === 0) return null;
  const sect = sects[sects.length - 1][0];
  const pgSz = /<w:pgSz\b[^>]*>/.exec(sect);
  const pgMar = /<w:pgMar\b[^>]*>/.exec(sect);
  if (!pgSz || !pgMar) return null;
  const h = Number(/\bw:h="(-?\d+)"/.exec(pgSz[0])?.[1]);
  const top = Number(/\bw:top="(-?\d+)"/.exec(pgMar[0])?.[1] ?? 0);
  const bottom = Number(/\bw:bottom="(-?\d+)"/.exec(pgMar[0])?.[1] ?? 0);
  if (!Number.isFinite(h) || h <= 0) return null;
  const textH = h - top - bottom;
  return textH > 0 ? textH * EMU_PER_TWIP : null;
}

/**
 * 遍历正文 inline/anchor 图，高超过版心就按高反算宽（保持宽高比）。
 * 同时改写 wp:extent 与图内 a:ext —— 只改前者 Word 会按 a:ext 渲染。
 * @param {string} documentXml
 * @param {number} textHeightEmu 版心高（EMU）
 * @returns {{xml: string, adjustments: Array<{cx:number,cy:number,newCx:number,newCy:number}>}}
 */
export function clampImageHeights(documentXml, textHeightEmu) {
  const adjustments = [];
  const out = documentXml.replace(
    /<w:drawing\b[^>]*>[\s\S]*?<\/w:drawing>/g,
    (drawing) => {
      const extentTag = /<wp:extent\b[^>]*\/>/.exec(drawing)?.[0];
      if (!extentTag) {
        // 有图无 extent：无从得知原始比例，不能瞎猜
        if (/<a:blip\b/.test(drawing)) {
          throw new ImageHeightError(
            '图片缺少 wp:extent（<img> 未写显式 width/height），无法反算限高比例'
          );
        }
        return drawing; // 非图片 drawing（图表/形状），不碰
      }
      const cx = Number(/\bcx="(-?\d+)"/.exec(extentTag)?.[1]);
      const cy = Number(/\bcy="(-?\d+)"/.exec(extentTag)?.[1]);
      if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) {
        throw new ImageHeightError(`wp:extent 的 cx/cy 非法（cx=${cx}, cy=${cy}），无法反算限高比例`);
      }
      if (cy <= textHeightEmu) return drawing;

      const newCy = Math.floor(textHeightEmu);
      const newCx = Math.max(1, Math.round((cx * newCy) / cy));
      adjustments.push({ cx, cy, newCx, newCy });
      return drawing
        .replace(/\bcx="\d+"/g, `cx="${newCx}"`)
        .replace(/\bcy="\d+"/g, `cy="${newCy}"`);
    }
  );
  return { xml: out, adjustments };
}

/** EMU -> mm，仅用于告警文案 */
function emu2mm(v) {
  return ((v / 914400) * 25.4).toFixed(1);
}

/**
 * @param {Buffer|Uint8Array} docxBuffer
 * @param {{moduleDirs?: string[], font?: string, latinFont?: string, warn?: (msg: string) => void}} [options]
 * @returns {Promise<{buffer: Buffer, injected: Array<{part: string, instrs: string[]}>, gridsRemoved: number, fontsFixed: number, imagesClamped: Array<object>}>}
 */
export async function injectPageNumberFields(docxBuffer, options = {}) {
  const warn = options.warn ?? ((msg) => console.error(msg));
  const mod = await resolveDependency('jszip', options.moduleDirs);
  const JSZip = mod.default ?? mod;
  const zip = await JSZip.loadAsync(docxBuffer);
  const injected = [];

  // 0) 结构修补：重复 tblGrid（必须在 normalize 之前，否则 XSD 门禁先炸）
  const docFile = zip.file('word/document.xml');
  let gridsRemoved = 0;
  let docXml = docFile ? await docFile.async('string') : null;
  if (docXml !== null) {
    const fixed = dedupeTableGrids(docXml);
    if (fixed.removed) {
      docXml = fixed.xml;
      zip.file('word/document.xml', docXml);
      gridsRemoved = fixed.removed;
    }
  }

  // 0a) 图片限高：竖图按版心高反算宽（宽高比不变）。必须在字体归位前做，
  //     因为下面按 part 名重读 document.xml。
  let imagesClamped = [];
  if (docXml !== null) {
    const textHeightEmu = readTextHeightEmu(docXml);
    if (textHeightEmu === null) {
      // 拿不到版心高就无法判断超限：只在真有图时告警，不阻断（无图文档不受影响）
      if (/<w:drawing\b[^>]*>[\s\S]*?<a:blip\b/.test(docXml)) {
        throw new ImageHeightError('document.xml 缺少可用的 sectPr/pgSz/pgMar，无法实算版心高');
      }
    } else {
      const clamped = clampImageHeights(docXml, textHeightEmu);
      if (clamped.adjustments.length) {
        docXml = clamped.xml;
        zip.file('word/document.xml', docXml);
        imagesClamped = clamped.adjustments;
        for (const a of clamped.adjustments) {
          warn(
            `[S3] 图片超版心高，已按高反算宽：` +
            `${emu2mm(a.cx)}×${emu2mm(a.cy)}mm → ${emu2mm(a.newCx)}×${emu2mm(a.newCy)}mm` +
            `（版心高 ${emu2mm(textHeightEmu)}mm；cx ${a.cx}→${a.newCx}, cy ${a.cy}→${a.newCy} EMU）`
          );
        }
      }
    }
  }

  // 0b) 中文字体归位：styles.xml 的 docDefaults 决定全文字形，正文/页眉脚一并处理
  let fontsFixed = 0;
  for (const name of ['word/styles.xml', 'word/document.xml', ...Object.keys(zip.files).filter((n) => HF_PART.test(n))]) {
    const file = zip.file(name);
    if (!file || zip.files[name]?.dir) continue;
    const { xml: next, fixed } = fixEastAsiaFont(await file.async('string'), options.font, options.latinFont);
    if (fixed) {
      zip.file(name, next);
      fontsFixed += fixed;
    }
  }

  // 1) 逐条覆写受影响的 part，其余条目原样保留（不对 zip 调 remove）
  const targets = Object.keys(zip.files).filter(
    (name) => !zip.files[name].dir && HF_PART.test(name)
  );
  for (const name of targets) {
    const xml = await zip.file(name).async('string');
    const { xml: next, instrs } = rewritePart(xml);
    if (instrs.length) {
      zip.file(name, next);
      injected.push({ part: name, instrs });
    }
  }

  if (injected.length === 0 && !gridsRemoved && !fontsFixed && imagesClamped.length === 0) {
    return { buffer: Buffer.from(docxBuffer), injected, gridsRemoved: 0, fontsFixed: 0, imagesClamped };
  }

  const out = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  return { buffer: out, injected, gridsRemoved, fontsFixed, imagesClamped };
}

// ---- 独立 CLI：node postprocess.mjs in.docx out.docx ----------------------
if (process.argv[1] && process.argv[1].endsWith('postprocess.mjs')) {
  const [src, dst] = process.argv.slice(2);
  if (!src || !dst) {
    console.error('usage: node postprocess.mjs <in.docx> <out.docx>');
    process.exit(2);
  }
  const { readFile, writeFile } = await import('node:fs/promises');
  const { buffer, injected, imagesClamped } = await injectPageNumberFields(await readFile(src));
  await writeFile(dst, buffer);
  console.log(JSON.stringify({ ok: true, bytes: buffer.length, injected, imagesClamped }));
}