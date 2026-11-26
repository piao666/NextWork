/**
 * 引擎往 transcript 里写助手行时用的**伪 model 名** —— 是记账标记，不是真实模型。
 *
 * 引擎源码（openclaw）里这套标记的定义与判据：
 *   - `src/shared/transcript-only-openclaw-assistant.ts` 的
 *     `OPENCLAW_DELIVERY_MIRROR_MODEL = "delivery-mirror"`；
 *   - `src/agents/embedded-agent-subscribe.handlers.messages.stream.ts` 的
 *     `provider === "openclaw" && (model === "delivery-mirror" || model === "gateway-injected")`；
 *   - `src/sessions/background-session-result.ts` 的
 *     `AUTOMATION_RESULT_MODEL = "automation-result"`。
 *
 * 什么时候会出现这类行：模型这一轮调了 `message` 工具（内置外发工具）把回复投递出去，
 * 引擎会把投递结果回写成一条助手镜像行，`provider="openclaw"`、`model="delivery-mirror"`；
 * `gateway-injected` 是网关注入的行，同一类。
 *
 * ⚠️ `automation-result` 与前两个**用途不同，处理方式必须一致但依据不同**：
 * 它是定时任务后台跑完后，引擎把结果提交进已有会话时写的 `model` 字段
 * （`commitBackgroundResultToSession`）。引擎注释明确说这是**真实对话产出**，
 * 故意留在 delivery-mirror 过滤集之外（`background-session-result.ts:20-22`）——
 * 所以客户端**只能剥掉它的 `model` 字段，绝不能整行丢弃**，否则 cron 结果正文
 * 会一起消失。所幸本仓两道拦点本来就只拦 model、保留正文，把它加进白名单即可。
 *
 * 2026-11-25 线上 1.1.43 报障：定时任务「周报草稿」跑完（19:39），后台结果
 * 19:40 落进会话，消息底部的模型名位置显示字面量「automation-result」——
 * 用户原话「底部输出的模型名未在已有模型列表中」。根因就是白名单漏了这一个。
 *
 * ⚠️ 为什么本仓必须自己拦（2026-09-28 用户实机报「这块底下的模型名词呢」）：
 * 引擎自己的 `chat.history` 会藏掉**裸**镜像行，但**保留 message-tool 镜像行**
 * （引擎侧测试名：`chat.history hides raw delivery-mirror rows but keeps message-tool mirrors`），
 * 所以本仓从 chat.history 回灌历史时能捞到它，并且把它那个伪 `model` 一起捞了回来：
 *   openclawHistory.extractGatewayHistoryEntry（取 message.model，不判别）
 *   → openclawCronRunHistorySync.buildCronRunHistoryEntries（写 metadata.model）
 *   → AssistantMessageMeta → getMessageModelLabel（原样显示在消息底下）
 * 用户看到的就不是模型名，而是字面量「delivery-mirror」。
 *
 * ⚠️ 判据只认引擎这套**具名标记**，**不要**扩成「过滤所有看起来不像模型名的串」：
 * 真实模型名里连字符、下划线、数字、点号都很常见（deepseek-v4-flash-0731、
 * qwen3.6-flash、MiniMax-M2.5），拿形状做判据必然误伤。
 *
 * 拦点有两处，缺一不可 —— 入口拦新的、展示层拦已经落库的旧脏值：
 *   1. `src/main/libs/openclawHistory.ts` 的 extractGatewayHistoryEntry（所有历史回灌的公共入口）；
 *   2. `src/renderer/components/cowork/messageDisplayUtils.ts` 的 getMessageModelLabel。
 * 只做入口，用户会话里**已经存下来**的那条脏值不会自愈，模型名位置会一直写着
 * 「delivery-mirror」。
 */

export const OPENCLAW_DELIVERY_MIRROR_MODEL = 'delivery-mirror';
export const OPENCLAW_GATEWAY_INJECTED_MODEL = 'gateway-injected';
export const OPENCLAW_AUTOMATION_RESULT_MODEL = 'automation-result';

const OPENCLAW_BOOKKEEPING_MODEL_NAMES: ReadonlySet<string> = new Set([
  OPENCLAW_DELIVERY_MIRROR_MODEL,
  OPENCLAW_GATEWAY_INJECTED_MODEL,
  OPENCLAW_AUTOMATION_RESULT_MODEL,
]);

/**
 * 这个 model 值是不是引擎的记账标记（而非真实模型名）。
 * 非字符串、空串一律返回 false —— 调用方拿到的都是「可以照常当模型名用」的语义。
 */
export const isOpenClawBookkeepingModel = (model: unknown): boolean => {
  return typeof model === 'string' && OPENCLAW_BOOKKEEPING_MODEL_NAMES.has(model.trim());
};