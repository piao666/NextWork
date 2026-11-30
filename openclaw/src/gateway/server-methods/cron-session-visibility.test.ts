import { describe, expect, it } from "vitest";
import type { CronJob } from "../../cron/types.js";
import { cronJobIsVisible } from "./cron.js";

/**
 * 1124 口径分裂治本：UI 任务面板（operator 通道）建的 agentTurn 任务是
 * ownerless + sessionTarget "isolated" + 无 sessionKey。会话可见性闸解析
 * 不出任何 session 引用时旧实现一律判不可见，聊天 agent 的 automations
 * 列表因此永远看不到用户在界面建的任务（查询口径与面板分裂、按名改造
 * 重出同名新任务）。ownerless 任务无会话/人绑定，发现边界交给
 * cronJobMatchesCallerScope（每条 cron 腿都叠了那道闸）。
 */
function createPanelJob(): CronJob {
  return {
    id: "panel-job",
    name: "小妙招分享",
    enabled: true,
    createdAtMs: 1,
    updatedAtMs: 1,
    schedule: { kind: "cron", expr: "*/5 * * * *" },
    sessionTarget: "isolated",
    wakeMode: "now",
    payload: { kind: "agentTurn", message: "work" },
    state: {},
  };
}

describe("cron job session visibility", () => {
  it("keeps ownerless panel-created jobs visible when no session ref resolves", () => {
    const job = createPanelJob();
    const denyAll = () => false;
    expect(cronJobIsVisible(job, denyAll, "main")).toBe(true);
  });

  it("still hides owned jobs that cannot resolve a session ref", () => {
    const job: CronJob = {
      ...createPanelJob(),
      owner: { agentId: "main", accountId: "default" },
    };
    const denyAll = () => false;
    expect(cronJobIsVisible(job, denyAll, "main")).toBe(false);
  });

  it("unchanged: session-bound jobs follow the visibility predicate", () => {
    const job: CronJob = {
      ...createPanelJob(),
      owner: {
        agentId: "main",
        sessionKey: "agent:main:lobsterai:session-1",
        accountId: "default",
      },
    };
    expect(cronJobIsVisible(job, () => true, "main")).toBe(true);
    expect(cronJobIsVisible(job, () => false, "main")).toBe(false);
  });

  it("unchanged: undefined visibility passes everything", () => {
    expect(cronJobIsVisible(createPanelJob(), undefined, "main")).toBe(true);
  });
});
