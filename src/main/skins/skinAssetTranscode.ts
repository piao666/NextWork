import {
  SkinAssetSlot,
  SkinStoreErrorCode,
} from '../../shared/skin/constants';
import sharpModule from 'sharp';
import { inspectWebp, type SkinImageInfo } from './skinImageValidation';

/**
 * 皮肤资产统一转码为 WebP（2026-11-06）。
 *
 * 背景：生图后端产出的 PNG 背景图普遍 1.5~3.9MB、徽记 1.2~1.9MB（存量 6 套
 * 皮肤合计 24.9MB），renderer 首次挂 <SkinBackdrop> 时才首次读盘+解码，
 * 用户看到「先素面、背景慢慢浮出」的空窗（2026-11-06 用户报障）。
 * 头像加载慢当年就是同一配方治好的（scripts/convert-avatars-webp.cjs，
 * 5MB SVG→小 webp），本模块把同一配方落进皮肤资产入库链路。
 *
 * 收益实测（同一份数据）：背景 16.2MB→1.40MB（q85）、徽记 8.7MB→0.67MB（q90），
 * 存量整体 24.9MB→2.1MB（8%）。存储层（skinStore/skinProtocol/registry schema）
 * 本来就允许 webp（SkinAssetFormat.Webp / inspectWebp），转码只动字节，不动协议。
 */

// sharp 是原生模块：vite 主进程 bundle 把它标 external（vite.config.ts
// rollupOptions.external），运行时从 node_modules 加载（asarUnpack 已含
// node_modules/@img/**）。开发态由项目 node_modules 直接解析。
// lazy 加载：skinStore 仅在注册资产时才需要它，避免拖慢主进程启动。
let sharpInstance: typeof sharpModule | null = null;
const getSharp = (): typeof sharpModule => {
  if (!sharpInstance) sharpInstance = require('sharp');
  return sharpInstance;
};

/** 背景 q85、徽记 q90：徽记常带锐利图形与文字，档位略高（与头像脚本 q90 同档）。 */
const WEBP_QUALITY: Record<SkinAssetSlot, number> = {
  [SkinAssetSlot.WorkspaceBackdrop]: 85,
  [SkinAssetSlot.HomeEmblem]: 90,
};

export interface SkinAssetTranscodeResult {
  data: Buffer;
  image: SkinImageInfo;
}

export class SkinAssetTranscodeError extends Error {
  readonly code: string = SkinStoreErrorCode.TranscodeFailed;
  constructor(message: string) {
    super(message);
    this.name = 'SkinAssetTranscodeError';
  }
}

/**
 * 把已通过校验的图像字节重编码为 WebP，并返回重编码后的图像信息。
 * 输入已是 WebP 时原样返回（不二次转码）；转码失败抛 SkinAssetTranscodeError。
 * 不缩放：保持原始分辨率（上游策略已限 ≤8192、≤32M 像素）。
 */
export async function transcodeSkinAssetToWebp(
  data: Buffer,
  image: SkinImageInfo,
  slot: SkinAssetSlot,
): Promise<SkinAssetTranscodeResult> {
  if (image.format === 'webp') {
    return { data, image };
  }
  try {
    const sharp = getSharp();
    // failOn:'none'：上游策略已做完整性校验（inspectSkinImage 验过 chunk/标记/
    // 宽高），这里容忍像素数据截断类的宽容解码（测试用最小合法 PNG 无完整像素
    // 数据，默认档会报 vipspng: libpng read error）。animated:false 禁多帧，
    // 与 inspectWebp 静态图语义一致。
    const encoded = await sharp(data, { failOn: 'none', animated: false })
      .webp({ quality: WEBP_QUALITY[slot], effort: 4 })
      .toBuffer();
    const transcoded = inspectWebpOrThrow(encoded);
    return { data: encoded, image: transcoded };
  } catch (error) {
    if (error instanceof SkinAssetTranscodeError) throw error;
    throw new SkinAssetTranscodeError(
      `Failed to transcode skin asset to WebP: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function inspectWebpOrThrow(data: Buffer): SkinImageInfo {
  const info = inspectWebp(data);
  if (!info) {
    throw new SkinAssetTranscodeError('Re-encoded WebP failed image validation');
  }
  return info;
}
