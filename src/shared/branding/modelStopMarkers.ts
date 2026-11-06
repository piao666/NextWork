/**
 * 模型自身泄出的 RL 停止标记（内部训练用 stop token 落进了生成正文）。
 *
 * 现场（2026-11-04 客户机 c8ab49c5，glm-5.3 / openai-completions 通道）：
 * 助手回复正常收尾后多吐了一行 `<PUNISH_STOP>`，引擎原样透传进 transcript，
 * 客户端四条正文来路 + chat.history 回灌都没有剥，`<PUNISH_STOP>` 一路漏到
 * 界面末尾。本仓全仓 grep 零命中 —— 这不是我们注入的标记，是上游模型行为。
 *
 * ⚠️ 判据只认**具名标记**，不要扩成「剥一切形如 XML 的停止词」：正文里合法的
 * 尖括号标记（frontmatter、HTML 注释）都可能被形状判据误伤。上游再泄新标记时，
 * 往 MODEL_STOP_MARKER_NAMES 里加名字，不改判据形状。
 *
 * 拦点两处，与 openclawModelMarkers 的「入口 + 展示层」双拦点纪律一致：
 *   1. 入口：openclawAssistantText 的 stripToolCallXmlFromAssistantText ——
 *      正文五条来路（agent 流式 / chat.delta / chat.final / history 兜底 /
 *      纯 chat.history 回灌）加 thinking、子代理、cron 全都汇到它；
 *   2. 展示层：assistantDisplayText 的 formatAssistantDisplayText ——
 *      已经落库的旧脏值不会自愈，渲染时再剥一次。
 */

/** 具名停止标记（全大写字面量，大小写敏感）。 */
const MODEL_STOP_MARKER_NAMES = ['PUNISH_STOP'] as const;

const MODEL_STOP_MARKER_TAIL_RE = new RegExp(
  `(?:\\s*<\\s*(?:${MODEL_STOP_MARKER_NAMES.join('|')})\\s*>\\s*)+$`,
);

/**
 * 代码区（围栏块与行内 code）。行内是真实的保护场景：句尾的
 * 「触发词是 `<PUNISH_STOP>`」是在讨论这个标记，不是泄漏，不能剥。
 * 围栏内的标记按定义不可能同时是文本尾部（闭合 ``` 一定排在它后面），
 * 一并算上只是防御正则前导空白起点落入围栏的边缘形态，无害。
 */
const CODE_REGION_RES = [/```[\s\S]*?```/g, /`[^`\n]*`/g];

const isInsideCodeRegion = (text: string, index: number): boolean => {
  for (const pattern of CODE_REGION_RES) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0;
      if (index >= start && index < start + match[0].length) return true;
    }
  }
  return false;
};

/**
 * 剥掉正文**尾部**的模型停止标记（连同它前后的空白）。
 *
 * 只剥尾部：停止标记按定义出现在生成结束处；出现在中段/开头说明模型在正文里
 * 讨论（或引用）这个标记，那是用户要看的内容，不动。
 *
 * 没匹配到就原样返回，不额外 trim，保证「剥除函数不改变干净文本」的字节
 * 一致性 —— 流式逐字推进时从不剥跳到整段剥，没有中间误删态。
 */
export function stripModelStopMarkerTail(text: string): string {
  if (!text) return text;
  const match = MODEL_STOP_MARKER_TAIL_RE.exec(text);
  if (!match) return text;
  if (isInsideCodeRegion(text, match.index ?? 0)) return text;
  return text.slice(0, match.index ?? 0);
}
