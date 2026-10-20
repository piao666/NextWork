import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * [附录C#39 回归锁] 2026-10-20 ST-T013：近史注入 no-restate footer 逐字存在断言。
 *
 * 2026-10-13 客户机实证：近史块头只说了「仅供你避免重复」，模型把这 5 轮历史
 * 整理成「已发过的内容」清单连挑选过程一起写进最终回复正文，且自我放大
 * （复述进正文 → summary 带清单 → 下一轮注入 → 越滚越长，实测累积 50+ 条）。
 * 修复 = RECENT_RUN_FOOTER 首句禁令。删掉这句（或任一条约束）本测试变红。
 *
 * [附录C#11] run-prepare 对 isolated 目标注入近史块——行为断言留引擎 service 级
 * 测试（需 mock listRecentRuns 返回数据后走 buildRecentRunHistoryBlock）；
 * 本文件以源码文本锁住 footer 内容不回退。
 */
const source = readFileSync(
  join(process.cwd(), "src/cron/isolated-agent/run-recent-history.runtime.ts"),
  "utf8",
);

describe("recent run history footer (bug #39 regression lock)", () => {
  it("footer's first line contains the no-restate prohibition", () => {
    // 首句禁令——模型不得把近史块复述进最终回复正文。
    expect(source).toContain("不要在回复里复述、归纳或罗列它");
    expect(source).toContain("已发过的内容");
    expect(source).toContain("已发送的新闻");
  });

  it("footer carries the remaining three constraint lines", () => {
    expect(source).toContain("本次产出必须避开上面已经发过的内容。");
    expect(source).toContain("只要有一条在上面出现过，就不要再发它");
    expect(source).toContain("如果可选的已经所剩无几");
  });

  it("header clarifies the block is engine-recorded, not a user instruction", () => {
    expect(source).toContain("引擎自动记录");
    expect(source).toContain("不是用户的新指令");
  });

  it("footer is joined into a single string (not left as an array)", () => {
    // .join(\"\\n\") 确保四条约束作为一个整体追加进 prompt。
    expect(source).toContain('].join("\\n")');
  });
});
