import { describe, expect, test } from "vitest";

import {
  buildCronLongOutputDirective,
  CRON_LONG_OUTPUT_CHAR_THRESHOLD,
  CRON_LONG_OUTPUT_ROW_THRESHOLD,
  isCronLongOutputCommand,
} from "./long-output-policy.js";

describe("isCronLongOutputCommand", () => {
  test("声明行数达到门槛算长产物", () => {
    expect(isCronLongOutputCommand("输出一个 200 行的 Markdown 表格")).toBe(true);
    expect(isCronLongOutputCommand(`输出 ${CRON_LONG_OUTPUT_ROW_THRESHOLD} 行`)).toBe(true);
  });

  test("声明行数低于门槛不算", () => {
    expect(isCronLongOutputCommand("输出一个 30 行的表格")).toBe(false);
    expect(isCronLongOutputCommand(`输出 ${CRON_LONG_OUTPUT_ROW_THRESHOLD - 1} 行`)).toBe(false);
  });

  test("声明字数达到门槛算长产物，低于不算", () => {
    expect(isCronLongOutputCommand("写一篇 5000 字的报告")).toBe(true);
    expect(isCronLongOutputCommand(`写 ${CRON_LONG_OUTPUT_CHAR_THRESHOLD} 字`)).toBe(true);
    expect(isCronLongOutputCommand(`写 ${CRON_LONG_OUTPUT_CHAR_THRESHOLD - 1} 字`)).toBe(false);
  });

  test("没声明规模的任务不触发（本案形态）", () => {
    expect(isCronLongOutputCommand("输出一个行数很多、内容很长的Markdown表格，内容合规即可")).toBe(false);
  });

  test("多个数字时取最大值（分段数不是规模）", () => {
    expect(isCronLongOutputCommand("分 4 次输出 200 行表格")).toBe(true);
  });

  test("条/家/位等量词也认", () => {
    expect(isCronLongOutputCommand("列出 100 家公司")).toBe(true);
    expect(isCronLongOutputCommand("列出 80 位科学家")).toBe(true);
    expect(isCronLongOutputCommand("列出 30 条待办")).toBe(false);
  });

  test("中文数字不解析", () => {
    expect(isCronLongOutputCommand("写一篇三千字的报告")).toBe(false);
  });

  test("「次数」「分钟」这类不是产出规模的量词不认", () => {
    expect(isCronLongOutputCommand("每天提醒我 3 次，持续 90 天")).toBe(false);
  });
});

describe("buildCronLongOutputDirective", () => {
  test("规则文案点明每段行数上限与段落标题格式", () => {
    const directive = buildCronLongOutputDirective();
    expect(directive).toContain("每段不超过 50 行");
    expect(directive).toContain("第 2/4 段");
    expect(directive.startsWith("\n\n")).toBe(true);
  });
});
