// Gateway RPC handlers for skill discovery, install/update, and proposal workflows.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import {
  buildClawHubTrustErrorDetails,
  ErrorCodes,
  errorShape,
  validateSkillsBinsParams,
  validateSkillsCuratorActionParams,
  validateSkillsCuratorStatusParams,
  validateSkillsDetailParams,
  validateSkillsInstallParams,
  validateSkillsProposalActionParams,
  validateSkillsProposalCreateParams,
  validateSkillsProposalDecisionParams,
  validateSkillsProposalEvaluateParams,
  validateSkillsProposalEventsListParams,
  validateSkillsProposalInspectParams,
  validateSkillsProposalRequestRevisionParams,
  validateSkillsProposalReviseParams,
  validateSkillsProposalRollbackParams,
  validateSkillsProposalMergeMarketParams,
  validateSkillsProposalsListParams,
  validateSkillsProposalUpdateParams,
  validateSkillsSearchParams,
  validateSkillsSecurityVerdictsParams,
  validateSkillsSkillCardParams,
  validateSkillsStatusParams,
  validateSkillsUpdateParams,
} from "../../../packages/gateway-protocol/src/index.js";
import { tryResolveAmbientOwnerAgentId } from "../../agents/agent-scope-config.js";
import { resolveNodeExecEligibility } from "../../agents/exec-defaults.js";
import { listAgentWorkspaceDirs } from "../../agents/workspace-dirs.js";
import { redactConfigObject } from "../../config/redact-snapshot.js";
import { fetchClawHubSkillDetail } from "../../infra/clawhub-skills.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { normalizeAgentId } from "../../routing/session-key.js";
import { getOrCreatePromise } from "../../shared/lazy-promise.js";
import { updateSkillConfigEntry } from "../../skills/config/mutations.js";
import { collectSkillBins } from "../../skills/discovery/bins.js";
import { buildWorkspaceSkillStatus } from "../../skills/discovery/status.js";
import { resolveSkillStatusEntry } from "../../skills/discovery/status.js";
import { parseRequestedClawHubSkillRef } from "../../skills/lifecycle/clawhub-store.js";
import {
  installSkillFromClawHub,
  readLocalSkillCardContentSync,
  searchSkillsFromClawHub,
  updateSkillsFromClawHub,
} from "../../skills/lifecycle/clawhub.js";
import { installSkill } from "../../skills/lifecycle/install.js";
import { installUploadedSkillArchive } from "../../skills/lifecycle/upload-install.js";
import { readWorkspaceSkillFile } from "../../skills/lifecycle/workspace-skill-write.js";
import { isEncryptedSkillFileSync } from "../../skills/loading/skill-crypto.js";
import { resolveAllowedSkillSymlinkTargetRealPaths } from "../../skills/loading/symlink-targets.js";
import { loadWorkspaceSkills } from "../../skills/loading/workspace-skill-loader.js";
import { getRemoteSkillEligibility } from "../../skills/runtime/remote.js";
import {
  collectClawHubVerdictTargets,
  fetchOpenClawSkillSecurityVerdicts,
} from "../../skills/security/clawhub-verdicts.js";
import { resolveSkillWorkshopConfig } from "../../skills/workshop/config.js";
import {
  getSkillCuratorStatus,
  SKILL_LIFECYCLE_CURATION_RETIRED_MESSAGE,
} from "../../skills/workshop/curator.js";
import {
  mergeMarketSkillVersion,
  revisePendingProposalAfterMerge,
} from "../../skills/workshop/market-merge.js";
import { hashSkillProposalContent } from "../../skills/workshop/proposal-hash.js";
import {
  buildRollbackChainSummary,
  rollbackSkillVersion,
} from "../../skills/workshop/rollback-chain.js";
import { computeOptimizedDimensionsForProposal } from "../../skills/workshop/rubric-compare-evaluator.js";
import { assertExpectedRevisionHash } from "../../skills/workshop/service-evaluation.js";
import {
  applySkillProposal,
  evaluateSkillProposal,
  inspectSkillProposal,
  listSkillProposalEvents,
  listSkillProposals,
  proposeCreateSkill,
  proposeUpdateSkill,
  quarantineSkillProposal,
  rejectSkillProposal,
  reviseSkillProposal,
} from "../../skills/workshop/service.js";
import { PROPOSAL_DRAFT_FILE } from "../../skills/workshop/store-record.js";
import type {
  SkillProposalReadResult,
  SkillProposalRecord,
  SkillProposalCurrentSkillState,
  SkillProposalRollbackChainSummary,
} from "../../skills/workshop/types.js";
import { skillProposalHistoryHandlers } from "./skills-proposal-history.js";
import { skillsUploadHandlers } from "./skills-upload.js";
import {
  resolveSkillsAgentWorkspace,
  runSkillsProposalWorkspaceHandler,
  SKILL_PROPOSAL_RESPONSE_HANDLED,
  type ResolvedSkillsWorkspace,
} from "./skills-workspace-handler.js";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers, RespondFn } from "./types.js";
import { assertValidParams } from "./validation.js";

