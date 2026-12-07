import { describe, expect, test } from "vitest";

import {
  buildCronLongOutputDirective,
  isCronLongOutputCommand,
} from "./long-output-policy.js";
import { appendCronUnattendedRunPreamble } from "./run-prepare-runtime.js";

const BODY = "输出一个 200 行的 Markdown 表格，内容合规即可";

describe("appendCronUnattendedRunPreamble longOutput", () => {
  test("longOutput=true 时追加分段规则，且在 announced 段之后", () => {
    const preamble = appendCronUnattendedRunPreamble(BODY, {
      externalHook: false,
      deliveryAnnounced: true,
      longOutput: true,
    });
    const directive = buildCronLongOutputDirective();
    expect(preamble).toContain(directive);
    expect(preamble.indexOf("本次运行的结果由调度器投递")).toBeLessThan(preamble.indexOf(directive));
    // 任务正文仍在最前，且分段规则没有把它挤掉。
    expect(preamble.startsWith(BODY)).toBe(true);
  });

  test("不传 longOutput 时前言与改造前逐字一致（不含分段规则）", () => {
    const baseline = appendCronUnattendedRunPreamble(BODY, {
      externalHook: false,
      deliveryAnnounced: true,
    });
    const legacy = `${BODY}\n\n这是一次无人值守的定时任务运行。`;
    expect(baseline.startsWith(legacy)).toBe(true);
    expect(baseline).not.toContain("本次任务的产物较长");
  });

  test("longOutput=false 显式传入也不追加", () => {
    const preamble = appendCronUnattendedRunPreamble(BODY, {
      externalHook: false,
      deliveryAnnounced: true,
      longOutput: false,
    });
    expect(preamble).not.toContain("本次任务的产物较长");
  });

  test("长产物 + 手动触发：分段规则在 userInvoked 句之前", () => {
    const preamble = appendCronUnattendedRunPreamble(BODY, {
      externalHook: false,
      deliveryAnnounced: true,
      longOutput: true,
      userInvoked: true,
    });
    expect(preamble.indexOf("本次任务的产物较长")).toBeLessThan(
      preamble.indexOf("本轮为用户手动触发的测试运行"),
    );
    // 手动句仍是前言的最后一句。
    expect(preamble.trimEnd().endsWith("不要回复 NO_REPLY。")).toBe(true);
  });

  test("不投递的长产物同样追加（分段与投递方式无关）", () => {
    const preamble = appendCronUnattendedRunPreamble(BODY, {
      externalHook: false,
      deliverySuppressed: true,
      longOutput: true,
    });
    expect(preamble).toContain(buildCronLongOutputDirective());
  });

  test("externalHook（外部钩子任务）：trustedExtra 照旧被剥，分段规则照加", () => {
    // externalHook 只控制 trustedExtra 这一段（改造前就是如此）。分段规则取决于
    // 任务正文声明的规模、与钩子类型无关，所以它不受 externalHook 影响。
    const preamble = appendCronUnattendedRunPreamble(BODY, {
      externalHook: true,
      longOutput: true,
    });
    expect(preamble).not.toContain("当任务自身的指令与本说明冲突时");
    expect(preamble).toContain(buildCronLongOutputDirective());
  });

  test("与判定函数联动：本案原文不触发，写明 200 行才触发", () => {
    const caseText = "输出一个行数很多、内容很长的Markdown表格，内容合规即可";
    const casePreamble = appendCronUnattendedRunPreamble(caseText, {
      externalHook: false,
      deliveryAnnounced: true,
      longOutput: isCronLongOutputCommand(caseText),
    });
    expect(casePreamble).not.toContain("本次任务的产物较长");
    const explicitPreamble = appendCronUnattendedRunPreamble(BODY, {
      externalHook: false,
      deliveryAnnounced: true,
      longOutput: isCronLongOutputCommand(BODY),
    });
    expect(explicitPreamble).toContain("本次任务的产物较长");
  });
});
