/**
 * Agent-end side effect runner.
 *
 * Harnesses use this to trigger skill experience review and plugin agent_end hooks
 * either fire-and-forget or awaited during tests/shutdown.
 */
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { consumeRunSkillUsage } from "../../skills/runtime/run-usage.js";
import type { EmbeddedForegroundPromptContext } from "../embedded-agent-runner/run/params.js";
import {
  awaitAgentHarnessAgentEndHook,
  runAgentHarnessAgentEndHook,
} from "./lifecycle-hook-helpers.js";

const log = createSubsystemLogger("agents/harness");

type BaseAgentEndSideEffectsParams = Parameters<typeof runAgentHarnessAgentEndHook>[0];
type AgentEndSideEffectsParams = Omit<BaseAgentEndSideEffectsParams, "ctx"> & {
  ctx: BaseAgentEndSideEffectsParams["ctx"] & {
    authProfileId?: string;
    modelIterations?: number;
    modelContextWindowTokens?: number;
    skillWorkshopAvailable?: boolean;
    compacted?: boolean;
    foregroundPromptContext?: EmbeddedForegroundPromptContext;
  };
};

async function runCoreAgentEndSideEffects(params: AgentEndSideEffectsParams): Promise<void> {
  const usedSkills = consumeRunSkillUsage(params.ctx.runId);
  // CLI hook contexts omit skillWorkshopAvailable, so isEligibleContext rejects them.
  if (!params.ctx.foregroundPromptContext) {
    return;
  }
  const ctx = { ...params.ctx, foregroundPromptContext: params.ctx.foregroundPromptContext };
  // 2026-11-17 技能自进化 S1（算法 §1.2 挂点）：applied 判定在 run 结束时刻触发。
  // **fire-and-forget**（算法原文）：判定要起一次模型 run，绝不能让完成的 run 等它。
  // 这条链与「即时经验审阅」并列、互不影响；各自兜异常，任一失败都不改动已完成的
  // run 结果，也不阻塞另一条。
  void runSkillAppliedJudgeSideEffect(params, usedSkills);
  try {
    const { scheduleSkillExperienceReview } =
      await import("../../skills/workshop/experience-review-default.js");
    scheduleSkillExperienceReview({
      event: params.event,
      ctx,
      usedSkills,
      ...(params.ctx.config ? { config: params.ctx.config } : {}),
    });
  } catch (error) {
    // Side effects are observational; failures must not change the completed run result.
    log.warn(`skill experience review scheduling failed: ${String(error)}`);
  }
}

/**
 * applied 判定（S1）。
 *
 * 门控在 `runSkillAppliedJudge` 内部：本 run 没触发 skill.used、或没有 read 锚点，
 * 都直接返回。这里只负责把上下文搬过去 + 兜异常。
 */
async function runSkillAppliedJudgeSideEffect(
  params: AgentEndSideEffectsParams,
  usedSkills: ReturnType<typeof consumeRunSkillUsage>,
): Promise<void> {
  const foreground = params.ctx.foregroundPromptContext;
  const config = params.ctx.config;
  const sessionKey = params.ctx.sessionKey?.trim();
  const workspaceDir = params.ctx.workspaceDir?.trim();
  if (!foreground || !config || !sessionKey || !workspaceDir) {
    return;
  }
  try {
    const { runSkillAppliedJudge } = await import("../../skills/workshop/applied-judge-runner.js");
    const { resolveRootSessionId } = await import("../../skills/workshop/root-session-lineage.js");
    let rootSessionId: string | undefined;
    try {
      rootSessionId = resolveRootSessionId({
        config,
        agentId: foreground.agentId,
        sessionKey,
      });
    } catch {
      // 归因失败是容忍的（算法 C1）：落 NULL，不阻塞判定。
      rootSessionId = undefined;
    }
    await runSkillAppliedJudge({
      agentId: foreground.agentId,
      config,
      messages: params.event.messages,
      usedSkills,
      sessionKey,
      workspaceDir,
      ...(rootSessionId ? { rootSessionId } : {}),
    });
  } catch (error) {
    // 判定是观测性副作用：失败只 warn，行保持 pending，下次 run 再判。
    log.warn(`skill applied judge failed: ${String(error)}`);
  }
}

/** Starts agent-end side effects without waiting for completion. */
export function runAgentEndSideEffects(params: AgentEndSideEffectsParams): void {
  void runCoreAgentEndSideEffects(params);
  runAgentHarnessAgentEndHook(params);
}

/** Runs agent-end side effects and waits for plugin/core completion. */
export async function awaitAgentEndSideEffects(params: AgentEndSideEffectsParams): Promise<void> {
  await runCoreAgentEndSideEffects(params);
  await awaitAgentHarnessAgentEndHook(params);
}
