#!/usr/bin/env node
/**
 * add_autofilter.js — zip 级给 xlsx 补 <autoFilter>（SheetJS 兜底产物的筛选修复）
 *
 * nextclaw-mod 2026-12-02 E3 教训：openpyxl 不可用时模型降级 SheetJS，
 * 误以为「Excel 打开后用户自己点筛选」即满足「可筛选」，产物零 autoFilter。
 * 社区版 SheetJS 不写 autoFilter，本脚本在不动任何其他 part 的前提下补上。
 *
 * 用法：
 *   node add_autofilter.js <in.xlsx> <out.xlsx> [--sheet 名称或1基序号] [--range A1:E11]
 *   不给 --sheet 时处理第一个工作表；不给 --range 时取该表 dimension（无 dimension 则扫描单元格求包围盒）。
 *   已有 autoFilter 的表默认跳过（幂等）；--force 覆盖为指定范围。
 *
 * 依赖：jszip（pptx 技能 node_modules 已带；本脚本按候选路径解析）。
 * 输出单行 JSON：{ok, file, sheets:[{name, range, action}]}；exit 0/1/2。
 */
"use strict";
const fs = require("fs");
const path = require("path");

function loadJszip() {
  const candidates = [
    "jszip",
    path.join(__dirname, "..", "node_modules", "jszip"),
    path.join(__dirname, "..", "..", "pptx", "node_modules", "jszip"),
  ];
  for (const c of candidates) {
    try { return require(c); } catch (_) { /* next */ }
  }
  throw new Error("jszip not found (expected in xlsx or pptx skill node_modules)");
}

