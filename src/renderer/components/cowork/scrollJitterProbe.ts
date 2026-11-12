/**
 * 滚动跳动临时探针（2026-11-07「向上滑动页面跳动」定位用）。
 *
 * 现象：已完成的历史会话里上下滚动，对话区整块跳动（录屏 t=3.6~15.3s，
 * 帧间变化覆盖 rows 80-471 即几乎整个对话区，且该会话并非流式中）。
 *
 * 落盘通道只有 renderer → main 的 `log:fromRenderer`；renderer 自己的
 * console.* 不会进 main-*.log，所以这里统一走它，tag 固定 `ScrollJitter`，
 * 定位完 `grep "ScrollJitter"` 一把捞。
 *
 * 用法：`probeScrollJitter('...')` 无条件记；`probeScrollJitterThrottled(key, '...')`
 * 按 key 限流（默认 200ms），用于 scroll 这种每帧都来的事件。
 *
 * 定位结束后：删掉本文件 + `grep -rn ScrollJitter src/` 的调用点。
 */

type ProbeLevel = 'debug' | 'info';

const THROTTLE_STATE = new Map<string, number>();

/** 节流窗口（ms）。滚动事件 60fps，短于一帧的多次记录没有额外信息量。 */
const DEFAULT_THROTTLE_MS = 200;

const emit = (level: ProbeLevel, message: string): void => {
  console.debug(`[ScrollJitter] ${message}`);
  try {
    window.electron?.log?.fromRenderer?.(level, 'ScrollJitter', message);
  } catch {
    // 探针本身绝不能抛异常影响滚动
  }
};

export const probeScrollJitter = (message: string): void => {
  emit('debug', message);
};

/**
 * 同一 key 在 windowMs 内只记第一条；被压掉的次数累计到下一次真正记的时候。
 * 这样既能看出方向，又不会把日志刷爆。
 */
export const probeScrollJitterThrottled = (
  key: string,
  buildMessage: () => string,
  windowMs: number = DEFAULT_THROTTLE_MS,
): void => {
  const now = Date.now();
  const last = THROTTLE_STATE.get(key);
  if (last !== undefined && now - last < windowMs) return;
  THROTTLE_STATE.set(key, now);
  emit('debug', buildMessage());
};

/** 复位节流状态（切会话时调用，避免上一会话的最后时间戳压住新会话第一条）。 */
export const resetScrollJitterThrottle = (): void => {
  THROTTLE_STATE.clear();
};
