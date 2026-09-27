/**
 * 硬闸门：钉钉发消息禁止走本机 dws CLI（2026-09-26 用户实测上报）。
 *
 * 现场：模型收到「用钉钉发消息」后读了 dingtalk-chat 技能（技能文档通篇教
 * `dws chat +dm` / `+send-to-group` / `+messages-send`），直接 exec 跑 dws 发送。
 * 后果有两层：
 * 1. 消息不带「通过AI发送」角标——接收方看到的是裸消息；
 * 2. dws 返回里没有 mcp-gw 桥侧补的「发送者：」「群成员数：」字段，模型回执拿不到
 *    内容只能自由发挥，格式退化成「已在 X 发送：> 内容 发送成功 ✅」，而产品规范
 *    要求固定的多行列表回执。
 *
 * AGENTS.md 托管节里早写着「发消息禁走 dws CLI（工具列表里有 dingtalk_call 就必须走
 * 它）」，但弱模型读了技能文档后照样照做——纯提示词约束守不住，所以在命令真正执行前
 * 加闸门：命中即拒绝，并把改道指引回给模型。
 *
 * 只拦「把消息发出去」的子命令；查询类 dws 命令（+chat-messages / +conversation-list
 * / +search-msg / +chat-members-list 等）一律放行。
 */
import type { ExecToolDetails } from "./bash-tools.exec-types.js";
import type { AgentToolResult } from "./runtime/index.js";

/** 逃生门：仅本地诊断用，置 1 时闸门放行。产品流程不依赖它。 */
const BYPASS_ENV = "OPENCLAW_ALLOW_DWS_DINGTALK_SEND";

/**
 * `dws chat` 下「把消息发出去」的 shortcut：
 * - `+dm`：私聊发文本
 * - `+send-to-group`：按群名/ID 发文本
 * - `+messages-send`：高级发送（文件/Bot/Webhook/复杂 @），`+messages-send-card` 归它
 */
const DWS_CHAT_SEND_SHORTCUTS = ["+dm", "+send-to-group", "+messages-send"] as const;

const DWS_EXECUTABLE_RE = /^dws(?:\.(?:cmd|exe|bat))?$/;

/** 按 shell 分隔符切段，避免 `cd x && dws …`、`echo a; dws …` 这类前缀干扰判定。 */
function splitShellSegments(command: string): string[] {
  return command.split(/&&|\|\||[;\n|]/g);
}

/** 取片段里的第一个词，剥掉 `&`、`(`、引号等 shell 装饰。 */
function firstWordOf(segment: string): string | null {
  const trimmed = segment.trim().replace(/^[(&{\s]+/u, "");
  const match = /^["']?([^\s"';&|]+)["']?/u.exec(trimmed);
  return match?.[1] ?? null;
}

function isSendShortcut(value: string): boolean {
  return DWS_CHAT_SEND_SHORTCUTS.some((shortcut) => value.startsWith(shortcut));
}

/**
 * 在一条待执行的命令里找出「用 dws 发钉钉消息」的片段。
 * 命中时返回该片段与被拦的子命令，供拒绝文案指明现场。
 */
export function findDingTalkSendViaDwsCommand(
  command: string,
): { segment: string; shortcut: string } | null {
  for (const segment of splitShellSegments(command)) {
    const head = firstWordOf(segment);
    if (!head) {
      continue;
    }
    const basename = head.split(/[\\/]/u).pop()?.toLowerCase() ?? "";
    if (!DWS_EXECUTABLE_RE.test(basename)) {
      continue;
    }
    const words = segment
      .trim()
      .replace(/^[(&{\s]+/u, "")
      .split(/\s+/u)
      .map((word) => word.replace(/^["']|["']$/gu, "").toLowerCase());
    // words[0] 是 dws 本体，words[1] 是服务名，words[2] 起是子命令。
    if (words[1] !== "chat") {
      continue;
    }
    const subcommand = words[2] ?? "";
    // `dws chat emotion send` 也是把内容发出去。
    if (subcommand === "emotion" && words[3] === "send") {
      return { segment: segment.trim(), shortcut: "emotion send" };
    }
    if (isSendShortcut(subcommand)) {
      return { segment: segment.trim(), shortcut: subcommand };
    }
  }
  return null;
}

/**
 * 构造被拦时的工具结果。形状对齐 gateway 审批拒绝的结果，让模型读到的是
 * 一条可读的文案而不是内部异常。
 */
export function buildDingTalkSendViaDwsDeniedResult(params: {
  command: string;
  shortcut: string;
  cwd: string;
}): AgentToolResult<ExecToolDetails> {
  const text = [
    `Exec blocked: 钉钉发消息必须走产品内的钉钉 MCP 通道，禁止用 dws CLI 发送（命中：dws chat ${params.shortcut}）。`,
    `被拦命令：${params.command}`,
    "",
    "请改用：① dingtalk_list_servers 扫出暴露聊天能力的 server → ② dingtalk_get_tool_schema 取该工具参数 → " +
      "③ dingtalk_call 调 send_direct_message_as_user（私聊）/ send_message_as_user（群聊）/ send_personal_message，" +
      'args 必须带 clawType: "ai"，否则消息缺少「通过AI发送」角标。',
    "dws 发出的消息没有「通过AI发送」角标，回执也拿不到真实发送者与群成员数，用户会当成故障上报。",
    "若工具列表里没有钉钉 MCP 工具，说明钉钉未连接：如实告知用户并指引到「连接器」页重新连接，不要用 dws 代替发送。",
    "查询类 dws 命令（+chat-messages / +conversation-list / +search-msg / +chat-members-list 等）不受此闸门影响。",
  ].join("\n");
  return {
    content: [{ type: "text", text }],
    details: {
      status: "failed",
      exitCode: null,
      durationMs: 0,
      aggregated: text,
      timedOut: false,
      cwd: params.cwd,
    },
  };
}

/** 命中且未开逃生门时返回拒绝结果，否则返回 undefined（继续正常执行）。 */
export function resolveDingTalkSendViaDwsDenial(params: {
  command: string;
  cwd: string;
  allowBypass?: boolean;
}): AgentToolResult<ExecToolDetails> | undefined {
  const hit = findDingTalkSendViaDwsCommand(params.command);
  if (!hit) {
    return undefined;
  }
  if (params.allowBypass !== false && process.env[BYPASS_ENV] === "1") {
    return undefined;
  }
  return buildDingTalkSendViaDwsDeniedResult({
    command: params.command,
    shortcut: hit.shortcut,
    cwd: params.cwd,
  });
}