type ClawHubInstallResult = Awaited<ReturnType<typeof installSkillFromClawHub>>;
type ClawHubInstallParams = Parameters<typeof installSkillFromClawHub>[0];

// 1127：工坊提案接口的降级留痕（如详情附带的回退链摘要读取失败）。
const log = createSubsystemLogger("gateway/skills");

const clawHubInstallsInFlight = new Map<string, Promise<ClawHubInstallResult>>();

function projectGatewaySkillProposalRecord(record: SkillProposalRecord): SkillProposalRecord {
  return record.draftFile === PROPOSAL_DRAFT_FILE
    ? record
    : { ...record, draftFile: PROPOSAL_DRAFT_FILE };
}

function projectGatewaySkillProposalResult<T extends { record: SkillProposalRecord }>(result: T) {
  return { ...result, record: projectGatewaySkillProposalRecord(result.record) };
}

function projectGatewaySkillProposalReadResult(proposal: SkillProposalReadResult) {
  return {
    ...projectGatewaySkillProposalResult(proposal),
    ...(proposal.supportFiles
      ? {
          supportFiles: proposal.supportFiles.map(({ path, content }) => ({ path, content })),
        }
      : {}),
  };
}

function installClawHubSkillDeduped(params: ClawHubInstallParams): Promise<ClawHubInstallResult> {
  // A WebSocket can disappear after the request reached the Gateway. Keep one
  // exact install per workspace in flight so a reconnect can safely reattach.
  const key = JSON.stringify([
    params.workspaceDir,
    params.slug,
    params.version ?? null,
    params.force ?? false,
  ]);
  return getOrCreatePromise(clawHubInstallsInFlight, key, () => installSkillFromClawHub(params), {
    evictOnSettled: true,
  });
}

function buildRemoteAwareWorkspaceSkillStatus(resolved: ResolvedSkillsWorkspace) {
  // Remote skill availability depends on the agent's executable-node surface,
  // not only the workspace contents, so status reports include live eligibility.
  const nodeSkills = resolveNodeExecEligibility({
    cfg: resolved.cfg,
    agentId: resolved.agentId,
  });
  return buildWorkspaceSkillStatus(resolved.workspaceDir, {
    config: resolved.cfg,
    agentId: resolved.agentId,
    eligibility: {
      nodeSkills,
      remote: getRemoteSkillEligibility({ advertiseExecNode: nodeSkills.canExec }),
    },
  });
}

function respondSkillWorkshopError(respond: RespondFn, err: unknown) {
  respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, formatErrorMessage(err)));
}

function respondRetiredSkillCuratorAction(
  { params, respond }: GatewayRequestHandlerOptions,
  method: `skills.curator.${"pin" | "restore" | "unpin"}`,
): void {
  if (!assertValidParams(params, validateSkillsCuratorActionParams, method, respond)) {
    return;
  }
  respondSkillWorkshopError(respond, new Error(SKILL_LIFECYCLE_CURATION_RETIRED_MESSAGE));
}

function collectClawHubTrustWarnings(results: Array<{ warning?: string }>): string[] {
  return results
    .map((result) => normalizeOptionalString(result.warning))
    .filter((warning): warning is string => Boolean(warning));
}

function buildRevisionAgentInstruction(proposal: Awaited<ReturnType<typeof inspectSkillProposal>>) {
  if (!proposal) {
    return "";
  }
  // 2026-10-28 现场事故（「调整技能提案：Create test-helper programmatic import」已自动停止）：
  // 这段指令原来只讲流程（inspect → revise、id/hash 由 run 绑定、不许 apply/reject），
  // **一个字都没提参数该写进哪个字段**。修订模式的 schema 当时还挂着 `collection`，
  // 模型就一路往 collection[].content 里写正文，每次都撞
  // `Skill proposal revision requires at least one changed field.`，
  // 12 次后被 runaway 保护掐掉整轮 —— 用户只在界面上看到「连续 12 次工具调用失败」。
  // ⇒ 这里把字段名写死进指令：正向点名 `proposal_content`，反向点名 `collection` 不可用。
  // ⚠️ schema 侧（skill-workshop-tool-schema.ts）已让修订模式不再声明 `collection`，
  //    两处是同一件事的两半，改一处必须看另一处。
  return [
    `Revise Skill Workshop proposal \`${proposal.record.id}\` (${proposal.record.target.skillKey}).`,
    "",
    "Use `skill_workshop` with `action=inspect` first, then `action=revise` for that pending proposal.",
    "The proposal ID and expected revision hash are bound by this run; do not substitute them.",
    "Do not apply, approve, reject, quarantine, or install the proposal.",
    "",
    "How to pass the changes to `action=revise`:",
    "- Give at least one of `proposal_content` / `description` / `goal` / `evidence`. A revise with none of them is rejected outright.",
    "- To change the skill body (including its frontmatter), pass the COMPLETE new body in `proposal_content` — full file content, not a diff or a change description.",
    "- Do not use `collection` for this; it is not available in this mode and any content put there is ignored.",
    "- Only omit `proposal_content` when the requested change is not about body text at all (for example only the description or the evidence).",
    "",
    "Requested changes:",
  ].join("\n");
}

