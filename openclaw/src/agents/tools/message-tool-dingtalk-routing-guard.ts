/**
 * 硬闸门：钉钉消息禁止用内置 `message` 工具投向钉钉渠道（2026-09-27 客户机实测上报）。
 *
 * 现场（同一台机器、相隔两分钟的两轮，输入都是「打开钉钉，给陈京发消息说…」）：
 *
 * | 轮次 | 工具 | 结果 |
 * | --- | --- | --- |
 * | 11:44 | `dingtalk-mcp-gateway__dingtalk_call` | 走 MCP、本人身份、真发出去，回执带桥侧补的「发送者：吴慧丽 · 卓世科技（海南）股份有限公司」 |
 * | 11:46 | 内置 `message` | 引擎把收件人解析成**群**会话 `agent:main:dingtalk-connector:group:陈京`，投到一个不存在的群；`outbound/deliver` 仍判 `channel send already succeeded` ⇒ 对方**没收到**，模型照抄「发送状态：成功」 |
 *
 * 两个派生症状同源：没走 MCP ⇒ 返回文本里没有桥侧补的「发送者：」行 ⇒ 回执退化成提示词
 * 兜底文案「当前连接的钉钉账号」；而「发送状态：成功」是引擎给的信号，模型并没有撒谎。
 *
 * 两轮的**第一个动作完全相同**（都先调 `tool_call` 做工具搜索，`tool_search_code:` 前缀），
 * 区别只在搜索结果选中了谁——这就是「有时候收到有时候收不到」的确切机制。AGENTS.md 托管节
 * 与回执提示词早已写着「发消息禁走引擎内置 message / conversations_send」，但弱模型是先搜再选，
 * 搜出谁顺手用谁，纯提示词约束守不住，所以在工具真正执行前加闸门。
 *
 * **只拦「从非钉钉会话主动往钉钉渠道发」**：在钉钉会话里回复用户（用户在钉钉里 @机器人）
 * 走的就是这条 message 通道，必须放行，否则机器人直接哑掉。
 */
import { MessageActionDeniedError } from "../../infra/outbound/message-action-denial.js";
import { normalizeMessageChannel } from "../../utils/message-channel.js";

/**
 * 钉钉渠道 id。`dingtalk-connector` 是插件注册的正式 id（实测 sessionKey
 * `agent:main:dingtalk-connector:group:<target>` 用的就是它）；`dingtalk` 是模型
 * 自己可能写出的简写，一并认。两者都不在 `channels/ids.ts` 的内置表里，
 * `normalizeMessageChannel` 会原样保留，所以集合匹配是可靠的。
 */
const DINGTALK_OUTBOUND_CHANNELS = new Set(["dingtalk-connector", "dingtalk"]);

/** 逃生门：仅本地诊断用，置 1 时闸门放行。产品流程不依赖它。 */
const BYPASS_ENV = "OPENCLAW_ALLOW_MESSAGE_TO_DINGTALK";

export function isDingTalkOutboundChannel(raw?: string | null): boolean {
  const normalized = normalizeMessageChannel(raw);
  return normalized !== undefined && DINGTALK_OUTBOUND_CHANNELS.has(normalized);
}

function buildDenialText(targetChannel: string): string {
  return [
    `Message blocked: 钉钉消息必须走产品内的钉钉 MCP 通道，不能用内置 message 工具发送（命中：目标渠道 ${targetChannel}）。`,
    "",
    "内置 message 发钉钉会经 dingtalk-connector 渠道以机器人身份投递，收件人还会被解析成不存在的群会话",
    "（实测 sessionKey: agent:main:dingtalk-connector:group:<收件人>）——消息实际没送达，引擎却回报发送成功，",
    "回执还会因为拿不到桥侧补的「发送者：」行而退化成占位文案，用户会当成故障上报。",
    "",
    "请改用：① dingtalk_list_servers 扫出暴露聊天能力的 server → ② dingtalk_get_tool_schema 取该工具参数 → " +
      '③ dingtalk_call 调 send_direct_message_as_user（私聊）/ send_message_as_user（群聊）/ send_personal_message，' +
      'args 必须带 clawType: "ai"，否则消息缺少「通过AI发送」角标。',
    "若工具列表里没有钉钉 MCP 工具，说明钉钉未连接：如实告知用户并指引到「连接器」页重新连接，不要用内置 message 代替发送。",
  ].join("\n");
}

/**
 * 判定本次 message 调用是否要拦。命中即返回可读的拒绝错误，否则返回 null。
 *
 * `targetChannel` 传引擎解析后的最终渠道（`scope.channel`，已涵盖模型传的 channel、
 * target 前缀与 fallback），`currentChannelProvider` 传本次运行所在会话的渠道。
 */
export function resolveDingTalkConnectorOutboundDenial(params: {
  targetChannel?: string | null;
  currentChannelProvider?: string | null;
}): MessageActionDeniedError | null {
  if (process.env[BYPASS_ENV] === "1") {
    return null;
  }
  if (!isDingTalkOutboundChannel(params.targetChannel)) {
    return null;
  }
  // 回复钉钉会话本身（用户 @机器人）必须放行，否则机器人不会回话。
  if (isDingTalkOutboundChannel(params.currentChannelProvider)) {
    return null;
  }
  return new MessageActionDeniedError(
    buildDenialText(String(params.targetChannel)),
    "dingtalk_connector_outbound_denied",
    "message-routing:dingtalk-mcp-only",
  );
}