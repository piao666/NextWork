// 1122：验证「继承已释放 root work」的 subordinate 工作被拒，以及 detach 续接可恢复。
// 现场：技能自进化判定 run 是 agent-end side effect，跑在用户 turn 的 root work
// 释放之后，enqueue 全部被拒为 GatewayDrainingError（修复前重试也无效，因为
// setTimeout 回调保留同一个已释放的 ALS 上下文）。
import { afterEach, describe, expect, it } from "vitest";
import { enqueueCommandInLane } from "./command-queue.js";
import { resetCommandQueueStateForTest } from "./command-queue.test-support.js";
import {
  GatewayDrainingError,
  runWithGatewayIndependentRootWorkContinuation,
  tryBeginGatewayRootWorkAdmission,
} from "./gateway-work-admission.js";
import { CommandLane } from "./lanes.js";

afterEach(() => {
  resetCommandQueueStateForTest();
});

describe("gateway root work release inheritance", () => {
  it("rejects subordinate enqueue inherited from a released root", async () => {
    const lease = tryBeginGatewayRootWorkAdmission();
    expect(lease).not.toBeNull();
    await lease!.run(async () => {
      lease!.release();
      await expect(
        enqueueCommandInLane(CommandLane.Main, async () => "should-not-run"),
      ).rejects.toBeInstanceOf(GatewayDrainingError);
    });
  });

  it("detached continuation re-admits released-root work and completes", async () => {
    const lease = tryBeginGatewayRootWorkAdmission();
    expect(lease).not.toBeNull();
    await lease!.run(async () => {
      lease!.release();
      const result = await runWithGatewayIndependentRootWorkContinuation(() =>
        enqueueCommandInLane(CommandLane.Main, async () => "detached-ok"),
      );
      expect(result).toBe("detached-ok");
    });
  });

  it("detached continuation honors a live parent without opening a second root", async () => {
    const lease = tryBeginGatewayRootWorkAdmission();
    expect(lease).not.toBeNull();
    await lease!.run(async () => {
      const result = await runWithGatewayIndependentRootWorkContinuation(() =>
        enqueueCommandInLane(CommandLane.Main, async () => "live-ok"),
      );
      expect(result).toBe("live-ok");
    });
    lease!.release();
  });
});