async function forwardSkillWorkshopRevisionToChatSend(
  opts: GatewayRequestHandlerOptions,
  params: {
    agentId: string;
    idempotencyKey: string;
    instructions: string;
    proposal: NonNullable<Awaited<ReturnType<typeof inspectSkillProposal>>>;
    expectedRevisionHash: string;
    workspaceDir: string;
    sessionId?: string;
    sessionKey: string;
    targetAgentId?: string;
  },
): Promise<void> {
  const { handleChatSendWithSkillWorkshopProposalRevision } =
    await import("./chat-send-handler.js");
  const chatParams = {
    sessionKey: params.sessionKey,
    agentId: params.targetAgentId ?? params.agentId,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    message: params.instructions,
    deliver: false,
    queueMode: "followup" as const,
    systemProvenanceReceipt: buildRevisionAgentInstruction(params.proposal),
    suppressCommandInterpretation: true,
    idempotencyKey: params.idempotencyKey,
  };
  await handleChatSendWithSkillWorkshopProposalRevision(
    {
      ...opts,
      req: { ...opts.req, method: "chat.send", params: chatParams },
      params: chatParams,
    },
    {
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      proposalId: params.proposal.record.id,
      expectedRevisionHash: params.expectedRevisionHash,
    },
  );
}

/** Gateway request handlers for skill status, catalogs, installs, updates, and workshop proposals. */
export const skillsHandlers: GatewayRequestHandlers = {
  ...skillsUploadHandlers,
  ...skillProposalHistoryHandlers,
  "skills.status": ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsStatusParams, "skills.status", respond)) {
      return;
    }
    const agentId = params.agentId ?? tryResolveAmbientOwnerAgentId(context.getRuntimeConfig());
    const resolved = resolveSkillsAgentWorkspace({ ...params, agentId }, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    const report = buildRemoteAwareWorkspaceSkillStatus(resolved);
    respond(true, report, undefined);
  },
  "skills.securityVerdicts": async ({ params, respond, context }) => {
    if (
      !assertValidParams(
        params,
        validateSkillsSecurityVerdictsParams,
        "skills.securityVerdicts",
        respond,
      )
    ) {
      return;
    }
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    try {
      const report = buildRemoteAwareWorkspaceSkillStatus(resolved);
      const targets = collectClawHubVerdictTargets(report);
      if (targets.length === 0) {
        respond(true, { schema: "openclaw.skills.security-verdicts.v1", items: [] }, undefined);
        return;
      }
      const items = await fetchOpenClawSkillSecurityVerdicts(targets);
      respond(true, { schema: "openclaw.skills.security-verdicts.v1", items }, undefined);
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(err)));
    }
  },
  "skills.skillCard": ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsSkillCardParams, "skills.skillCard", respond)) {
      return;
    }
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    const report = buildWorkspaceSkillStatus(resolved.workspaceDir, {
      config: resolved.cfg,
      agentId: resolved.agentId,
    });
    const skill = report.skills.find((candidate) => candidate.skillKey === params.skillKey);
    if (!skill?.skillCard) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `skill card not found for ${params.skillKey}`),
      );
      return;
    }
    const content = readLocalSkillCardContentSync(skill.baseDir);
    if (content === undefined) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `skill card not readable for ${params.skillKey}`),
      );
      return;
    }
    respond(
      true,
      {
        schema: "openclaw.skills.skill-card.v1",
        skillKey: skill.skillKey,
        path: skill.skillCard.path,
        sizeBytes: skill.skillCard.sizeBytes,
        content,
      },
      undefined,
    );
  },
  "skills.bins": ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsBinsParams, "skills.bins", respond)) {
      return;
    }
    const cfg = context.getRuntimeConfig();
    const workspaceDirs = listAgentWorkspaceDirs(cfg);
    const bins = new Set<string>();
    for (const workspaceDir of workspaceDirs) {
      const entries = loadWorkspaceSkills(workspaceDir, { config: cfg });
      for (const bin of collectSkillBins(entries)) {
        bins.add(bin);
      }
    }
    respond(true, { bins: [...bins].toSorted() }, undefined);
  },
  "skills.search": async ({ params, respond }) => {
    if (!assertValidParams(params, validateSkillsSearchParams, "skills.search", respond)) {
      return;
    }
    try {
      const results = await searchSkillsFromClawHub({
        query: (params as { query?: string }).query,
        limit: (params as { limit?: number }).limit,
      });
      respond(true, { results }, undefined);
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(err)));
    }
  },
  "skills.detail": async ({ params, respond }) => {
    if (!assertValidParams(params, validateSkillsDetailParams, "skills.detail", respond)) {
      return;
    }
    try {
      // Same reference grammar as skills.install, so a client cannot review one publisher's
      // card and then install another's.
      const requested = parseRequestedClawHubSkillRef((params as { slug: string }).slug);
      if (requested.requestedReference) {
        // ClawHub has no source-qualified read endpoint, so reading this by bare slug would
        // show a same-slug registry skill while install resolves the external artifact.
        // Refusing keeps review and install on one identity until that contract exists.
        respond(
          false,
          undefined,
          errorShape(
            ErrorCodes.INVALID_REQUEST,
            `ClawHub cannot return details for ${requested.requestedReference}; external skill sources are install-only. Install it directly, or run "openclaw skills install ${requested.requestedReference}".`,
          ),
        );
        return;
      }
      const detail = await fetchClawHubSkillDetail({
        slug: requested.slug,
        ...(requested.ownerHandle ? { ownerHandle: requested.ownerHandle } : {}),
      });
      respond(true, detail, undefined);
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(err)));
    }
  },
  "skills.curator.status": async ({ params, respond }) => {
    if (
      !assertValidParams(
        params,
        validateSkillsCuratorStatusParams,
        "skills.curator.status",
        respond,
      )
    ) {
      return;
    }
    respond(true, getSkillCuratorStatus(), undefined);
  },
  "skills.curator.pin": (options) =>
    respondRetiredSkillCuratorAction(options, "skills.curator.pin"),
  "skills.curator.unpin": (options) =>
    respondRetiredSkillCuratorAction(options, "skills.curator.unpin"),
  "skills.curator.restore": (options) =>
    respondRetiredSkillCuratorAction(options, "skills.curator.restore"),
  "skills.proposals.list": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.list",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalsListParams,
      run: (_parsedParams, resolved) =>
        // 【2026-12-01】`"page"`：工坊页面的列表读取。循环里每条待处理提案都要读一次、
        // （新建类的）对账一次，其中任何一条的锁被占，此前都会让整个列表卡住
        // （引擎侧实测 146 秒才报错，客户端 20 秒超时）。拿不到锁就跳过这一条。
        // 详见 listSkillProposals 的 `mode` 参数。其它 6 个调用方保持默认。
        listSkillProposals(
          { agentId: resolved.agentId, workspaceDir: resolved.workspaceDir },
          "page",
        ),
    });
  },
  "skills.proposals.events.list": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.events.list",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalEventsListParams,
      run: async (parsedParams, resolved) =>
        listSkillProposalEvents({
          workspaceDir: resolved.workspaceDir,
          agentId: resolved.agentId,
          proposalId: parsedParams.proposalId,
          afterSequence: parsedParams.afterSequence,
          limit: parsedParams.limit,
        }),
    });
  },
  "skills.proposals.inspect": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.inspect",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalInspectParams,
      run: async (parsedParams, resolved) => {
        // 【2026-12-01】`"page"`：这是工坊页面的纯显示读取（采纳按钮亮不亮靠这里的
        // revisionHash）。拿不到目标锁时降级为读库里现存的内容，不报错、不长等 ——
        // 此前模型在对话里建 / 改提案时会占着锁十几秒到两分钟，页面一读就超时，
        // 按钮一直灰、提示「数据没读取到」。详见 inspectSkillProposal 的 `mode` 参数。
        // ⚠️ 下面的 requestRevision / rollback 是写操作的前置，**不要**跟着改成 page。
        const proposal = await inspectSkillProposal(
          parsedParams.proposalId,
          {
            agentId: resolved.agentId,
            workspaceDir: resolved.workspaceDir,
          },
          "page",
        );
        if (!proposal) {
          respond(
            false,
            undefined,
            errorShape(
              ErrorCodes.INVALID_REQUEST,
              `Skill proposal not found: ${parsedParams.proposalId}`,
            ),
          );
          return SKILL_PROPOSAL_RESPONSE_HANDLED;
        }
        // 1127：附带回退链摘要 —— 前端点「回退上一版」前据此判断有没有上一版、
        // 上一版是哪个版本。口径与 rollbackSkillVersion 同一套（见
        // buildRollbackChainSummary 的注释）。读链失败不拖垮详情：不带摘要，
        // 前端按「拿不到链」处理（不弹确认窗，交给引擎判定）。
        // ⚠️ buildRollbackChainSummary 是**同步**函数（内部全是 node:sqlite 的同步读），
        // 不能 `.catch()` —— 1128 现场：对同步函数调 .catch 直接抛
        // "o3g(...).catch is not a function"，inspect 100% 报错 ⇒ 前端拿不到
        // revisionHash ⇒ 回退按钮全部置灰。同步调用只能用 try/catch 兜。
        let rollbackChain: SkillProposalRollbackChainSummary | undefined;
        try {
          rollbackChain = buildRollbackChainSummary(proposal.record.target.skillFile);
        } catch (error) {
          log.warn(
            `skills.proposals.inspect: rollback chain summary failed for ${parsedParams.proposalId}: ${String(error)}`,
          );
        }
        // 【2026-12-04 算法定案】「本次已优化 N 个维度」—— 记录上还没有这个字段的提案，
        // 在这里按需算一份带回去。针对的是**这套计算上线之前就已经存在的待审批提案**
        // （用户拍板：这些也要有数字）。新写入的提案在写入时就算好存在记录上了，不会走到这里。
        // ⚠️ 只算不写回：本入口是页面的纯显示读取（上面的 `"page"`），设计上不抢锁、不改记录。
        // ⚠️ 进化前那一侧取的是**磁盘上现在**的 SKILL.md。如果技能在提案生成之后被改过，
        //    算出的数字和提案刚生成时不完全一样 —— 已知并接受。
        // ⚠️ 读文件 / 评分失败都不拖垮详情：不带这个字段，界面那条扫描结果条不显示
        //    （与上面回退链摘要同一处理方式）。computeOptimizedDimensionsForProposal 是
        //    同步纯计算，内部已自带 try/catch 降级；这里兜的是读磁盘文件那一步。
        let optimizedDimensions = proposal.record.optimizedDimensions;
        if (!optimizedDimensions && proposal.record.status === "pending") {
          try {
            const liveSkillContent = await readWorkspaceSkillFile(proposal.record.target.skillFile);
            optimizedDimensions =
              computeOptimizedDimensionsForProposal({
                candidateText: proposal.content,
                baselineText: liveSkillContent,
              }) ?? undefined;
          } catch (error) {
            log.warn(
              `skills.proposals.inspect: optimized dimensions failed for ${parsedParams.proposalId}: ${String(error)}`,
            );
          }
        }
        // 【2026-12-07 产品口径】回退只恢复磁盘、不改提案记录。这里按回退链摘要附带
        // 「技能当前状态」，界面据此把详情显示成回退后的当前版本（已回退标记 / 当前
        // 正文 / 生效版本号），而不是继续显示被退那一版的提案内容。
        // 判定与回退函数同一口径：这条提案 = 链上某一行；那一行标了 rolledBackAt 即已回退。
        // 读盘失败不拖垮详情（与上面两处同一处理方式）：不带这个字段，界面照提案内容显示。
        let currentSkill: SkillProposalCurrentSkillState | undefined;
        if (rollbackChain) {
          const ownEntry = rollbackChain.entries.find(
            (chainEntry) => chainEntry.proposalId === proposal.record.id,
          );
          const active = rollbackChain.active;
          if (ownEntry) {
            try {
              const diskContent = await readWorkspaceSkillFile(proposal.record.target.skillFile);
              currentSkill = {
                rolledBack: ownEntry.rolledBackAt !== null,
                ...(diskContent !== null ? { currentContent: diskContent } : {}),
                ...(active?.version ? { activeVersion: active.version } : {}),
              };
            } catch (error) {
              log.warn(
                `skills.proposals.inspect: current skill state failed for ${parsedParams.proposalId}: ${String(error)}`,
              );
            }
          }
        }
        return projectGatewaySkillProposalReadResult({
          ...proposal,
          ...(rollbackChain ? { rollbackChain } : {}),
          ...(currentSkill ? { currentSkill } : {}),
          ...(optimizedDimensions ? { record: { ...proposal.record, optimizedDimensions } } : {}),
        });
      },
    });
  },
  "skills.proposals.evaluate": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.evaluate",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalEvaluateParams,
      run: (parsedParams, resolved) =>
        evaluateSkillProposal({
          workspaceDir: resolved.workspaceDir,
          agentId: resolved.agentId,
          eventActor: { type: "gateway" },
          proposalId: parsedParams.proposalId,
          expectedRevisionHash: parsedParams.expectedRevisionHash,
          correlationId: parsedParams.correlationId,
          trigger: "manual",
        }).then(projectGatewaySkillProposalResult),
    });
  },
  "skills.proposals.create": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.create",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalCreateParams,
      run: (parsedParams, resolved) =>
        proposeCreateSkill({
          workspaceDir: resolved.workspaceDir,
          agentId: resolved.agentId,
          eventActor: { type: "gateway" },
          config: resolved.cfg,
          name: parsedParams.name,
          description: parsedParams.description,
          content: parsedParams.content,
          supportFiles: parsedParams.supportFiles,
          createdBy: "gateway",
          goal: parsedParams.goal,
          evidence: parsedParams.evidence,
        }).then(projectGatewaySkillProposalReadResult),
    });
  },
  "skills.proposals.update": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.update",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalUpdateParams,
      run: (parsedParams, resolved) =>
        proposeUpdateSkill({
          workspaceDir: resolved.workspaceDir,
          config: resolved.cfg,
          agentId: resolved.agentId,
          eventActor: { type: "gateway" },
          skillName: parsedParams.skillName,
          description: parsedParams.description,
          content: parsedParams.content,
          supportFiles: parsedParams.supportFiles,
          createdBy: "gateway",
          goal: parsedParams.goal,
          evidence: parsedParams.evidence,
        }).then(projectGatewaySkillProposalReadResult),
    });
  },
  "skills.proposals.revise": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.revise",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalReviseParams,
      run: (parsedParams, resolved) =>
        reviseSkillProposal({
          workspaceDir: resolved.workspaceDir,
          agentId: resolved.agentId,
          eventActor: { type: "gateway" },
          config: resolved.cfg,
          proposalId: parsedParams.proposalId,
          expectedRevisionHash: parsedParams.expectedRevisionHash,
          correlationId: parsedParams.correlationId,
          content: parsedParams.content,
          supportFiles: parsedParams.supportFiles,
          description: parsedParams.description,
          goal: parsedParams.goal,
          evidence: parsedParams.evidence,
        }).then(projectGatewaySkillProposalReadResult),
    });
  },
  "skills.proposals.requestRevision": async (opts) => {
    const { params, respond, context } = opts;
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.requestRevision",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalRequestRevisionParams,
      run: async (parsedParams, resolved) => {
        const expectedRevisionHash = parsedParams.expectedRevisionHash;
        const proposal = await inspectSkillProposal(parsedParams.proposalId, {
          agentId: resolved.agentId,
          workspaceDir: resolved.workspaceDir,
        });
        if (!proposal) {
          respond(
            false,
            undefined,
            errorShape(
              ErrorCodes.INVALID_REQUEST,
              `Skill proposal not found: ${parsedParams.proposalId}`,
            ),
          );
          return SKILL_PROPOSAL_RESPONSE_HANDLED;
        }
        if (proposal.record.status !== "pending") {
          respond(
            false,
            undefined,
            errorShape(
              ErrorCodes.INVALID_REQUEST,
              `Skill proposal is not pending: ${parsedParams.proposalId}`,
            ),
          );
          return SKILL_PROPOSAL_RESPONSE_HANDLED;
        }
        assertExpectedRevisionHash(proposal.revisionHash, expectedRevisionHash);
        await forwardSkillWorkshopRevisionToChatSend(opts, {
          agentId: resolved.agentId,
          expectedRevisionHash,
          idempotencyKey: parsedParams.idempotencyKey,
          instructions: parsedParams.instructions,
          proposal,
          workspaceDir: resolved.workspaceDir,
          sessionId: parsedParams.sessionId,
          sessionKey: parsedParams.sessionKey,
          targetAgentId: parsedParams.targetAgentId
            ? normalizeAgentId(parsedParams.targetAgentId)
            : undefined,
        });
        return SKILL_PROPOSAL_RESPONSE_HANDLED;
      },
    });
  },
  "skills.proposals.apply": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.apply",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalDecisionParams,
      run: (parsedParams, resolved) =>
        applySkillProposal({
          workspaceDir: resolved.workspaceDir,
          agentId: resolved.agentId,
          eventActor: { type: "gateway" },
          config: resolved.cfg,
          proposalId: parsedParams.proposalId,
          expectedRevisionHash: parsedParams.expectedRevisionHash,
          correlationId: parsedParams.correlationId,
          reason: parsedParams.reason,
        }).then(projectGatewaySkillProposalResult),
    });
  },
  "skills.proposals.reject": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.reject",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalDecisionParams,
      run: (parsedParams, resolved) =>
        rejectSkillProposal({
          workspaceDir: resolved.workspaceDir,
          agentId: resolved.agentId,
          eventActor: { type: "gateway" },
          proposalId: parsedParams.proposalId,
          expectedRevisionHash: parsedParams.expectedRevisionHash,
          correlationId: parsedParams.correlationId,
          reason: parsedParams.reason,
        }).then(projectGatewaySkillProposalRecord),
    });
  },
  "skills.proposals.rollback": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.rollback",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalRollbackParams,
      run: async (parsedParams, resolved) => {
        // 1118（自进化 S4）：多级版本回退的网关入口。proposal 只用来定位目标
        // 技能（target.skillFile/skillDir）+ 校验操作者的乐观锁视图；真正回退
        // 到哪一版由 rollback 链的活跃条目决定（rollbackSkillVersion 内部）。
        const proposal = await inspectSkillProposal(parsedParams.proposalId, {
          agentId: resolved.agentId,
          workspaceDir: resolved.workspaceDir,
        });
        if (!proposal) {
          respond(
            false,
            undefined,
            errorShape(
              ErrorCodes.INVALID_REQUEST,
              `Skill proposal not found: ${parsedParams.proposalId}`,
            ),
          );
          return SKILL_PROPOSAL_RESPONSE_HANDLED;
        }
        assertExpectedRevisionHash(proposal.revisionHash, parsedParams.expectedRevisionHash);
        const workshopConfig = resolveSkillWorkshopConfig(resolved.cfg);
        const outcome = await rollbackSkillVersion({
          workspaceDir: resolved.workspaceDir,
          targetSkillFile: proposal.record.target.skillFile,
          proposal: proposal.record,
          symlinkPolicy: {
            allowWrites: workshopConfig.allowSymlinkTargetWrites,
            allowedTargetRealPaths: workshopConfig.allowSymlinkTargetWrites
              ? resolveAllowedSkillSymlinkTargetRealPaths(resolved.cfg)
              : [],
          },
        });
        return {
          status: outcome.status,
          ...(outcome.status === "skipped" ? { reason: outcome.reason } : {}),
          ...(outcome.status === "ok" && outcome.restoredSequence
            ? { restoredSequence: outcome.restoredSequence }
            : {}),
          // 1125（回退口径）：ok 时带版本标签（上一条提案的 proposedVersion，
          // 前端补成 V2.0 展示「已经回退至 V2.0 版本」）。1125c：撤销/不采纳线
          // 已按产品口径删除，最后一个版本回退 = 原版 skipped 灰提示。
          ...(outcome.status === "ok" && outcome.restoredVersion
            ? { restoredVersion: outcome.restoredVersion }
            : {}),
          targetSkillFile: proposal.record.target.skillFile,
        };
      },
    });
  },
  "skills.proposals.mergeMarket": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.mergeMarket",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalMergeMarketParams,
      run: async (parsedParams, resolved) => {
        // 1118（自进化 S5）：市场更新融合。客户端已把市场包下下来、抽出市场版
        // SKILL.md 全文传进来；本地版本由网关自己从 workspace 磁盘读（权威源，
        // 客户端传的话可能读的是 skills 根目录那份而非 workspace 生效那份）。
        const status = buildWorkspaceSkillStatus(resolved.workspaceDir, {
          config: resolved.cfg,
          agentId: resolved.agentId,
        });
        const targetSkill = resolveSkillStatusEntry(status.skills, parsedParams.skillKey);
        if (!targetSkill) {
          return {
            status: "error" as const,
            error: `Skill not found in workspace: ${parsedParams.skillKey}`,
          };
        }
        // 1119（加密分支合并对齐）：加密技能不做市场融合——磁盘是 OCENC1 密文，
        // readWorkspaceSkillFile 读出的密文喂给融合模型等于废 run；且融合后走
        // propose+apply 写盘会撞加密写守卫（host-file-write encrypted guard）。
        // 与工坊三道闸（加密分支 98de72b23）同一口径，返回 error 由客户端弹提示。
        if (isEncryptedSkillFileSync(targetSkill.filePath)) {
          return {
            status: "error" as const,
            error: `Skill is encrypted and cannot participate in market merge: ${parsedParams.skillKey}`,
          };
        }
        const localContent = await readWorkspaceSkillFile(targetSkill.filePath);
        if (localContent === null) {
          return {
            status: "error" as const,
            error: `Skill file is missing: ${targetSkill.filePath}`,
          };
        }
        const outcome = await mergeMarketSkillVersion({
          agentId: resolved.agentId,
          config: resolved.cfg,
          localContent,
          marketContent: parsedParams.marketContent,
          skillKey: parsedParams.skillKey,
          workspaceDir: resolved.workspaceDir,
        });
        if (outcome.status === "error") {
          return { status: "error" as const, error: outcome.error };
        }
        // 1118（算法口径答复 Q1）：融合结果作为**基线**落盘——走标准提案链路
        // （proposeUpdateSkill → applySkillProposal），而不是直接写文件：
        //  - apply 内部自动追加回退链 seq 记录（previousContent = 融合前磁盘内容，
        //    即算法说的「市场原始版本快照」最底线可回退）；
        //  - applied 右移计数窗口 ⇒ 后续进化从融合基线起重新数（「把这个作为
        //    基线」的语义）；
        //  - 状态机/事件/安全扫描全套复用，客户端随后走原 upgrade 路径装的
        //    也是同一份融合内容（prepare 前磁盘已是融合版，提案 target 哈希一致）。
        // 注意顺序：先 propose+apply（写盘），再 revise pending 提案——revise 的
        // 基线是「融合后磁盘」，先写盘才对得上。
        // expectedCurrentContentHash 绑定的是 propose 时磁盘现状（= localContent，
        // 融合前内容），防「融合 run 期间磁盘被别的路径改了」的竞态。
        const baselineProposal = await proposeUpdateSkill({
          agentId: resolved.agentId,
          workspaceDir: resolved.workspaceDir,
          skillName: parsedParams.skillKey,
          content: outcome.mergedContent,
          description: "marketplace-merge: 市场版本与本地改进的融合基线",
          createdBy: "skill-workshop",
          ...(localContent
            ? { expectedCurrentContentHash: hashSkillProposalContent(localContent) }
            : {}),
          config: resolved.cfg,
        });
        await applySkillProposal({
          agentId: resolved.agentId,
          workspaceDir: resolved.workspaceDir,
          config: resolved.cfg,
          proposalId: baselineProposal.record.id,
          expectedRevisionHash: baselineProposal.revisionHash,
          eventActor: { type: "gateway" },
          reason: "marketplace merge baseline",
        });
        // 融合基线已落盘 → revise pending 提案到新基线（失败不影响主结果，
        // market-merge 内部已降级 warn）。
        const revisedProposalId = await revisePendingProposalAfterMerge({
          agentId: resolved.agentId,
          workspaceDir: resolved.workspaceDir,
          skillKey: parsedParams.skillKey,
          mergedContent: outcome.mergedContent,
        });
        return {
          status: "ok" as const,
          mergedContent: outcome.mergedContent,
          ...(revisedProposalId ? { revisedProposalId } : {}),
        };
      },
    });
  },
  "skills.proposals.quarantine": async ({ params, respond, context }) => {
    await runSkillsProposalWorkspaceHandler({
      method: "skills.proposals.quarantine",
      rawParams: params,
      respond,
      context,
      validate: validateSkillsProposalActionParams,
      run: (parsedParams, resolved) =>
        quarantineSkillProposal({
          workspaceDir: resolved.workspaceDir,
          agentId: resolved.agentId,
          eventActor: { type: "gateway" },
          proposalId: parsedParams.proposalId,
          expectedRevisionHash: parsedParams.expectedRevisionHash,
          correlationId: parsedParams.correlationId,
          reason: parsedParams.reason,
        }).then(projectGatewaySkillProposalRecord),
    });
  },
  "skills.install": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsInstallParams, "skills.install", respond)) {
      return;
    }
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    const cfg = resolved.cfg;
    const workspaceDirRaw = resolved.workspaceDir;
    // Skill installs are intentionally routed by source; each source owns its
    // validation, provenance checks, and result payload shape.
    if (params && typeof params === "object" && "source" in params && params.source === "clawhub") {
      const p = params as {
        source: "clawhub";
        slug: string;
        version?: string;
        force?: boolean;
      };
      const result = await installClawHubSkillDeduped({
        workspaceDir: workspaceDirRaw,
        slug: p.slug,
        version: p.version,
        force: Boolean(p.force),
        logger: context.logGateway,
        config: cfg,
      });
      const errorDetails = result.ok ? undefined : buildClawHubTrustErrorDetails(result);
      respond(
        result.ok,
        result.ok
          ? {
              ok: true,
              message: `Installed ${result.slug}@${result.version}`,
              stdout: "",
              stderr: "",
              code: 0,
              slug: result.slug,
              version: result.version,
              targetDir: result.targetDir,
              ...(result.warning ? { warning: result.warning } : {}),
            }
          : result,
        result.ok
          ? undefined
          : errorShape(
              ErrorCodes.UNAVAILABLE,
              result.error,
              errorDetails ? { details: errorDetails } : undefined,
            ),
      );
      return;
    }
    if (params && typeof params === "object" && "source" in params && params.source === "upload") {
      const p = params as {
        source: "upload";
        uploadId: string;
        slug: string;
        force?: boolean;
        sha256?: string;
        timeoutMs?: number;
      };
      const result = await installUploadedSkillArchive({
        uploadId: p.uploadId,
        slug: p.slug,
        force: Boolean(p.force),
        sha256: p.sha256,
        timeoutMs: p.timeoutMs,
        workspaceDir: workspaceDirRaw,
        config: cfg,
        log: context.logGateway,
      });
      const errorCode =
        !result.ok && result.errorKind === "invalid-request"
          ? ErrorCodes.INVALID_REQUEST
          : ErrorCodes.UNAVAILABLE;
      const responseResult = result.ok
        ? result
        : {
            ok: false,
            error: result.error,
            errorCode,
          };
      respond(
        result.ok,
        responseResult,
        result.ok ? undefined : errorShape(errorCode, result.error),
      );
      return;
    }
    const p = params as {
      name: string;
      installId: string;
      timeoutMs?: number;
    };
    const result = await installSkill({
      workspaceDir: workspaceDirRaw,
      skillName: p.name,
      installId: p.installId,
      timeoutMs: p.timeoutMs,
      config: cfg,
    });
    respond(
      result.ok,
      result,
      result.ok ? undefined : errorShape(ErrorCodes.UNAVAILABLE, result.message),
    );
  },
  "skills.update": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsUpdateParams, "skills.update", respond)) {
      return;
    }
    if (params && typeof params === "object" && "source" in params && params.source === "clawhub") {
      const p = params as {
        source: "clawhub";
        slug?: string;
        all?: boolean;
        force?: boolean;
      };
      if (!p.slug && !p.all) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, 'clawhub skills.update requires "slug" or "all"'),
        );
        return;
      }
      if (p.slug && p.all) {
        respond(
          false,
          undefined,
          errorShape(
            ErrorCodes.INVALID_REQUEST,
            'clawhub skills.update accepts either "slug" or "all", not both',
          ),
        );
        return;
      }
      const resolved = resolveSkillsAgentWorkspace(params, context);
      if (!resolved.ok) {
        respond(false, undefined, resolved.error);
        return;
      }
      const results = await updateSkillsFromClawHub({
        workspaceDir: resolved.workspaceDir,
        slug: p.slug,
        ...(p.force ? { force: true } : {}),
        logger: context.logGateway,
        config: resolved.cfg,
      });
      const errors = results.filter((result) => !result.ok);
      const warnings = collectClawHubTrustWarnings(results);
      respond(
        errors.length === 0,
        {
          ok: errors.length === 0,
          skillKey: p.slug ?? "*",
          config: {
            source: "clawhub",
            results,
          },
        },
        errors.length === 0
          ? undefined
          : errorShape(ErrorCodes.UNAVAILABLE, errors.map((result) => result.error).join("; "), {
              details: {
                results,
                ...(warnings.length > 0 ? { warnings } : {}),
              },
            }),
      );
      return;
    }
    const p = params as {
      skillKey: string;
      enabled?: boolean;
      apiKey?: string;
      env?: Record<string, string>;
    };
    const updated = await updateSkillConfigEntry(p);
    respond(
      true,
      { ok: true, skillKey: p.skillKey, config: redactConfigObject(updated) },
      undefined,
    );
  },
};
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
