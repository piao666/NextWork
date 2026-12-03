/**
 * 输入框草稿留痕（2026-12-02「输入框里没发送的字被清空」定位用）。
 *
 * 现场：测试机上一轮还在执行时，用户在输入框打了字但没回车；随后引擎因配置下发
 * 失败硬重启，这一轮报错，输入框里的字不见了。诊断包里查不到任何线索——草稿的
 * 变化此前完全不留痕，主进程只知道「报错了」，不知道输入框当时有什么、是谁清的。
 *
 * 落盘通道只有 renderer → main 的 `log:fromRenderer`；renderer 自己的 console.*
 * 不进 main-*.log，所以这里统一走它。tag 固定 `DraftTrace`，诊断包里
 * `grep "DraftTrace"` 一把捞。
 *
 * 只记「内容被改写」的时刻，不记每次按键：每次按键都记会把日志刷爆，而且定位
 * 「谁清的」只需要改写前后的值。内容只记长度和头尾少量字符，不记全文——草稿是
 * 用户还没发出去的内容，不该整段落盘。
 */

type DraftTraceLevel = 'debug' | 'info';

/** 内容摘要：长度 + 头部少量字符。空串与 null 必须能区分（「存过空」和「没存过」）。 */
const summarize = (text: string | null | undefined): string => {
  if (text === null) return 'null';
  if (text === undefined) return 'undefined';
  if (text.length === 0) return '""(len=0)';
  const head = text.slice(0, 12).replace(/\s+/g, ' ');
  return `"${head}"(len=${text.length})`;
};

const emit = (level: DraftTraceLevel, message: string): void => {
  try {
    window.electron?.log?.fromRenderer?.(level, 'DraftTrace', message);
  } catch {
    // 留痕绝不能影响输入框本身
  }
};

export type DraftTraceEvent =
  | 'restore-from-store'      // 会话 key 变化，用 store 里的草稿重填输入框
  | 'restore-skipped-agent'   // 切数字员工，跳过恢复并清空
  | 'agent-switch-clear'      // 切数字员工，主动清空
  | 'focus-input-clear'       // FocusInput 事件（默认 clear）
  | 'focus-input-set-text'    // FocusInput 事件带 text
  | 'draft-debounced-save'    // 输入后 300ms，写入 store
  | 'submit-optimistic-clear' // 发送时先清空
  | 'submit-rejected-restore' // 发送被拒，把文字放回
  | 'queue-followup-clear'    // 排队跟进提交成功，清空
  | 'steer-clear';            // steer 提交成功，清空

/**
 * 记一次草稿被改写。
 *
 * @param event    谁改的（见 DraftTraceEvent）
 * @param draftKey 输入框当前对应的会话 key（首页为 `__home__`）
 * @param before   改写前输入框里的内容
 * @param after    改写后输入框里的内容
 * @param extra    附加上下文，如当前会话 id、是否正在流式输出
 */
export const traceDraftChange = (
  event: DraftTraceEvent,
  draftKey: string,
  before: string | null | undefined,
  after: string | null | undefined,
  extra: Record<string, unknown> = {},
): void => {
  const context = Object.entries(extra)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
  emit('info', `${event} key=${draftKey} before=${summarize(before)} after=${summarize(after)}${context ? ` ${context}` : ''}`);
};
