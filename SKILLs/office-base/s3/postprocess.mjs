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
 * 中文字体归位（第 5 类引擎缺陷，2026-11-27 实测发现）。
 *
 * html-to-docx 把 --font 只写进 w:ascii，同时留下
 *   w:eastAsiaTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"
 * 中文汉字的字形由 **w:eastAsia** 决定，主题字体 minorHAnsi 是西文字体 →
 * 无论传「宋体」还是「仿宋_GB2312」，中文实际都渲染成默认西文回退字体。
 * 实测：公文 --font 仿宋_GB2312 产物里 styles.xml 只有 w:ascii="仿宋_GB2312"，
 * 全文零个 w:eastAsia 中文字体声明 —— 国标字体要求完全没落地。
 *
 * 修法：把 rFonts 上的 eastAsiaTheme 换成显式 w:eastAsia=字体名（ascii 已有则复用），
 * hAnsi 同步为同一字体，避免中英混排时两套字形。已有显式 w:eastAsia 的不动。
 * @param {string} xml
 * @param {string} [font] 期望字体；省略时取该 rFonts 自己的 w:ascii
 */
export function fixEastAsiaFont(xml, font) {
  let fixed = 0;
  const out = xml.replace(/<w:rFonts\b[^>]*\/>/g, (tag) => {
    const ascii = /\bw:ascii="([^"]*)"/.exec(tag)?.[1];
    const target = font || ascii;
    if (!target) return tag;
    if (/\bw:eastAsia="/.test(tag)) return tag; // 已显式声明，尊重原值
    let next = tag.replace(/\s*\bw:eastAsiaTheme="[^"]*"/g, '');
    next = next.replace(/\s*\bw:hAnsiTheme="[^"]*"/g, '');
    // hAnsi 若指向别的字体，统一到目标字体
    next = next.replace(/\bw:hAnsi="[^"]*"/g, `w:hAnsi="${target}"`);
    if (!/\bw:hAnsi="/.test(next)) {
      next = next.replace(/\/>$/, ` w:hAnsi="${target}"/>`);
    }
    next = next.replace(/\/>$/, ` w:eastAsia="${target}"/>`);
    fixed += 1;
    return next;
  });
  return { xml: out, fixed };
}

/**
 * @param {Buffer|Uint8Array} docxBuffer
 * @param {{moduleDirs?: string[], font?: string}} [options]
 * @returns {Promise<{buffer: Buffer, injected: Array<{part: string, instrs: string[]}>}>}
 */
export async function injectPageNumberFields(docxBuffer, options = {}) {
  const mod = await resolveDependency('jszip', options.moduleDirs);
  const JSZip = mod.default ?? mod;
  const zip = await JSZip.loadAsync(docxBuffer);
  const injected = [];

  // 0) 结构修补：重复 tblGrid（必须在 normalize 之前，否则 XSD 门禁先炸）
  const docFile = zip.file('word/document.xml');
  let gridsRemoved = 0;
  if (docFile) {
    const fixed = dedupeTableGrids(await docFile.async('string'));
    if (fixed.removed) {
      zip.file('word/document.xml', fixed.xml);
      gridsRemoved = fixed.removed;
    }
  }

  // 0b) 中文字体归位：styles.xml 的 docDefaults 决定全文字形，正文/页眉脚一并处理
  let fontsFixed = 0;
  for (const name of ['word/styles.xml', 'word/document.xml', ...Object.keys(zip.files).filter((n) => HF_PART.test(n))]) {
    const file = zip.file(name);
    if (!file || zip.files[name]?.dir) continue;
    const { xml: next, fixed } = fixEastAsiaFont(await file.async('string'), options.font);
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

  if (injected.length === 0 && !gridsRemoved && !fontsFixed) {
    return { buffer: Buffer.from(docxBuffer), injected, gridsRemoved: 0, fontsFixed: 0 };
  }

  const out = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  return { buffer: out, injected, gridsRemoved, fontsFixed };
}

// ---- 独立 CLI：node postprocess.mjs in.docx out.docx ----------------------
if (process.argv[1] && process.argv[1].endsWith('postprocess.mjs')) {
  const [src, dst] = process.argv.slice(2);
  if (!src || !dst) {
    console.error('usage: node postprocess.mjs <in.docx> <out.docx>');
    process.exit(2);
  }
  const { readFile, writeFile } = await import('node:fs/promises');
  const { buffer, injected } = await injectPageNumberFields(await readFile(src));
  await writeFile(dst, buffer);
  console.log(JSON.stringify({ ok: true, bytes: buffer.length, injected }));
}