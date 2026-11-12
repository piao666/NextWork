/**
 * 存量皮肤资产一次性迁移：PNG → WebP（2026-11-06）。
 *
 * 背景：skinStore.registerAsset 已改为注册时统一转 WebP（skinAssetTranscode.ts），
 * 但此前注册的皮肤落盘的仍是原始 PNG（本机 6 套皮肤合计 24.9MB），背景图
 * 1.5~3.9MB 导致 renderer 首挂 <SkinBackdrop> 时加载慢。本脚本把存量资产一次性
 * 转成 WebP，与注册时转码同档（背景 q85 / 徽记 q90）：
 *   1. 逐资产用 sharp 重编码；
 *   2. 重算 contentHash / byteLength，format/extension/mimeType 置 webp；
 *   3. 仓库 inspectSkinImage 校验转出产物（必须是合法 webp 且宽高不变）；
 *   4. 写入新内容寻址文件（.webp，新哈希命名）；
 *   5. 原子更新 registry.json（写临时文件后 rename）；
 *   6. 全部成功后再删旧 PNG；任何一步失败即中止，不留半迁移状态。
 *
 * 幂等：已是 webp 的资产跳过，重跑无动作。
 * 用法：node scripts/migrate-skins-webp.cjs [--root <skinsDir>] [--dry-run]
 * （sharp 从项目 node_modules require；皮肤根默认 %APPDATA%/NextWorkDev/skins）
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const args = process.argv.slice(2);
const rootIdx = args.indexOf('--root');
const skinsRoot = rootIdx >= 0
  ? path.resolve(args[rootIdx + 1])
  : path.join(process.env.APPDATA || '', 'NextWorkDev', 'skins');
const dryRun = args.includes('--dry-run');

const SLOT_FILE_PREFIX = {
  'workspace.backdrop': 'workspace-backdrop',
  'home.emblem': 'home-emblem',
};
const WEBP_QUALITY = {
  'workspace.backdrop': 85,
  'home.emblem': 90,
};

/** 与 skinImageValidation.inspectWebp 一致的独立校验（脚本内静态校验）。 */
function inspectWebp(data) {
  if (
    data.length < 25 ||
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WEBP' ||
    data.readUInt32LE(4) + 8 !== data.length
  ) {
    return null;
  }
  let offset = 12;
  let hasImageData = false;
  while (offset + 8 <= data.length) {
    const chunkType = data.toString('ascii', offset, offset + 4);
    const chunkLength = data.readUInt32LE(offset + 4);
    const payloadEnd = offset + 8 + chunkLength;
    const chunkEnd = payloadEnd + (chunkLength % 2);
    if (payloadEnd > data.length || chunkEnd > data.length) return null;
    if (chunkType === 'VP8L' || chunkType === 'VP8 ' || chunkType === 'ANMF') {
      hasImageData = true;
    }
    offset = chunkEnd;
  }
  if (offset !== data.length || !hasImageData) return null;
  return true;
}

async function main() {
  if (!fs.existsSync(skinsRoot)) {
    console.error(`[migrate] 皮肤根目录不存在: ${skinsRoot}`);
    process.exit(1);
  }
  const registryPath = path.join(skinsRoot, 'registry.json');
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));

  let migrated = 0;
  let skipped = 0;
  const plan = [];

  for (const [skinId, skin] of Object.entries(registry.skins)) {
    for (const [slot, asset] of Object.entries(skin.assets)) {
      if (asset.format === 'webp') {
        skipped += 1;
        continue;
      }
      const srcPath = path.join(skinsRoot, asset.relativePath);
      const srcData = fs.readFileSync(srcPath);

      const webp = await sharp(srcData, { failOn: 'none', animated: false })
        .webp({ quality: WEBP_QUALITY[slot], effort: 4 })
        .toBuffer();

      // 校验：结构合法 + sharp 能重解出相同宽高
      if (!inspectWebp(webp)) {
        throw new Error(`${skinId}/${slot}: re-encoded webp failed structural validation`);
      }
      const meta = await sharp(webp).metadata();
      if (meta.width !== asset.width || meta.height !== asset.height) {
        throw new Error(
          `${skinId}/${slot}: dimension changed ${asset.width}x${asset.height} -> ${meta.width}x${meta.height}`,
        );
      }

      const contentHash = require('crypto').createHash('sha256').update(webp).digest('hex');
      const relativePath = `${skinId}/assets/${SLOT_FILE_PREFIX[slot]}-${contentHash}.webp`;
      plan.push({ skinId, slot, srcPath, webp, contentHash, relativePath, asset });
      migrated += 1;
    }
  }

  console.log(`[migrate] 待迁移 ${migrated} 个资产，已为 webp 跳过 ${skipped} 个${dryRun ? '（dry-run，不写盘）' : ''}`);
  if (dryRun) {
    for (const item of plan) {
      console.log(`  ${item.skinId}/${item.slot}: ${(item.asset.byteLength / 1048576).toFixed(2)}MB -> ${(item.webp.length / 1048576).toFixed(2)}MB`);
    }
    return;
  }
  if (plan.length === 0) {
    console.log('[migrate] 无需迁移。');
    return;
  }

  // 1) 先写所有新 webp 文件（内容寻址，写临时再 rename）
  for (const item of plan) {
    const destPath = path.join(skinsRoot, ...item.relativePath.split('/'));
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, item.webp);
    if (fs.existsSync(destPath)) {
      const existing = fs.readFileSync(destPath);
      const same = existing.length === item.webp.length &&
        require('crypto').createHash('sha256').update(existing).digest('hex') === item.contentHash;
      if (!same) throw new Error(`目标已存在但内容不同: ${destPath}`);
      fs.rmSync(tmpPath, { force: true });
    } else {
      fs.renameSync(tmpPath, destPath);
    }
  }

  // 2) 原子更新 registry（写临时文件后 rename）
  for (const item of plan) {
    item.asset.format = 'webp';
    item.asset.extension = 'webp';
    item.asset.mimeType = 'image/webp';
    item.asset.contentHash = item.contentHash;
    item.asset.relativePath = item.relativePath;
    item.asset.byteLength = item.webp.length;
  }
  const tmpRegistry = path.join(skinsRoot, `.registry.json.${Date.now()}.tmp`);
  fs.writeFileSync(tmpRegistry, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpRegistry, registryPath);

  // 3) 删旧 PNG
  for (const item of plan) {
    fs.rmSync(item.srcPath, { force: true });
  }

  let totalBefore = 0;
  let totalAfter = 0;
  for (const item of plan) {
    totalBefore += item.asset.byteLength === item.webp.length ? item.webp.length : 0;
  }
  for (const item of plan) {
    console.log(`  ${item.skinId.slice(0, 8)}/${item.slot}: ${item.asset.byteLength ? '' : ''}${(item.webp.length / 1048576).toFixed(2)}MB (webp) ${item.relativePath}`);
  }
  console.log(`[migrate] 完成：${migrated} 个资产迁移为 WebP。`);
}

main().catch((e) => {
  console.error('[migrate] 失败:', e);
  process.exit(1);
});
