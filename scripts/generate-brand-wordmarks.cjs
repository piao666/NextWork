const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const root = path.resolve(__dirname, '..');
const { productName } = require('../electron-builder.json');

async function generate() {
  const original = fs.readFileSync(path.join(root, 'public', 'secondaryhomeicon-black.png'));
  const metadata = await sharp(original).metadata();
  const size = metadata.height;
  const width = metadata.width;
  const icon = await sharp(original).extract({ left: 0, top: 0, width: size, height: size }).png().toBuffer();
  const label = productName.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]);
  for (const [filename, color] of [['secondaryhomeicon-black.png', '#ffffff'], ['secondaryhomeicon-white.png', '#2d2d2d']]) {
    const markup = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${size}"><image width="${size}" height="${size}" href="data:image/png;base64,${icon.toString('base64')}"/><text x="${size + 16}" y="${size * 0.75}" font-family="Arial, sans-serif" font-size="${size * 0.7}" font-weight="700" fill="${color}" textLength="${width - size - 20}" lengthAdjust="spacingAndGlyphs">${label}</text></svg>`;
    const result = await sharp(Buffer.from(markup)).png().toBuffer();
    fs.writeFileSync(path.join(root, 'public', filename), result);
    console.log(`[Branding] Generated ${filename}`);
  }
}

generate().catch(error => {
  console.error('[Branding] Wordmark generation failed', error);
  process.exitCode = 1;
});
