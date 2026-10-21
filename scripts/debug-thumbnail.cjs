#!/usr/bin/env node
/**
 * Thumbnail real-pipeline debugger.
 *
 * Renders one file through the EXACT production pipeline
 * (LibraryThumbnailRenderer + dist/library-thumbnail.html), bypassing the
 * disk cache, and prints every intermediate step so we can tell:
 *   - renderer-side error (decode / format / timeout)
 *   - blank-capture race (paint never produces the frame)
 *   - stale cache (fresh render is actually fine)
 *
 * Usage (run inside the repo, after `tsc && vite build`):
 *   unset ELECTRON_RUN_AS_NODE
 *   node_modules/.bin/electron scripts/debug-thumbnail.cjs "<absolute-file-path>"
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const REPO = path.resolve(__dirname, '..');
const Renderer = require(path.join(REPO, 'dist-electron/main/libs/libraryThumbnailRenderer.js'));
const { LibraryThumbnailRenderer } = Renderer;

const filePath = process.argv[2];
if (!filePath) {
  console.error('Usage: electron scripts/debug-thumbnail.cjs "<absolute-file-path>"');
  process.exit(2);
}

// 复现 Retina 主机：THUMB_DPR=2 时捕获位图是请求尺寸的 2 倍，
// 用来验证「.crop(请求尺寸) 切的是左上角那一象限」这条假设。
if (process.env.THUMB_DPR) {
  app.commandLine.appendSwitch('force-device-scale-factor', process.env.THUMB_DPR);
}

const SIZE = { width: 480, height: 270 };

app.whenReady().then(async () => {
  console.log('[debug] repo   =', REPO);
  console.log('[debug] file   =', filePath);
  console.log('[debug] exists =', fs.existsSync(filePath));
  let stat;
  try { stat = fs.statSync(filePath); } catch (e) { console.error('[debug] stat FAIL', e.message); app.exit(1); }
  console.log('[debug] stat  size=%d mtime=%s', stat.size, stat.mtime.toISOString());

  const renderer = new LibraryThumbnailRenderer({
    productionHtmlPath: path.join(REPO, 'dist/library-thumbnail.html'),
  });

  // Patch captureFrame / waitForFreshPaint are private; instead, wrap render
  // and also run a separate in-page image-decode probe.
  try {
    const t0 = Date.now();
    const png = await renderer.render(filePath, SIZE);
    console.log('[render] OK  bytes=%d  %dms', png.length, Date.now() - t0);
    const out = path.join(require('os').homedir(), 'Desktop', `thumb-debug-${Date.now()}.png`);
    fs.writeFileSync(out, png);
    console.log('[render] wrote', out);
    console.log('[render] blank?', png.length < 4 * 1024 ? 'YES (<4KB solid fill)' : 'no');
  } catch (err) {
    console.error('[render] FAIL', err && err.stack || err);
  }

  // --- in-page probe: can the renderer actually decode this image? ---
  // This catches files where Chromium refuses the bitmap (wrong format, huge,
  // truncated, APNG, etc.) without the thumbnail machinery obscuring it.
  try {
    const probe = await runImageProbe(filePath);
    console.log('[probe] ', probe);
  } catch (err) {
    console.error('[probe] FAIL', err && err.message || err);
  }

  renderer.dispose();
  app.quit();
});

// Spawn a throwaway hidden window, load the real thumbnail page, and ask it to
// run `new Image()` on the file via a data URL. Reports naturalWidth/Height
// and whether decode() resolved. Only for images.
async function runImageProbe(filePath) {
  const { BrowserWindow } = require('electron');
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' })[ext] || 'application/octet-stream';
  if (!mime.startsWith('image/')) return { skipped: `not an image (${ext})` };
  const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
  const win = new BrowserWindow({ show: false, width: 480, height: 320, webPreferences: { offscreen: true, paintWhenInitiallyHidden: true, backgroundThrottling: false } });
  await win.loadFile(path.join(REPO, 'dist/library-thumbnail.html'));
  const result = await win.webContents.executeJavaScript(`(async () => {
    try {
      const img = new Image();
      img.decoding = 'async';
      const ready = new Promise((res, rej) => { img.onload = () => res('load'); img.onerror = () => rej(new Error('onerror')); });
      img.src = ${JSON.stringify(dataUrl)};
      await ready;
      let decoded = 'ok';
      try { await img.decode(); } catch (e) { decoded = 'decode-threw: ' + (e && e.message); }
      return { event: 'load', naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, decoded };
    } catch (e) {
      return { event: 'error', message: (e && e.message) || String(e) };
    }
  })()`, true);
  win.destroy();
  return result;
}
