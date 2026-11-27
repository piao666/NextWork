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

  // 2026-11-05 现场（诊断包 7e16bbaf）：首句只禁回复正文，thinking 里照样把已发
  // 清单逐条誊抄重列（同轮重写 2~6 遍）。禁令扩到思考过程，且必须带替代动作
  //（「记住要点即可」）——比对本身是跨轮去重的必需动作，只禁誊抄不禁比对。
  it("footer's first line also forbids restating the list in thinking, with a replacement action", () => {
    expect(source).toContain("也不要在思考过程里逐条誊抄、重排或复述这份清单");
    expect(source).toContain("比对时记住要点即可");
  });

  // 2026-11-05 同场：14:20 的纯 NO_REPLY 轮（status=ok、summary 非空）被回灌进
  // 14:30 的块——它什么都没发出（投递侧对 token-only 回复不投），却占一条 1500
  // 字预算的位、把真正出稿的轮挤出 slice(0,5) 窗口。判定必须复用投递侧的
  // isSilentReplyText（token-only）：带解释的「NO_REPLY：因为…」轮投递侧会剥
  // token 投正文，是真产出，不许误滤（#19537 教训写在该函数注释里）。
  it("filters pure silent-reply runs out of the recent history window", () => {
    expect(source).toContain("isSilentReplyText");
    expect(source).toContain("isDeliveredRunSummary");
    // 旧口径（只查非空）必须被换掉，否则 NO_REPLY 轮照进回灌块。
    expect(source).not.toContain("Boolean(entry.summary?.trim())");
  });

  it("footer carries the remaining three constraint lines", () => {
    expect(source).toContain("本次产出必须避开上面已经发过的内容。");
    expect(source).toContain("只要有一条在上面出现过，就不要再发它");
    expect(source).toContain("如果可选的已经所剩无几");
  });

  // 2026-10-16 现场：条目级查重全绿仍一天误发多次——缺的就是这条频率级判据。
  it("footer carries the frequency-level no-repeat line (daily task, already sent today)", () => {
    expect(source).toContain("明确写出了发送频率");
    expect(source).toContain("已经有今天的产出");
    expect(source).toContain("直接只回复 NO_REPLY");
  });

  // 2026-11-19 现场（诊断包 ca63bbd6「分享一首古诗」）：16:20 自动轮被模型
  // 自行脑补的「cron 触发 = 每天只需一次」压成 NO_REPLY（正文根本没写频率）。
  // 第 6 条反向禁令锁：没写频率时禁止推断频率、禁止静默，必须照常交付。
  it("footer forbids inferring a frequency the task text never stated (silent-reply guard)", () => {
    expect(source).toContain("严禁自行推断或补全频率");
    expect(source).toContain("不构成静默理由");
    expect(source).toContain("必须照常完成任务并交付新的内容");
  });

  // 同场的配套判据：历史行必须带引擎侧落盘的日期前缀，否则第 5 条认不出
  // 「今天的产出」（摘要文本是裸的，截断或没写发送时间就判不了）。
  it("history lines carry an engine-stamped date prefix with a safe fallback", () => {
    expect(source).toContain("formatRunTimestamp");
    expect(source).toContain('dateLabel ? `[${dateLabel}] ${body}` : body');
    // 回退分支：ts 非法时不造日期，宁漏勿误。
    expect(source).toContain("Number.isFinite");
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
