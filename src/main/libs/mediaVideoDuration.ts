/**
 * 视频生成「时长」参数的归一化与实际时长读取。
 *
 * ## 为什么需要（2026-12-03 现场 902972c1，Win 测试机 1.2.1）
 *
 * 用户要「4 秒小猫捉鱼」的视频。工具 schema 规定的参数名是 `durationSeconds`，
 * 模型却传了 `duration: 4`。这个名字不在 schema 里，插件和主进程都只读
 * `durationSeconds`，于是 4 秒被静默丢弃：请求发到上游时没带时长，豆包 seedance
 * 用了默认的约 5 秒；工具结果里也没有时长，模型的最终回复还照着用户的要求写
 * 「时长4秒」。
 *
 * 这里做两件事：
 * 1. 把模型常写错的名字统一认出来，并且只认能发给上游的值（1-60 的整数）。
 * 2. 从落盘的 mp4 里读出真实时长，让模型按事实汇报，而不是照抄用户要求。
 */

/** 模型可能用来表示「视频时长（秒）」的参数名。规范名排在最前，优先级最高。 */
const DURATION_SECONDS_ALIASES = ['durationSeconds', 'duration_seconds', 'duration'] as const;

/** 与插件 schema 的 `minimum` / `maximum` 对齐；-1 表示交给上游决定，不在这里返回。 */
const DURATION_SECONDS_MIN = 1;
const DURATION_SECONDS_MAX = 60;

/**
 * 从工具入参里取出时长（秒）。
 *
 * - 没有时长相关参数、或值为 -1（自动）时返回 `undefined`，上游会用自己的默认时长；
 * - `durationSeconds` / `duration_seconds` / `duration` 都认，规范名优先；
 * - 返回值一定是 1-60 的整数；非法值跳过，继续看下一个别名。
 */
export function readRequestedVideoDurationSeconds(
  args: Record<string, unknown>,
): number | undefined {
  for (const key of DURATION_SECONDS_ALIASES) {
    const value = args[key];
    if (typeof value !== 'number' && typeof value !== 'string') continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) continue;
    const rounded = Math.round(seconds);
    if (rounded < DURATION_SECONDS_MIN || rounded > DURATION_SECONDS_MAX) continue;
    return rounded;
  }
  return undefined;
}

const readUInt32BE = (buffer: Buffer, offset: number): number => buffer.readUInt32BE(offset);
const readUInt64BE = (buffer: Buffer, offset: number): number => {
  const high = buffer.readUInt32BE(offset);
  const low = buffer.readUInt32BE(offset + 4);
  return high * 0x100000000 + low;
};

/**
 * 从 mp4 字节里读出时长（秒）。读不到（不是 mp4、没有 moov/mvhd）时返回 `undefined`。
 *
 * 只解析 box 头和 `mvhd`，不依赖 ffprobe：应用包里没有这个可执行文件，
 * 而这里只需要 `timescale` 和 `duration` 两个字段。
 */
export function readMp4DurationSeconds(buffer: Buffer): number | undefined {
  type Box = { type: string; start: number; end: number };

  const listBox = (start: number, end: number): Box[] => {
    const boxes: Box[] = [];
    let offset = start;
    // 最多扫 4096 个 box，防止畸形文件在这里打转。
    for (let guard = 0; guard < 4096; guard += 1) {
      if (offset + 8 > end) break;
      let size = readUInt32BE(buffer, offset);
      const type = buffer.toString('latin1', offset + 4, offset + 8);
      let headerSize = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        size = readUInt64BE(buffer, offset + 8);
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (!Number.isFinite(size) || size < headerSize) break;
      const boxEnd = Math.min(offset + size, end);
      boxes.push({ type, start: offset + headerSize, end: boxEnd });
      offset = boxEnd;
    }
    return boxes;
  };

  const readMvhd = (box: Box): number | undefined => {
    if (box.start + 4 > box.end) return undefined;
    const version = buffer[box.start];
    if (version === 1) {
      if (box.start + 32 > box.end) return undefined;
      const timescale = readUInt32BE(buffer, box.start + 20);
      const duration = readUInt64BE(buffer, box.start + 24);
      return timescale > 0 ? duration / timescale : undefined;
    }
    if (box.start + 20 > box.end) return undefined;
    const timescale = readUInt32BE(buffer, box.start + 12);
    const duration = readUInt32BE(buffer, box.start + 16);
    return timescale > 0 ? duration / timescale : undefined;
  };

  for (const box of listBox(0, buffer.length)) {
    // moov 可能很大，但 mvhd 一定是它的第一个子 box，只看前 1024 字节就够。
    if (box.type !== 'moov') continue;
    for (const child of listBox(box.start, Math.min(box.end, box.start + 1024))) {
      if (child.type !== 'mvhd') continue;
      const seconds = readMvhd(child);
      return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
    }
  }
  return undefined;
}

/** 视频真实时长与用户要求差超过这个秒数，就在汇报里明说「与要求不一致」。 */
const DURATION_MISMATCH_TOLERANCE_SECONDS = 0.5;

const formatDurationSeconds = (seconds: number): string => (
  Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
);

/**
 * 生成给模型看的「时长」说明行，放进视频生成成功的工具结果里。
 *
 * - 实际时长和用户要求都有、且相差不大：一行，说明符合要求；
 * - 两者都有、但相差明显：两行，明说实际是多久、要求是多久，并要求模型如实汇报；
 * - 只有实际时长：一行，只报实际时长；
 * - 读不到实际时长：返回空数组，不编造数字。
 */
export function buildVideoDurationReportLines(options: {
  actualSeconds: number | undefined;
  requestedSeconds: number | undefined;
}): string[] {
  const actual = options.actualSeconds;
  const requested = options.requestedSeconds;
  if (actual === undefined || !Number.isFinite(actual) || actual <= 0) return [];

  const actualText = formatDurationSeconds(actual);
  if (requested === undefined || !Number.isFinite(requested)) {
    return [`Actual duration: ${actualText}s.`];
  }

  const requestedText = formatDurationSeconds(requested);
  if (Math.abs(actual - requested) <= DURATION_MISMATCH_TOLERANCE_SECONDS) {
    return [`Actual duration: ${actualText}s (matches the requested ${requestedText}s).`];
  }
  return [
    `Actual duration: ${actualText}s. The user asked for ${requestedText}s, so the video does NOT match the requested duration.`,
    `When you report the result, state the ACTUAL duration (${actualText}s) and say plainly that it differs from the ${requestedText}s the user asked for. Do NOT claim the video is ${requestedText}s. Do NOT generate another video unless the user asks.`,
  ];
}
