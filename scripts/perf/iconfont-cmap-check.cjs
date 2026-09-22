'use strict';
/**
 * iconfont 字形核验：解析 TTF 的 cmap 表，逐个比对 css 里声明的 content 码点。
 *
 * 用途：UI 里加了 `icon-xxx` 类却「看不到图标」时，区分两种病因 ——
 *   1) css/字体没刷新（码点其实在字体里）
 *   2) 字体包里压根没有这个字形（iconfont.cn 导出时漏勾了图标）
 *
 * 用法：node scripts/perf/iconfont-cmap-check.cjs [图标类名关键词]
 *   例：node scripts/perf/iconfont-cmap-check.cjs duihua
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const ttfPath = path.join(root, 'public/iconfont/iconfont.ttf');
const cssPath = path.join(root, 'public/iconfont/iconfont.css');
const keyword = process.argv[2] || '';

const parseCmap = (buf) => {
  const numTables = buf.readUInt16BE(4);
  let cmapOffset = null;
  for (let i = 0; i < numTables; i += 1) {
    const rec = 12 + i * 16;
    if (buf.toString('ascii', rec, rec + 4) === 'cmap') {
      cmapOffset = buf.readUInt32BE(rec + 8);
    }
  }
  if (cmapOffset === null) throw new Error('ttf 里没有 cmap 表');

  const codepoints = new Set();
  const numSubtables = buf.readUInt16BE(cmapOffset + 2);
  for (let i = 0; i < numSubtables; i += 1) {
    const sub = cmapOffset + buf.readUInt32BE(cmapOffset + 4 + i * 8 + 4);
    const format = buf.readUInt16BE(sub);
    if (format === 4) {
      const segCount = buf.readUInt16BE(sub + 6) / 2;
      const endBase = sub + 14;
      const startBase = endBase + segCount * 2 + 2;
      const deltaBase = startBase + segCount * 2;
      const rangeBase = deltaBase + segCount * 2;
      for (let s = 0; s < segCount; s += 1) {
        const end = buf.readUInt16BE(endBase + s * 2);
        const start = buf.readUInt16BE(startBase + s * 2);
        const delta = buf.readInt16BE(deltaBase + s * 2);
        const rangeOffset = buf.readUInt16BE(rangeBase + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c += 1) {
          let gid;
          if (rangeOffset === 0) {
            gid = (c + delta) & 0xffff;
          } else {
            const addr = rangeBase + s * 2 + rangeOffset + (c - start) * 2;
            if (addr + 1 >= buf.length) continue;
            gid = buf.readUInt16BE(addr);
            if (gid !== 0) gid = (gid + delta) & 0xffff;
          }
          if (gid !== 0) codepoints.add(c);
        }
      }
    } else if (format === 12) {
      const nGroups = buf.readUInt32BE(sub + 12);
      for (let g = 0; g < nGroups; g += 1) {
        const r = sub + 16 + g * 12;
        const start = buf.readUInt32BE(r);
        const end = buf.readUInt32BE(r + 4);
        for (let c = start; c <= end; c += 1) codepoints.add(c);
      }
    }
  }
  return codepoints;
};

const buf = fs.readFileSync(ttfPath);
const codepoints = parseCmap(buf);
const css = fs.readFileSync(cssPath, 'utf8');

const re = /\.icon-([\w-]+):before\s*\{\s*content:\s*"\\([0-9a-fA-F]+)"/g;
const declared = [];
let match;
while ((match = re.exec(css)) !== null) {
  declared.push({ name: match[1], code: parseInt(match[2], 16), raw: match[2] });
}

const missing = declared.filter(item => !codepoints.has(item.code));
const matched = declared.filter(item => codepoints.has(item.code));

console.log(`字体文件      : ${path.relative(root, ttfPath)}  (${(buf.length / 1024).toFixed(1)} KB)`);
console.log(`字体里码点数  : ${codepoints.size}`);
console.log(`css 声明的类  : ${declared.length}（命中 ${matched.length} / 缺失 ${missing.length}）`);

if (keyword) {
  console.log(`\n── 含「${keyword}」的图标 ──`);
  for (const item of declared.filter(d => d.name.includes(keyword))) {
    const ok = codepoints.has(item.code);
    console.log(`  ${ok ? '✓' : '✗'} ${item.name}  U+${item.raw.toUpperCase()}  ${ok ? '字体里有字形' : '字体里没有字形'}`);
  }
}

if (missing.length > 0) {
  console.log(`\n── css 声明了但字体缺失（前 20）──`);
  for (const item of missing.slice(0, 20)) {
    console.log(`  ✗ ${item.name}  U+${item.raw.toUpperCase()}`);
  }
}