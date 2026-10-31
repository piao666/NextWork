#!/usr/bin/env node
/**
 * Generate the macOS app icon (build/icons/mac/icon.icns) to Apple's icon grid.
 *
 * Why this exists
 * ---------------
 * The brand bitmap in build/icons/png is drawn full-bleed: the rounded square
 * touches all four canvas edges and its opaque area covers 97% of a 1024 canvas.
 * Apple's macOS icon grid expects the artwork body to occupy ~824 of 1024 px
 * (~64.7% opaque area) so that Dock and Launchpad icons line up optically with
 * the rest of the system. Shipping the full-bleed bitmap makes NextWork look
 * roughly 1.24x larger than every neighbouring app.
 *
 * So: take the 1024 master, scale the artwork body down to 824, centre it on a
 * transparent 1024 canvas, then derive the whole iconset from that.
 *
 * What is NOT touched
 * -------------------
 * - build/icons/png/**  Linux packages this directory as-is (electron-builder
 *                       `linux.icon`), and other tooling reads it. Read-only here.
 * - build/icons/win/**  Windows icons are expected to be full-bleed; leave them.
 *
 * Usage
 * -----
 *   node scripts/generate-mac-icon.js                  # full run (needs macOS + iconutil)
 *   node scripts/generate-mac-icon.js --preview-only   # only write preview-1024.png
 *   node scripts/generate-mac-icon.js --inset-ratio=0.86
 *
 * On a non-darwin host the full run cannot work (iconutil is macOS-only), so it
 * degrades to writing the preview and exits 0 — local dev packaging must never
 * be blocked by this step. Callers that need strictness should check the return
 * value of generateMacIcon():
 *
 *   { status: 'generated' | 'preview-only' | 'skipped-non-darwin', ... }
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PROJECT_ROOT = path.join(__dirname, '..');
const ICON_DIR = path.join(PROJECT_ROOT, 'build', 'icons');
const SRC_PNG = path.join(ICON_DIR, 'png', '1024x1024.png');
const MAC_DIR = path.join(ICON_DIR, 'mac');
const ICONSET_DIR = path.join(MAC_DIR, 'icon.iconset');
const ICNS_PATH = path.join(MAC_DIR, 'icon.icns');
const PREVIEW_PATH = path.join(MAC_DIR, 'preview-1024.png');

const CANVAS = 1024;
// 824 / 1024 — Apple's macOS icon grid: artwork body occupies 824 of 1024 px,
// leaving ~100 px of transparent margin on every side.
const DEFAULT_INSET_RATIO = 824 / CANVAS;
// Opaque-area sanity window. Full-bleed source is ~97%; at 824 it lands near 63%.
const OPAQUE_AREA_MIN = 0.55;
const OPAQUE_AREA_MAX = 0.72;

// iconutil rejects an iconset that is missing any of these. Several entries
// share a pixel size (16x16@2x == 32x32, etc.) but must exist as separate files.
const ICONSET_ENTRIES = [
  { name: 'icon_16x16.png', size: 16 },
  { name: 'icon_16x16@2x.png', size: 32 },
  { name: 'icon_32x32.png', size: 32 },
  { name: 'icon_32x32@2x.png', size: 64 },
  { name: 'icon_128x128.png', size: 128 },
  { name: 'icon_128x128@2x.png', size: 256 },
  { name: 'icon_256x256.png', size: 256 },
  { name: 'icon_256x256@2x.png', size: 512 },
  { name: 'icon_512x512.png', size: 512 },
  { name: 'icon_512x512@2x.png', size: CANVAS },
];

function parseArgs(argv) {
  let insetRatio = DEFAULT_INSET_RATIO;
  let previewOnly = false;

  for (const arg of argv) {
    if (arg === '--preview-only') {
      previewOnly = true;
      continue;
    }
    const match = /^--inset-ratio=(.+)$/.exec(arg);
    if (match) {
      const parsed = Number.parseFloat(match[1]);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 1) {
        throw new Error(`--inset-ratio must be a number in (0, 1), got: ${match[1]}`);
      }
      insetRatio = parsed;
    }
  }

  return { insetRatio, previewOnly };
}

function transparentBackground() {
  return { r: 0, g: 0, b: 0, alpha: 0 };
}

/**
 * Build the spec-compliant 1024x1024 master buffer: the source artwork scaled to
 * `inner` px and centred on a transparent 1024 canvas.
 */
