import { describe, expect, it } from "vitest";

import { createMessageToolExplicitTargetGuard } from "./message-tool-explicit-target.js";

/**
 * [P-15/S10b 回归锁] 2026-10-21 ST-T115：渠道名当 target 的真实性校验。
 * 2026-10-13 事故：模型在无人值守轮次自发 message 且把 to 补成渠道名
 * （"dingtalk" / "dingtalk-connector"），闸门只验非空不验真实性 → 放行
 * 并真实发送到假靶标（group:dingtalk / default:direct:dingtalk）。
 * 本组用例锁住渠道名形态被拒绝 + 真实会话 id 放行。
 */
describe("message tool channel-name-as-target validation (P-15/S10b)", () => {
  const makeGuard = (currentChannelProvider?: string) =>
    createMessageToolExplicitTargetGuard({ currentChannelProvider });

  it("rejects a bare channel name as target (dingtalk)", () => {
    const guard = makeGuard("dingtalk-connector");
    expect(() =>
      guard.require({ action: "send", target: "dingtalk", channel: "dingtalk-connector" }, "send"),
    ).toThrow(/Unrecognized message target/);
  });

  it("rejects the full channel id as target (dingtalk-connector)", () => {
    const guard = makeGuard("dingtalk-connector");
    expect(() =>
      guard.require(
        { action: "send", target: "dingtalk-connector", channel: "dingtalk-connector" },
        "send",
      ),
    ).toThrow(/Unrecognized message target/);
  });

  it("rejects a prefixed channel name (channel:dingtalk)", () => {
    const guard = makeGuard("dingtalk-connector");
    expect(() =>
      guard.require(
        { action: "send", target: "channel:dingtalk", channel: "dingtalk-connector" },
        "send",
      ),
    ).toThrow(/Unrecognized message target/);
  });

  it("allows a real peerId (numeric user id)", () => {
    const guard = makeGuard("dingtalk-connector");
    // 真实钉钉 userId 是纯数字——不应被拦截
    guard.require(
      { action: "send", target: "060600286821508330", channel: "dingtalk-connector" },
      "send",
    );
    // 不抛错即通过
    expect(true).toBe(true);
  });

  it("allows a real group id (group:oc_xxx)", () => {
    const guard = makeGuard("dingtalk-connector");
    guard.require(
      { action: "send", target: "group:oc_zhangsan_group", channel: "dingtalk-connector" },
      "send",
    );
    expect(true).toBe(true);
  });

  it("allows a target that happens to contain a colon but is a real id", () => {
    const guard = makeGuard("dingtalk-connector");
    // 飞书 open_id 形如 ou_xxx——含下划线不含冒号，不会被误伤
    guard.require({ action: "send", target: "ou_zhangsan", channel: "feishu" }, "send");
    expect(true).toBe(true);
  });

  it("validates even without an explicit channel param (currentChannelProvider fallback)", () => {
    // 2026-10-13 事故路径：announce 无人值守轮，模型不传 channel——
    // currentChannelProvider 是投递渠道，硬闸豁免区。
    const guard = makeGuard("dingtalk-connector");
    expect(() =>
      guard.require({ action: "send", target: "dingtalk" }, "send"),
    ).toThrow(/Unrecognized message target/);
  });
});
