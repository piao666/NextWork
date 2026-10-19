/**
 * chat.history 的单条文本上限。
 *
 * 引擎的显示投影默认把超过 8000 字符的正文砍成 `前 8000 字\n...(truncated)...`
 * （引擎侧 DEFAULT_CHAT_HISTORY_TEXT_MAX_CHARS；且 resolveEffectiveChatHistoryMaxChars
 * 的第一个参数带下划线，cfg 被忽略，不显式传这个参数就永远是 8000）。
 *
 * 后果不只是「显示不好看」：syncFinalAssistantWithHistory 会拿这条被截断的历史去覆盖
 * 已经落库的完整正文，把 8545 字符的正确内容改成 8018 字符的截断版，并把这个
 * `...(truncated)...` 永久写进本地库（2026-10-12 用户会话实测，同一会话里 88 条
 * assistant 消息都停在精确的 8018）。所以凡是会把正文写进本地库或显示给用户的
 * chat.history 调用，都必须显式传这个上限。
 *
 * 取值必须 ≤ 500000：引擎 ChatHistoryParamsSchema 里 maxChars 的
 * `maximum: 500_000`，超一个字整条请求就被网关判 INVALID_REQUEST
 * （`invalid chat.history params: at /maxChars: must be <= 500000`）。
 * 不能照搬 chat.message 那条路径的 1e6 —— 那是另一个 schema，没有这个约束。
 * 曾经取 1e6 导致所有传了这个参数的调用全被打回，其中 syncFinalAssistantWithHistory
 * 是 cron isolated run 唯一的正文兜底（2026-10-12 18:24 起所有兜底全失败，无关照的
 * 定时任务被写成 silent completion，会话 completed 但正文为空）。
 *
 * 500000 已经远高于引擎默认投影的 8000，足够避开上面的截断；引擎侧另有 6MB 的
 * maxChatHistoryMessagesBytes 对整页历史兜底。仅仅判断「历史里有没有消息」的调用不需要传。
 */
export const CHAT_HISTORY_TEXT_MAX_CHARS = 500_000;