async function buildMasterBuffer(sharp, insetRatio) {
  const inner = Math.round(CANVAS * insetRatio);

  const scaled = await sharp(SRC_PNG)
    .resize(inner, inner, {
      fit: 'contain',
      kernel: 'lanczos3',
      background: transparentBackground(),
    })
    .png()
    .toBuffer();

  return sharp({
    create: {
      width: CANVAS,
      height: CANVAS,
      channels: 4,
      background: transparentBackground(),
    },
  })
    .composite([{ input: scaled, gravity: 'centre' }])
    .png()
    .toBuffer();
}

/**
 * Read the master back and assert the margins really are transparent and the
 * artwork really was scaled down. Without this a silent resize regression would
 * ship a wrong icon and nobody would notice until someone eyeballed a Dock.
 */
async function verifyMaster(sharp, masterBuffer, insetRatio) {
  const { data, info } = await sharp(masterBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  if (width !== CANVAS || height !== CANVAS) {
    throw new Error(`master is ${width}x${height}, expected ${CANVAS}x${CANVAS}`);
  }

  const alphaAt = (x, y) => data[(y * width + x) * channels + 3];

  // Corners must be fully transparent — half of the problem was that they were.
  const corners = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  for (const [x, y] of corners) {
    const alpha = alphaAt(x, y);
    if (alpha !== 0) {
      throw new Error(`corner (${x},${y}) alpha=${alpha}, expected 0`);
    }
  }

  // Sample well inside the margin band. With insetRatio 0.8047 the artwork body
  // starts at px 100, so px 50 along an edge is guaranteed to be margin.
  const marginProbe = Math.floor((CANVAS - CANVAS * insetRatio) / 4);
  const marginSamples = [
    [Math.floor(width / 2), marginProbe],
    [marginProbe, Math.floor(height / 2)],
  ];
  for (const [x, y] of marginSamples) {
    const alpha = alphaAt(x, y);
    if (alpha !== 0) {
      throw new Error(
        `margin sample (${x},${y}) alpha=${alpha}, expected 0 — artwork is not inset`
      );
    }
  }

  let opaque = 0;
  for (let i = 3; i < data.length; i += channels) {
    if (data[i] > 128) opaque += 1;
  }
  const opaqueRatio = opaque / (width * height);
  if (opaqueRatio < OPAQUE_AREA_MIN || opaqueRatio > OPAQUE_AREA_MAX) {
    throw new Error(
      `opaque area ${(opaqueRatio * 100).toFixed(1)}% is outside ` +
        `${(OPAQUE_AREA_MIN * 100).toFixed(0)}%-${(OPAQUE_AREA_MAX * 100).toFixed(0)}% — insetRatio ${insetRatio} looks wrong`
    );
  }

  return { opaqueRatio, inner: Math.round(CANVAS * insetRatio) };
}

async function writeIconset(sharp, masterBuffer) {
  fs.rmSync(ICONSET_DIR, { recursive: true, force: true });
  fs.mkdirSync(ICONSET_DIR, { recursive: true });

  // Two entries often share a pixel size; render each size once and reuse.
  const bySize = new Map();
  for (const { name, size } of ICONSET_ENTRIES) {
    if (!bySize.has(size)) {
      bySize.set(
        size,
        size === CANVAS
          ? masterBuffer
          : await sharp(masterBuffer).resize(size, size, { kernel: 'lanczos3' }).png().toBuffer()
      );
    }
    fs.writeFileSync(path.join(ICONSET_DIR, name), bySize.get(size));
  }

  return bySize.size;
}

function runIconutil() {
  // iconutil 强制校验 -o 的扩展名必须是 .icns，写成 icon.icns.new 会直接报
  // "The file extension must equal icns." 并退出。临时名必须保留 .icns 后缀。
  const tmpIcns = path.join(MAC_DIR, 'icon.new.icns');
  fs.rmSync(tmpIcns, { force: true });

  const result = spawnSync('iconutil', ['-c', 'icns', ICONSET_DIR, '-o', tmpIcns], {
    encoding: 'utf-8',
  });

  if (result.error) {
    throw new Error(`iconutil could not be executed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `iconutil failed (exit ${result.status}): ${(result.stderr || result.stdout || '').trim()}`
    );
  }
  if (!fs.existsSync(tmpIcns) || fs.statSync(tmpIcns).size < 1024) {
    throw new Error('iconutil reported success but produced no usable icon.icns');
  }

  return tmpIcns;
}

function installIcns(tmpIcns) {
  const backupPath = `${ICNS_PATH}.backup`;

  if (fs.existsSync(ICNS_PATH)) {
    fs.rmSync(backupPath, { force: true });
    fs.renameSync(ICNS_PATH, backupPath);
  }

  try {
    fs.renameSync(tmpIcns, ICNS_PATH);
    fs.rmSync(backupPath, { force: true });
  } catch (error) {
    // Put the previous icon back rather than leaving the repo without one.
    if (fs.existsSync(backupPath) && !fs.existsSync(ICNS_PATH)) {
      fs.renameSync(backupPath, ICNS_PATH);
    }
    throw error;
  }

  return fs.statSync(ICNS_PATH).size;
}

/**
 * Generate build/icons/mac/icon.icns (and preview-1024.png).
 *
 * Always resolves; never throws for "this host cannot build an icns". Throws
 * only for genuine failures (missing source, bad resize, iconutil error), so an
 * electron-builder hook can let those abort the build.
 */
async function generateMacIcon(options = {}) {
  const insetRatio = options.insetRatio ?? DEFAULT_INSET_RATIO;
  const previewOnly = options.previewOnly ?? false;

  const sharp = require('sharp');

  if (!fs.existsSync(SRC_PNG)) {
    throw new Error(`source icon not found: ${SRC_PNG}`);
  }
  fs.mkdirSync(MAC_DIR, { recursive: true });

  console.log(`[mac-icon] source: ${path.relative(PROJECT_ROOT, SRC_PNG)}`);
  console.log(`[mac-icon] inset ratio: ${insetRatio} (artwork ${Math.round(CANVAS * insetRatio)}px of ${CANVAS})`);

  const masterBuffer = await buildMasterBuffer(sharp, insetRatio);
  const { opaqueRatio, inner } = await verifyMaster(sharp, masterBuffer, insetRatio);
  console.log(
    `[mac-icon] verified: artwork ${inner}px, opaque area ${(opaqueRatio * 100).toFixed(1)}%, margins transparent`
  );

  fs.writeFileSync(PREVIEW_PATH, masterBuffer);
  console.log(`[mac-icon] preview: ${path.relative(PROJECT_ROOT, PREVIEW_PATH)}`);

  if (previewOnly) {
    return { status: 'preview-only', opaqueRatio, inner };
  }

  if (process.platform !== 'darwin') {
    console.warn(
      `[mac-icon] skipping icns generation: iconutil is macOS-only (host is ${process.platform}). ` +
        'Preview written instead.'
    );
    return { status: 'skipped-non-darwin', opaqueRatio, inner };
  }

  const uniqueSizes = await writeIconset(sharp, masterBuffer);
  console.log(`[mac-icon] iconset: ${ICONSET_ENTRIES.length} entries from ${uniqueSizes} distinct sizes`);

  const tmpIcns = runIconutil();
  fs.rmSync(ICONSET_DIR, { recursive: true, force: true });

  const bytes = installIcns(tmpIcns);
  console.log(`[mac-icon] ✓ ${path.relative(PROJECT_ROOT, ICNS_PATH)} (${bytes} bytes)`);

  return { status: 'generated', opaqueRatio, inner, bytes };
}

async function main() {
  const { insetRatio, previewOnly } = parseArgs(process.argv.slice(2));
  await generateMacIcon({ insetRatio, previewOnly });
}

module.exports = { generateMacIcon, DEFAULT_INSET_RATIO, ICNS_PATH };

if (require.main === module) {
  main().catch(error => {
    console.error(`[mac-icon] ✗ ${error.message}`);
    process.exitCode = 1;
  });
}
