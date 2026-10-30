import { SKILL_AUTHORING_STANDARDS_PROMPT } from "../../skills/workshop/skill-authoring-standards.js";
import { SKILL_WORKSHOP_TOOL_DISPLAY_SUMMARY } from "../tool-description-presets.js";

export function buildSkillWorkshopToolDescription(params: {
  autonomousMode: "off" | "propose" | "auto";
  collectionOnly: boolean;
  proposalRevision: boolean;
  /**
   * 2026-10-30：这条 run 只做更新、不做新建（历史扫描专用）。
   * 描述是模型能看到的原文，所以这里也必须把 create 从能力清单里去掉 ——
   * 只在 schema enum 里摘掉、描述里还写着 "create"，等于继续给模型指路。
   */
  denyCreate?: boolean;
}): string {
  if (params.proposalRevision) {
    return `Inspect and revise only the proposal revision selected by the operator. The proposal id and expected revision hash are bound by the run and cannot be replaced by tool arguments. Never apply, reject, quarantine, or create another proposal.\n\n${SKILL_AUTHORING_STANDARDS_PROMPT}`;
  }
  if (params.collectionOnly) {
    return `${SKILL_WORKSHOP_TOOL_DISPLAY_SUMMARY} Read the skills you intend to change, then finish with one reconcile call listing only writes and drops; unlisted skills stay. An empty collection records that nothing changed.\n\n${SKILL_AUTHORING_STANDARDS_PROMPT}`;
  }
  const repairPolicy =
    params.autonomousMode === "off"
      ? "Foreground repair is disabled."
      : params.autonomousMode === "propose"
        ? "A foreground patch to a skill used in this run stays pending for review."
        : "A foreground patch to a skill used in this run is scanned and applied immediately.";
  return `${SKILL_WORKSHOP_TOOL_DISPLAY_SUMMARY} ${params.denyCreate ? "Read, prepare an exact bounded patch, patch, update, revise, inspect, evaluate, and apply reusable-procedure skill proposals to skills that are already installed. Never create a new skill." : "Read, prepare an exact bounded patch, patch, create, update, revise, inspect, evaluate, and apply reusable-procedure skill proposals."} Restore the backup retained by the last collection cleanup when the user asks to undo it. ${repairPolicy}\n\n${SKILL_AUTHORING_STANDARDS_PROMPT}`;
}
