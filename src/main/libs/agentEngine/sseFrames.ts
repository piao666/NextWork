/**
 * F4：SSE 分帧。按「空行」切帧，兼容 `\n\n`、`\r\n\r\n` 与裸 `\r\r`，
 * 也兼容 chunk 边界落在 `\r` 与 `\n` 之间（半个换行留在 rest 里等下一个 chunk）。
 *
 * 纯函数、无状态：调用方把上一次返回的 `rest` 拼上新解码的文本再传进来。
 * 流结束时调用 `flushSseRest(rest)` 取尾部没有空行收尾的半帧。
 */

const CRLF_RE = /\r\n|\r/g;

export function splitSseFrames(buffer: string): { frames: string[]; rest: string } {
  // 末尾孤零零的 `\r` 可能是 `\r\n` 的前半，先留着，等下个 chunk 再规范化。
  const heldCr = buffer.endsWith('\r') ? '\r' : '';
  const normalized = (heldCr ? buffer.slice(0, -1) : buffer).replace(CRLF_RE, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  return { frames: parts, rest: rest + heldCr };
}

/** 流结束时：把没有空行收尾的最后一帧也交出来（空白返回 null）。 */
export function flushSseRest(rest: string): string | null {
  const tail = rest.replace(CRLF_RE, '\n').trim();
  return tail ? tail : null;
}
