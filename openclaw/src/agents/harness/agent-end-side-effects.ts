/**
 * Agent-end side effect runner.
 *
 * Harnesses use this to trigger skill experience review and plugin agent_end hooks
 * either fire-and-forget or awaited during tests/shutdown.
 */
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { runWithGatewayIndependentRootWorkContinuation } from "../../process/gateway-work-admission.js";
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
  // 1201（漏判定位）：usage 在进判定 runner 之前就被消费 —— 这里若为空，判定链
  // 连入口都到不了且不留痕。补一行 info 把「钩子进了、usage 是空」这种情况显影。
  if (usedSkills.length === 0) {
    log.info(
      `[applied-judge] session=${params.ctx.sessionId?.trim() || params.ctx.sessionKey?.trim() || "?"} skip: run consumed no skill usage (runId=${params.ctx.runId ?? "?"})`,
    );
  }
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
    // 1201（漏判定位）：上下文四缺一也是静默早退，补留痕。
    log.info(
      `[applied-judge] session=${params.ctx.sessionId?.trim() || "?"} skip: side-effect context incomplete (foreground=${Boolean(foreground)} config=${Boolean(config)} sessionKey=${Boolean(sessionKey)} workspaceDir=${Boolean(workspaceDir)})`,
    );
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
    // 1122 根因修复：agent-end side effect 跑在 turn 的 root work 已释放之后，
    // 继承的 ALS admission（current.released=true）会让判定 run 的 lane enqueue
    // 全部被拒为 GatewayDrainingError——重试无效，因为 setTimeout 回调保留同一个
    // 已释放的 ALS 上下文。这里 detach 成独立 root：parent 活着时挂其下继续；
    // parent 已释放时走独立 root 准入（suspend 期间自动等待重开，
    // restart drain 期间抛错，由外层 catch + runner 内重试兜）。
    const sessionId = params.ctx.sessionId?.trim();
    await runWithGatewayIndependentRootWorkContinuation(async () => {
      await runSkillAppliedJudge({
        agentId: foreground.agentId,
        config,
        messages: params.event.messages,
        usedSkills,
        sessionKey,
        // 1122 第二层：明细插入侧 session_id 优先 UUID，回写须同口径才能命中行。
        ...(sessionId ? { sessionId } : {}),
        workspaceDir,
        ...(rootSessionId ? { rootSessionId } : {}),
      });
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
