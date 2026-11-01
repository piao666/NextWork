// 2026-11-01 需求方口径（自开发第一天即要求，此前漏做）：技能自进化**只保留定时
// 历史扫描**（cron + 进工坊页触发，见 history-scan.ts / skill-history-scan-monitor.ts），
// 每轮对话结束即触发的「即时经验审阅」整体下线。
//
// 本文件是该链路的**唯一生产收口点**：embedded（attempt-finalize）与 CLI
// （cli-run-transcript）两条 agent_end 路径都汇聚到 scheduleSkillExperienceReview，
// 这里变 no-op 后，experience-review.ts 的调度器不再被任何生产入口调用
// （单测直接测 createSkillExperienceReviewScheduler，不经此文件，不受影响；
// experience-review.ts 及其提示词文件保留为死代码，不再动它的 patch）。
import { createSubsystemLogger } from "../../logging/subsystem.js";
import type { SkillExperienceReviewParams } from "./experience-review.js";

const log = createSubsystemLogger("skills/workshop");

/** No-op since 2026-11-01: per-turn experience review is removed; history-scan-only. */
export function scheduleSkillExperienceReview(params: SkillExperienceReviewParams): void {
  void params;
  log.debug("experience review disabled: reason=route-removed (history-scan-only)");
}
