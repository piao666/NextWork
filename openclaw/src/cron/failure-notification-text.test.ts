import { describe, expect, it } from "vitest";
import { cronFailureDetailLines } from "./failure-notification-text.js";
import type { CronTriggerFailureCode } from "./types.js";

const GENERIC_DETAIL = "请到定时任务运行历史查看详情。";

const SCRIPT_FAILURE_COPY = {
  aborted: "被中止",
  invalid_input: "收到无效输入",
  runtime_unavailable: "运行时不可用",
  timeout: "超时",
  output_limit_exceeded: "超出输出上限",
  snapshot_limit_exceeded: "超出状态上限",
  internal_error: "内部错误",
  tool_budget_exceeded: "超出工具调用预算",
} satisfies Record<CronTriggerFailureCode, string>;

describe("cronFailureDetailLines", () => {
  it.each([
    ["timeout", "请求超时"],
    ["rate_limit", "请求频率超限"],
  ] as const)("keeps classified %s failures compact", (reason, expected) => {
    expect(cronFailureDetailLines(reason, { kind: "command-exit", exitCode: 7 })).toEqual([
      `原因：${expected}`,
    ]);
  });

  // LobsterAI patch: `billing` renders the app's own balance sentence rather
  // than a short label. A cron notice goes straight to the chat channel
  // (DingTalk) and never through the client's classifyErrorKey / i18n chain, so
  // this line is the only wording the user sees — it has to match the
  // conversation and the run history verbatim (2026-10-13 user report).
  describe("billing mirrors the app copy", () => {
    const PRE_DEDUCTION =
      "403 预扣费额度失败, 用户剩余额度: ¥0.048022, 需要预扣费额度: ¥0.116437 (request id: 202609170642059842062358268d9d6zCr3b1Op)";

    it("says switch models when the balance covers other runs but not this one", () => {
      expect(cronFailureDetailLines("billing", undefined, PRE_DEDUCTION)).toEqual([
        "原因：本轮预计消耗超出当前余额，可改用消耗更低的模型继续，或请企业管理员充值。",
      ]);
    });

    it("says top up when the balance itself is empty", () => {
      // Same upstream wording, opposite advice: a zero balance cannot be fixed
      // by switching to a cheaper model.
      const raw = "403 预扣费额度失败, 用户剩余额度: ¥0.000000, 需要预扣费额度: ¥0.116437";
      expect(cronFailureDetailLines("billing", undefined, raw)).toEqual([
        "原因：当前余额不足，请企业管理员充值后继续使用",
      ]);
    });

    it("says top up when the upstream text is unavailable", () => {
      // Persisted-reason-only callers (auto-disable, delivery-failure) have no
      // raw error; the conservative advice matches the client's own fallback.
      expect(cronFailureDetailLines("billing")).toEqual([
        "原因：当前余额不足，请企业管理员充值后继续使用",
      ]);
    });
  });

  // LobsterAI patch: the failover classifier reads only the leading HTTP code, so
  // an upstream 503 "no available channel" arrives here as `timeout`. The app
  // reads the body and says "服务端出现错误" — the channel notice must not answer
  // "请求超时" for the same run (2026-11-05 user report, bundle be6f1afd).
  describe("upstream 503 no-available-channel mirrors the app copy", () => {
    const NO_CHANNEL =
      "HTTP 503: 分组 nextclaw 下模型 kimi-k3.1-pro 无可用渠道（distributor） (request id: 20261105080612345678901234567890)";

    it("says the server errored instead of claiming a request timeout", () => {
      expect(cronFailureDetailLines("timeout", undefined, NO_CHANNEL)).toEqual([
        "原因：服务端出现错误，请稍后重试。",
      ]);
    });

    it("keeps the plain timeout label for every other timeout", () => {
      // No body to read (persisted-reason-only callers) or a different timeout
      // face must not borrow the server-error sentence.
      expect(cronFailureDetailLines("timeout")).toEqual(["原因：请求超时"]);
      expect(cronFailureDetailLines("timeout", undefined, "LLM request timed out.")).toEqual([
        "原因：请求超时",
      ]);
    });
  });

  it.each([
    [{ kind: "command-exit", exitCode: 7 } as const, "原因：命令以退出码 7 结束"],
    [{ kind: "command-timeout", mode: "wall-clock" } as const, "原因：命令执行超时"],
    [
      { kind: "command-timeout", mode: "no-output" } as const,
      "原因：命令未产生任何输出即停止",
    ],
  ])("renders closed command detail %#", (detail, expected) => {
    expect(cronFailureDetailLines(undefined, detail)).toEqual([expected]);
  });

  it.each(Object.entries(SCRIPT_FAILURE_COPY) as Array<[CronTriggerFailureCode, string]>)(
    "renders closed script failure %s",
    (code, copy) => {
      expect(
        cronFailureDetailLines(undefined, { kind: "script-failure", source: "payload", code }),
      ).toEqual([`原因：自动化脚本${copy}`]);
      expect(
        cronFailureDetailLines(undefined, { kind: "script-failure", source: "trigger", code }),
      ).toEqual([`原因：触发脚本${copy}`]);
    },
  );

  it("uses the generic fallback without a classified or producer-authored fact", () => {
    expect(cronFailureDetailLines(undefined)).toEqual([GENERIC_DETAIL]);
  });
});