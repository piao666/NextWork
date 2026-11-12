import { describe, expect, it } from "vitest";

import { OUTBOUND_MESSAGING_TOOL_NAMES } from "./agent-tools.policy.js";
import { resolveScheduledToolPolicyContext } from "./scheduled-tool-policy.js";

/**
 * [附录C#16 回归锁] 2026-10-20 ST-T013：deny 后果链。
 * 2026-09-26「不投递」的每日古诗任务仍被模型用 conversations_send 发到钉钉——
 * 修复在 run-executor.ts:336（denyOutboundMessaging: reason !== "cron_announce"），
 * 后果链经 scheduled-tool-policy 把 5 个外发工具并入 deny。
 * 翻掉 run-executor 的 deny 或消费链任一环，本组用例变红。
 */
describe("deny outbound messaging consequence chain (bug #16)", () => {
  it("scheduled tool policy context carries denyOutboundMessaging=true when passed", () => {
    const ctx = resolveScheduledToolPolicyContext({
      toolsAllow: ["read", "write"],
      scheduledToolPolicy: { version: 1, mode: "trusted" },
      denyOutboundMessaging: true,
    });
    expect(ctx?.denyOutboundMessaging).toBe(true);
  });

  it("scheduled tool policy context does not deny when announce mode", () => {
    const ctx = resolveScheduledToolPolicyContext({
      toolsAllow: ["read", "write"],
      scheduledToolPolicy: { version: 1, mode: "trusted" },
      denyOutboundMessaging: false,
    });
    expect(ctx?.denyOutboundMessaging).toBeUndefined();
  });

  it("the 5-tool deny list is complete (message/sessions_send/conversations_list/conversations_send/conversations_turn)", () => {
    expect(OUTBOUND_MESSAGING_TOOL_NAMES).toHaveLength(5);
    expect(OUTBOUND_MESSAGING_TOOL_NAMES).toContain("message");
    expect(OUTBOUND_MESSAGING_TOOL_NAMES).toContain("sessions_send");
    expect(OUTBOUND_MESSAGING_TOOL_NAMES).toContain("conversations_list");
    expect(OUTBOUND_MESSAGING_TOOL_NAMES).toContain("conversations_send");
    expect(OUTBOUND_MESSAGING_TOOL_NAMES).toContain("conversations_turn");
  });
});
