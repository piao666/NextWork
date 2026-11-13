/**
 * 可见回答退化成一长串重复字符（例如 251 个「!」）。
 *
 * 引擎侧已经有同族判据（openclaw 的 repetitive-output-recovery.ts）：它认得出
 * 「这一轮的可见回答只是同一两个字符的重复」，并据此重试一次；重试仍退化时
 * 落到 incomplete-turn 终态，用「模型这一轮没有生成回复」替换本轮正文。
 *
 * 但那条链路**替换不了已经流式落库的 assistant 消息**：退化文本在终态到达
 * 之前就通过 agent 流式 / chat.delta / chat.final 写进了本地 store，引擎的替换
 * 只作用于 transcript。2026-11-12 客户机 a4b51ff0 现场（kimi-k2.6，run
 * 5c8d4038）：两次退化各落一条 `isCommentary:true` 的 assistant 消息（251 个
 * 「!」），中间还夹着一条 `isStreaming:true` 的残留，用户界面上就是两三行感叹号。
 *
 * 所以本模块把同一条判据搬到客户端，供错误终态出口清理用。
 *
 * ⚠️ 阈值必须与引擎侧**逐字一致**（见 openclaw 的 repetitive-output-recovery.ts）：
 * 两边判据一旦分叉，引擎认为「这是退化、我重试过了」而客户端认为「这是正常
 * 回答、我留着」，感叹号就还是留在界面上。改这里时对着引擎同改。
 *
 * 判据刻意收得很紧：重复字符在原理上也可以是合法回答（分隔线、ASCII art），
 * 所以只有「够长 **且** 几乎全是同一两个字符」才命中。
 */

/** 短于这个长度一律不当退化 —— 分隔线、`!!!` 之类的正常强调会落在这里。 */
export const REPETITIVE_OUTPUT_MIN_CHARS = 100;
/** 只允许一两种字符（含换行/空白的形态由 trim 后的字符集决定）。 */
export const REPETITIVE_OUTPUT_MAX_DISTINCT_CHARS = 2;
/** 主字符占比下限：留 5% 余量给首尾的标点、空白。 */
export const REPETITIVE_OUTPUT_MIN_DOMINANT_RATIO = 0.95;

/**
 * 这段文本是不是「一长串同一两个字符」。
 *
 * 先 trim 再判：退化输出常常带首尾空白，也可能是「!!!\n!!!\n」这种换行分段。
 * 注意**不**做去重拼接 —— 换行本身算一个字符，两三种字符以内仍然命中。
 */
export function isRepetitiveAssistantText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < REPETITIVE_OUTPUT_MIN_CHARS) return false;
  const counts = new Map<string, number>();
  for (const character of trimmed) {
    const next = (counts.get(character) ?? 0) + 1;
    counts.set(character, next);
    // 超过允许的字符种类就直接退出 —— 正常正文在这个长度上几乎立刻出局。
    if (counts.size > REPETITIVE_OUTPUT_MAX_DISTINCT_CHARS) return false;
  }
  let dominant = 0;
  for (const count of counts.values()) {
    if (count > dominant) dominant = count;
  }
  return dominant / trimmed.length >= REPETITIVE_OUTPUT_MIN_DOMINANT_RATIO;
}
