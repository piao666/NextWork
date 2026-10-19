/**
 * 将 public/ 下的预设员工头像 SVG 转成小体积 WebP。
 *
 * 背景：public/avatar-*.svg 每张约 5MB（内嵌超大 base64 栅格图），导致头像加载慢。
 * 本脚本用 sharp 把每张 SVG 光栅化并压成 webp，输出到 public/ 同名 .webp。
 * 源 SVG 保留作为兜底。
 *
 * 用法：node scripts/convert-avatars-webp.cjs
 * （npm run avatars:webp）
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const OUTPUT_MAX_EDGE = 256; // 头像展示/选择器都在 256 以内，足够清晰
const SVG_DENSITY = 288;     // SVG viewBox=64, 72dpi→64px, 288dpi→256px，避免模糊

async function main() {
  const svgFiles = fs
    .readdirSync(PUBLIC_DIR)
    .filter((f) => /^avatar-.+\.svg$/i.test(f))
    .sort();

  if (svgFiles.length === 0) {
    console.log('[avatars:webp] 未找到 avatar-*.svg');
    return;
  }

  const before = [];
  const after = [];
  for (const file of svgFiles) {
    const srcPath = path.join(PUBLIC_DIR, file);
    const outPath = path.join(PUBLIC_DIR, file.replace(/\.svg$/i, '.webp'));
    const srcSize = fs.statSync(srcPath).size;

    const buf = await sharp(srcPath, { density: SVG_DENSITY })
      .resize(OUTPUT_MAX_EDGE, OUTPUT_MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer();
    fs.writeFileSync(outPath, buf);

    before.push([file, srcSize]);
    after.push([path.basename(outPath), buf.length]);
  }

  console.log('--- 转换前 ---');
  for (const [f, s] of before) console.log(`${f}: ${(s / 1024).toFixed(0)} KB`);
  console.log('--- 转换后 ---');
  for (const [f, s] of after) console.log(`${f}: ${(s / 1024).toFixed(1)} KB`);
}

main().catch((e) => {
  console.error('[avatars:webp] 转换失败:', e);
  process.exit(1);
});