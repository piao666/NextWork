// Embedded run entry helpers serialize runtime skill metadata for agent run records.
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { resolveSkillRuntimeConfig } from "../loading/runtime-config.js";
import {
  loadMergedWorkspaceSkills,
  loadWorkspaceSkills,
  normalizeWorkspaceSkillRoots,
} from "../loading/workspace-skill-loader.js";
import type { SkillEligibilityContext, SkillEntry, SkillSnapshot } from "../types.js";

/** Resolves skill entries embedded into a run payload into runtime-visible entries. */
export function resolveEmbeddedRunSkillEntries(params: {
  workspaceDir: string;
  executionSkillsDir?: string;
  config?: OpenClawConfig;
  agentId?: string;
  eligibility?: SkillEligibilityContext;
  skillsSnapshot?: SkillSnapshot;
  workspaceOnly?: boolean;
}): {
  shouldLoadSkillEntries: boolean;
  skillEntries: SkillEntry[];
  loadSkillEntries: () => SkillEntry[];
  /**
   * 【2026-12-09 算法口径】本轮**不带技能过滤**的完整技能清单。
   *
   * `loadSkillEntries` 会带上本轮的 skillFilter（只加载被点名 / 路由选中的技能），
   * 拿不到「模型实际读了哪个技能」需要的全集。记账以实际读取的技能文件为准，
   * 指定了 A、模型却改读 B 时也要能认出 B，所以这里另给一份不过滤的清单。
   * 加载走引擎自己的条目缓存，同一份配置下不会重新扫描。
   */
  loadAllSkillEntries: () => SkillEntry[];
  preserveEntryOrder: boolean;
} {
  const shouldLoadSkillEntries = !params.skillsSnapshot || !params.skillsSnapshot.resolvedSkills;
  const config = resolveSkillRuntimeConfig(params.config);
  const skillRoots =
    params.skillsSnapshot?.skillRoots ??
    normalizeWorkspaceSkillRoots({
      agentWorkspaceDir: params.workspaceDir,
      ...(params.executionSkillsDir ? { executionSkillsDir: params.executionSkillsDir } : {}),
    });
  const eligibilityOptions = {
    config,
    agentId: params.agentId,
    ...(params.eligibility ? { eligibility: params.eligibility } : {}),
    ...(params.workspaceOnly === true ? { workspaceOnly: true } : {}),
  };
  let cachedSkillEntries: SkillEntry[] | undefined;
  let cachedAllSkillEntries: SkillEntry[] | undefined;
  const loadSkillEntries = (): SkillEntry[] => {
    if (cachedSkillEntries) {
      return cachedSkillEntries;
    }
    const options = {
      ...eligibilityOptions,
      ...(params.skillsSnapshot?.skillFilter
        ? { skillFilter: params.skillsSnapshot.skillFilter }
        : {}),
      ...(params.skillsSnapshot?.skillOverrides
        ? { skillOverrides: params.skillsSnapshot.skillOverrides }
        : {}),
    };
    cachedSkillEntries = skillRoots.executionSkillsDir
      ? loadMergedWorkspaceSkills({ ...skillRoots, ...options })
      : loadWorkspaceSkills(params.workspaceDir, options);
    return cachedSkillEntries;
  };
  const loadAllSkillEntries = (): SkillEntry[] => {
    if (cachedAllSkillEntries) {
      return cachedAllSkillEntries;
    }
    cachedAllSkillEntries = skillRoots.executionSkillsDir
      ? loadMergedWorkspaceSkills({ ...skillRoots, ...eligibilityOptions })
      : loadWorkspaceSkills(params.workspaceDir, eligibilityOptions);
    return cachedAllSkillEntries;
  };
  return {
    shouldLoadSkillEntries,
    skillEntries: shouldLoadSkillEntries ? loadSkillEntries() : [],
    loadSkillEntries,
    loadAllSkillEntries,
    // Merged loading orders agent skills first so prompt caps keep their priority.
    preserveEntryOrder: skillRoots.executionSkillsDir !== undefined,
  };
}
