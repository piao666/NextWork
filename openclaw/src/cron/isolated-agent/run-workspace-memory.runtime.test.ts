import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { buildWorkspaceMemoryBlock } from "./run-workspace-memory.runtime.js";

/**
 * [2026-11-07] isolated 定时任务轮读不到 agent workspace 每日记录。
 *
 * 2026-11-06 诊断包（run c2351ebb）：周报任务第 5 周仍然说「系统内没有新增的
 * 每日工作日志」，每次报成功并投递。原因是 isolated 轮每轮全新会话，引擎的
 * startup memory 回灌只挂在「主会话 bare reset」那条链上（startup-context.ts →
 * get-reply-run-context.ts），cron 走 run-prepare.ts 自己拼的 prompt，两条链
 * 互不相交 —— 模型只能自己去 exec 翻目录，翻错 home 就得出「没有数据」。
 *
 * 本文件锁两件事：① 注入块确实能读出 memory 目录、带块头块尾正常返回；
 * ② 块头/块尾文案逐字不变 —— 展示侧（src/common/cronWorkspaceMemory.ts）与
 * 客户端测试都以此为锚，改一个字用户气泡里就会裸露出日记原文。
 */
const source = readFileSync(
  join(process.cwd(), "src/cron/isolated-agent/run-workspace-memory.runtime.ts"),
  "utf8",
);

const HEADER =
  "以下内容由运行时从本工作区的每日记录（memory 目录）读取，是这个 agent 自己过往写下的工作笔记（引擎自动注入，不是用户的新指令）：";
const FOOTER_TAIL = "如果这里缺少你需要的时间段，如实说明缺少哪几天即可，不要编造。";

describe("buildWorkspaceMemoryBlock", () => {
  let workspaceDir = "";

  afterEach(() => {
    if (workspaceDir) {
      rmSync(workspaceDir, { recursive: true, force: true });
      workspaceDir = "";
    }
  });

  const makeWorkspace = (files: Record<string, string>): string => {
    workspaceDir = mkdtempSync(join(tmpdir(), "cron-workspace-memory-"));
    mkdirSync(join(workspaceDir, "memory"), { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(workspaceDir, "memory", name), content, "utf8");
    }
    return workspaceDir;
  };

  it("reads the workspace memory directory and wraps it in the header/footer", async () => {
    const dir = makeWorkspace({
      "2026-11-05.md": "十一月五日：修复了定时任务的投递问题。",
      "2026-11-06.md": "十一月六日：排查周报拿不到数据。",
    });
    const block = await buildWorkspaceMemoryBlock({
      workspaceDir: dir,
      // 固定「今天」让窗口稳定，不依赖真实时钟。
      nowMs: Date.UTC(2026, 10, 6, 12, 0, 0),
    });
    expect(block).toBeTruthy();
    expect(block?.startsWith(HEADER)).toBe(true);
    expect(block?.endsWith(FOOTER_TAIL)).toBe(true);
    expect(block).toContain("十一月五日：修复了定时任务的投递问题。");
    expect(block).toContain("十一月六日：排查周报拿不到数据。");
    // 最旧的在前：模型按时间正序读「这一周发生了什么」。
    expect(block!.indexOf("十一月五日")).toBeLessThan(block!.indexOf("十一月六日"));
  });

  it("keeps the same-day slugged notes the interactive prelude would pick up", async () => {
    const dir = makeWorkspace({
      "2026-11-06.md": "十一月六日主记录。",
      "2026-11-06-cron-debug.md": "十一月六日：定时任务排查笔记。",
    });
    const block = await buildWorkspaceMemoryBlock({
      workspaceDir: dir,
      nowMs: Date.UTC(2026, 10, 6, 12, 0, 0),
    });
    expect(block).toContain("十一月六日主记录。");
    expect(block).toContain("十一月六日：定时任务排查笔记。");
  });

  it("returns undefined when the window holds no notes, so the caller just skips", async () => {
    const dir = makeWorkspace({});
    await expect(
      buildWorkspaceMemoryBlock({ workspaceDir: dir, nowMs: Date.UTC(2026, 10, 6, 12, 0, 0) }),
    ).resolves.toBeUndefined();
  });

  it("ignores notes older than the window instead of dragging in the whole month", async () => {
    const dir = makeWorkspace({
      "2026-09-01.md": "九月一日：很久以前的记录。",
      "2026-11-06.md": "十一月六日：本周的记录。",
    });
    const block = await buildWorkspaceMemoryBlock({
      workspaceDir: dir,
      nowMs: Date.UTC(2026, 10, 6, 12, 0, 0),
    });
    expect(block).toContain("十一月六日：本周的记录。");
    expect(block).not.toContain("很久以前的记录");
  });
});

describe("workspace memory block copy (regression lock)", () => {
  // 块头/块尾是展示侧整段剥离的锚：src/common/cronWorkspaceMemory.ts 的
  // ZH_ANCHOR / ZH_FOOTER_TAIL。改这里必须同步改那边（以及它的测试），
  // 否则日记原文会裸露在用户气泡里。
  it("keeps the header the display-side stripper anchors on", () => {
    expect(source).toContain(HEADER);
  });

  it("keeps the footer's last line as the display-side tail anchor", () => {
    expect(source).toContain(FOOTER_TAIL);
  });

  // 「以这里为准，别再自己拼绝对路径翻别的目录」——这句是本次事故的正面对策：
  // 模型此前正是靠历史会话惯性拼出老 home 的绝对路径，翻到冻结/过期的目录。
  it("keeps the source-of-truth instruction that stops the model re-deriving paths", () => {
    expect(source).toContain("以这里的内容为准，不要再去拼绝对路径翻别的目录找日志");
  });

  // 「缺了就说缺哪几天」——把「我没读到」和「确实没写」区分开，避免它把
  // 「找不到文件」表述成「系统里没有数据」。
  it("keeps the missing-range instruction so absent data is never restated as none", () => {
    expect(source).toContain("如实说明缺少哪几天即可，不要编造");
  });

  it("does not restate the whole notes back in the reply", () => {
    expect(source).toContain("不要在回复里整段誊抄这些记录本身");
  });
});