function colName(n) { // 1 -> A
  let s = "";
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
function parseCell(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { c, r: parseInt(m[2], 10) };
}

function sheetRange(xml) {
  const dim = /<dimension ref="([A-Z]+\d+(?::[A-Z]+\d+)?)"/.exec(xml);
  if (dim && dim[1].includes(":")) return dim[1];
  let minC = Infinity, minR = Infinity, maxC = 0, maxR = 0;
  const re = /<c r="([A-Z]+\d+)"/g;
  let m;
  while ((m = re.exec(xml))) {
    const p = parseCell(m[1]);
    if (!p) continue;
    minC = Math.min(minC, p.c); maxC = Math.max(maxC, p.c);
    minR = Math.min(minR, p.r); maxR = Math.max(maxR, p.r);
  }
  if (maxC === 0) return null;
  if (dim && !dim[1].includes(":")) { const p = parseCell(dim[1]); return `${dim[1]}:${dim[1]}`; }
  return `${colName(minC)}${minR}:${colName(maxC)}${maxR}`;
}

/** autoFilter 在 XSD sequence 里位于 sheetData 之后、mergeCells 之前。 */
function insertAutoFilter(xml, range) {
  const tag = `<autoFilter ref="${range}"/>`;
  if (/<autoFilter[\s/>]/.test(xml)) return { xml, action: "exists" };
  // 标准顺序：sheetData → (sheetCalcPr) → sheetProtection → protectedRanges → scenarios
  //          → autoFilter → sortState → dataConsolidate → customSheetViews → mergeCells …
  const after = ["sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr",
    "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins",
    "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches",
    "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "picture", "oleObjects",
    "controls", "webPublishItems", "tableParts", "extLst"];
  for (const name of after) {
    const re = new RegExp(`<${name}[\\s/>]`);
    const m = re.exec(xml);
    if (m) return { xml: xml.slice(0, m.index) + tag + xml.slice(m.index), action: "inserted" };
  }
  // 没有任何后置元素：插到 </worksheet> 前
  const close = xml.lastIndexOf("</worksheet>");
  if (close < 0) throw new Error("malformed sheet xml (no </worksheet>)");
  return { xml: xml.slice(0, close) + tag + xml.slice(close), action: "inserted" };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error("usage: node add_autofilter.js <in.xlsx> <out.xlsx> [--sheet name|N] [--range A1:E11] [--force]");
    process.exit(2);
  }
  const [src, dst] = args;
  if (path.resolve(src) === path.resolve(dst)) {
    console.error(JSON.stringify({ ok: false, error: "src and dst must differ" }));
    process.exit(2);
  }
  const opt = { sheet: null, range: null, force: false };
  for (let i = 2; i < args.length; i++) {
    if (args[i] === "--sheet") opt.sheet = args[++i];
    else if (args[i] === "--range") opt.range = args[++i];
    else if (args[i] === "--force") opt.force = true;
  }
  const JSZip = loadJszip();
  const zip = await JSZip.loadAsync(fs.readFileSync(src));
  const originalParts = new Set(Object.keys(zip.files));
  const wbXml = await zip.file("xl/workbook.xml").async("string");
  const sheets = [...wbXml.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*sheetId="(\d+)"[^>]*r:id="(rId\d+)"/g)]
    .map((m) => ({ name: m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">"), rid: m[3] }));
  // 有些生成器属性顺序不同：兜底再扫一遍
  if (sheets.length === 0) {
    for (const m of wbXml.matchAll(/<sheet\b[^>]*\/>/g)) {
      const name = /name="([^"]+)"/.exec(m[0]);
      const rid = /r:id="(rId\d+)"/.exec(m[0]);
      if (name && rid) sheets.push({ name: name[1], rid: rid[1] });
    }
  }
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const rels = new Map([...relsXml.matchAll(/<Relationship[^>]*Id="(rId\d+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  let targets = sheets;
  if (opt.sheet != null) {
    const n = parseInt(opt.sheet, 10);
    targets = Number.isFinite(n) && String(n) === opt.sheet
      ? sheets.slice(n - 1, n)
      : sheets.filter((s) => s.name === opt.sheet);
    if (targets.length === 0) {
      console.error(JSON.stringify({ ok: false, error: `sheet not found: ${opt.sheet}`, available: sheets.map((s) => s.name) }));
      process.exit(1);
    }
  } else {
    targets = sheets.slice(0, 1);
  }
  const report = [];
  for (const s of targets) {
    let target = rels.get(s.rid);
    if (!target) throw new Error(`no rel for sheet ${s.name}`);
    const part = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const file = zip.file(part);
    if (!file) throw new Error(`sheet part missing: ${part}`);
    let xml = await file.async("string");
    if (/<autoFilter[\s/>]/.test(xml) && !opt.force) {
      report.push({ name: s.name, part, action: "exists" });
      continue;
    }
    if (opt.force) xml = xml.replace(/<autoFilter[^>]*\/>/g, "").replace(/<autoFilter[^>]*>[\s\S]*?<\/autoFilter>/g, "");
    const range = opt.range || sheetRange(xml);
    if (!range) throw new Error(`cannot determine range for ${s.name} (empty sheet?)`);
    const r = insertAutoFilter(xml, range);
    zip.file(part, r.xml);
    report.push({ name: s.name, part, range, action: opt.force ? "replaced" : r.action });
  }
  // 保 part 纪律：zip.file() 写回会隐式补父目录条目（jszip 行为），生成前剥掉
  // 原包没有的条目。注意 jszip.remove("xl/") 会递归删除整个 xl/ 子树——
  // 必须先收集再只删 dir 条目本身（remove 对 dir 递归，改用 files 表精确剔除）。
  const extraDirs = Object.keys(zip.files).filter(
    (name) => !originalParts.has(name) && zip.files[name].dir,
  );
  for (const name of extraDirs) {
    delete zip.files[name]; // 只摘目录条目自身，不动子文件
  }
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  fs.writeFileSync(dst, buf);
  console.log(JSON.stringify({ ok: true, file: dst, sheets: report }));
}

main().catch((e) => { console.error(JSON.stringify({ ok: false, error: String(e && e.message || e) })); process.exit(1); });