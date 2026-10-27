import type { EmbeddedAgentRunResult } from "../../agents/embedded-agent-runner/types.js";
import { toErrorObject } from "../../infra/errors.js";

export const HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS = 3;

export function assertSkillReviewRunSucceeded(
  result: Pick<EmbeddedAgentRunResult, "meta" | "payloads">,
): void {
  const errorPayload = result.payloads?.find((payload) => payload.isError);
  const message =
    result.meta.error?.message.trim() ||
    result.meta.failureSignal?.message.trim() ||
    (result.meta.aborted ? "Skill review model run aborted." : undefined) ||
    errorPayload?.text?.trim();
  if (message || errorPayload) {
    throw new Error(message || "Skill review model run failed.");
  }
}

export function resolveSkillHistoryScanReviewOutcome(params: {
  failedMutations?: number;
  ideasFound: number;
  proposalMutationBudgetRemaining: number;
  successfulMutations: number;
  runError?: unknown;
}): number {
  if (params.runError !== undefined) {
    throw toErrorObject(params.runError, "Historical skill scan model run failed.");
  }
  // 2026-10-27 现场事故：这里原来是 `failedMutations > 0` 就抛，于是**两次纯字段名猜错**
  // （审阅官写 `skillName`、又被相似度提示引到 `skill_name`）把整批历史扫描判死 ——
  // 提案其实已经成功落库，收尾的 `action=complete` 却被永久拒绝，审阅官拿不到「哪个变更
  // 失败了」的信息只能反复重试同一个 complete（实测连调 4 次），47 秒后整批以
  // INVALID_REQUEST 收场，客户端把这条英文原样弹到界面上。
  // ⇒ 已经有成功产出时不再判死（失败那个变更照样不落盘，但由 history-scan-review 记 warn）；
  // 一条都没成功才算真失败，保留原本「要求重试」的语义。
  if ((params.failedMutations ?? 0) > 0 && params.successfulMutations === 0) {
    throw new Error("Historical skill scan has failed proposal mutations to retry.");
  }
  const attemptedMutations =
    HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS - params.proposalMutationBudgetRemaining;
  if (params.successfulMutations > attemptedMutations) {
    throw new Error("Historical skill scan proposal accounting is inconsistent.");
  }
  return params.ideasFound;
}
