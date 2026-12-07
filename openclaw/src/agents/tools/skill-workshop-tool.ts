import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
/**
 * Skill Workshop built-in tool.
 *
 * Exposes proposal create/update/review/apply actions while the workshop service owns persistence.
 */
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { sha256Hex } from "../../infra/crypto-digest.js";
import { applyAutonomousSkillProposal } from "../../skills/workshop/autonomous-apply.js";
import {
  AUTONOMOUS_SKILL_MAX_CHARS,
  type SkillCollectionReconcileContext,
} from "../../skills/workshop/collection-contracts.js";
import { resolveSkillWorkshopConfig } from "../../skills/workshop/config.js";
import { stripProposalFrontmatterForSkill } from "../../skills/workshop/frontmatter.js";
import { resolveSkillWorkshopProjectionBudgets } from "../../skills/workshop/model-context-budget.js";
import { isRecoverableReviewRejection } from "../../skills/workshop/review-rejection.js";
import {
  applySkillProposal,
  composeSkillBodyPatch,
  evaluateSkillProposal,
  inspectSkillProposal,
  listSkillProposals,
  proposeCreateSkill,
  proposeUpdateSkill,
  quarantineSkillProposal,
  rejectSkillProposal,
  resolvePendingSkillProposal,
  reviseSkillProposal,
  SkillProposalStaleTargetError,
} from "../../skills/workshop/service.js";
import { PROPOSAL_DRAFT_FILE } from "../../skills/workshop/store-record.js";
import type {
  SkillProposalOrigin,
  SkillProposalReadResult,
  SkillWorkshopProposalMutationBudget,
  SkillWorkshopProposalReviewCompletion,
  SkillWorkshopProposalRevisionConstraint,
} from "../../skills/workshop/types.js";
import { readWritableWorkspaceSkill } from "../../skills/workshop/workspace-skill-read.js";
import {
  asToolParamsRecord,
  readToolStringParam,
  ToolInputError,
  type AnyAgentTool,
} from "./common.js";
import {
  executeSkillCollectionHistory,
  executeSkillCollectionReconcile,
  executeSkillCollectionRestore,
  recordSkillCollectionReadReceipt,
} from "./skill-workshop-tool-collection.js";
import { buildSkillWorkshopToolDescription } from "./skill-workshop-tool-description.js";
import {
  actionResult,
  assertAutonomousSkillSize,
  beginProposalReviewMutation,
  completeProposalReview,
  proposalMutationText,
  proposalResult,
  proposalReviewPhase,
  readLifecycleProposalIdParam,
  readListLimitParam,
  readProposalForInspect,
  readProposalStatusParam,
  readSupportFilesParam,
  skillWorkshopAgentEventActor,
} from "./skill-workshop-tool-helpers.js";
import {
  assertSkillPatchRunUsage,
  executePrepareSkillPatch,
  readSkillPatchText,
  resolveSkillPatchAuthorization,
} from "./skill-workshop-tool-patch.js";
import {
  formatProposalEvaluation,
  formatProposalInspect,
  formatProposalList,
  listProposalEntries,
  resolveProposalInspectArtifact,
} from "./skill-workshop-tool-presentation.js";
import {
  buildSkillWorkshopToolSchema,
  resolveProposalOnlyActions,
  SKILL_PROPOSAL_STATUSES,
  SKILL_WORKSHOP_ACTIONS,
} from "./skill-workshop-tool-schema.js";

const SKILL_WORKSHOP_MUTATION_ACTIONS = new Set(["create", "patch", "update", "revise"]);
/**
 * 【2026-12-03 技能进化描述文案优化】自进化写提案时缺 `goal` 的拒绝文案。
 * 这类拒绝属于「模型补上参数就能过」的输入校验，不能让整批扫描被判成「未完成」：
 * update 的拒绝发生在扣写机会之前，本来就不进计数；revise 的拒绝在计数段之内，
 * 靠 `review-rejection.ts` 的前缀表把它归到 rejectedMutations（改文案要同改那里）。
 */
const SKILL_PROPOSAL_GOAL_REQUIRED_MESSAGE =
  "skill proposal is missing the change description: pass `goal` as one Chinese sentence " +
  "naming the step that changes and the symptom it removes (see \"Writing the improvement note\").";
/**
 * 【2026-12-07 测试机 1.2.2】自进化写提案时 `goal` 不含中文字符的拒绝文案。
 * 工坊卡片原样显示 `goal`、没有翻译层：提示词里的「写中文」只是软约束，模型照写英文时
 * 中文界面上就出现整段英文（现场：一条等了 3 天的 Docx 提案）。⇒ 与「缺 goal」同一处理，
 * 模型被拒后重写成中文即可。拒绝文案同步登记在 review-rejection.ts 的前缀表里。
 */
const SKILL_PROPOSAL_GOAL_LANGUAGE_MESSAGE =
  "skill proposal `goal` must be written in Chinese: it is shown verbatim in a Chinese UI and has " +
  "no translation layer. Rewrite the change description in Chinese and call again " +
  "(see \"Writing the improvement note\").";
/** `goal` 是否已写成中文：含任意汉字即算（允许夹带 docx / API 这类产品名与术语）。 */
const containsHan = (text: string): boolean => /\p{Script=Han}/u.test(text);
/**
 * 【2026-12-03】自进化写提案时携带依赖文件（`support_files`）的拒绝文案。
 * 自进化只改 SKILL.md：回退链只存 SKILL.md 的快照，依赖文件改了回不去。
 */
const SKILL_PROPOSAL_SUPPORT_FILES_FORBIDDEN_MESSAGE =
  "this Skill Workshop review only changes SKILL.md: remove `support_files` and put the change " +
  "in `proposal_content` (existing support files stay as they are; they cannot be rolled back).";
/**
 * 【2026-12-02】改写技能终态的动作 —— 采纳 / 不采纳 / 隔离。
 * `propose` 模式下这三个动作只属于用户（工坊界面），模型不能自己调，见 execute 里的硬闸。
 */
const OPERATOR_ONLY_LIFECYCLE_ACTIONS = new Set(["apply", "reject", "quarantine"]);
function isOperatorOnlyLifecycleAction(action: string): boolean {
  return OPERATOR_ONLY_LIFECYCLE_ACTIONS.has(action);
}
function requireProposalContent(content: string | undefined): string {
  if (content === undefined) {
    throw new ToolInputError("proposal_content required");
  }
  return content;
}

/**
 * action=create 的技能名。模型会写成 `name` / `skill_name` / `skillName` 三种拼法，
 * 但只有 `name` 是 create 的正式字段（`skill_name` 属于 update/prepare_patch/patch/read 系）。
 *
 * 2026-10-27 现场：审阅官写 `skillName` → 校验拒 → 被提示引到 `skill_name` → 仍然拒
 * （这里报 `name required`）。两次失败被计进 `failedMutations`，收尾的 `action=complete`
 * 因此被 `resolveSkillHistoryScanReviewOutcome` 永久拒绝，整批扫描白跑并弹英文报错。
 * ⇒ 三种拼法都收，让「猜字段名」不再可能拖垮一整个 run。
 */
function readCreateSkillName(params: Record<string, unknown>): string {
  const name =
    readToolStringParam(params, "name") ??
    readToolStringParam(params, "skill_name") ??
    readToolStringParam(params, "skillName");
  if (name === undefined) {
    throw new ToolInputError("name required");
  }
  return name;
}

function bindProposalRevisionConstraint(
  params: Record<string, unknown>,
  action: string,
  constraint: SkillWorkshopProposalRevisionConstraint | undefined,
): Record<string, unknown> {
  if (!constraint) {
    return params;
  }
  if (!constraint.proposalId.trim()) {
    throw new ToolInputError("operator-reviewed proposal_id required");
  }
  if (!constraint.expectedRevisionHash.trim()) {
    throw new ToolInputError("operator-reviewed expected_revision_hash required");
  }
  if (action !== "inspect" && action !== "revise") {
    throw new ToolInputError(
      "this operator-requested Skill Workshop turn can only inspect or revise its reviewed proposal",
    );
  }
  const proposalId = readToolStringParam(params, "proposal_id", { label: "proposal_id" });
  if (proposalId && proposalId !== constraint.proposalId) {
    throw new ToolInputError("proposal_id conflicts with the operator-reviewed proposal");
  }
  if (readToolStringParam(params, "name")) {
    throw new ToolInputError("name cannot replace the operator-reviewed proposal_id");
  }
  const expectedRevisionHash = readToolStringParam(params, "expected_revision_hash");
  if (expectedRevisionHash && expectedRevisionHash !== constraint.expectedRevisionHash) {
    throw new ToolInputError(
      "expected_revision_hash conflicts with the operator-reviewed proposal revision",
    );
  }
  return {
    ...params,
    proposal_id: constraint.proposalId,
    expected_revision_hash: constraint.expectedRevisionHash,
  };
}

type SkillWorkshopToolOptions = {
  workspaceDir: string;
  config?: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  agentId?: string;
  origin?: SkillProposalOrigin;
  /** Internal reviewers may inspect and draft bounded pending proposals, never change lifecycle state. */
  proposalOnly?: boolean;
  /** Allows proposal-only sessions to draft update proposals for existing live skills. */
  updateProposals?: boolean;
  /**
   * 2026-10-30 需求方口径：这条 run 只做更新、不做新建（历史扫描专用）。
   * 置 true 时 `create` 会被移出本 run 的提案动作白名单；存量 create 提案的
   * 采纳/不采纳走 apply/reject，不受影响。
   */
  denyCreate?: boolean;
  /** Marks proposals created by an autonomous capture pipeline. */
  autonomousCapture?: boolean;
  /** Run-scoped budget shared by every tool instance created across retries. */
  proposalMutationBudget?: SkillWorkshopProposalMutationBudget;
  /** Optional durable completion latch shared across runner retries. */
  proposalReviewCompletion?: SkillWorkshopProposalReviewCompletion;
  /** Isolated collection review latch; when present only read/reconcile are exposed. */
  collectionReconcile?: SkillCollectionReconcileContext;
  /** Effective selected-model context used for every model-visible Workshop projection. */
  modelContextWindowTokens?: number;
  /** Exact proposal revision reviewed before this operator-requested revision turn. */
  proposalRevision?: SkillWorkshopProposalRevisionConstraint;
};

/** Create the Skill Workshop tool for proposal discovery and lifecycle actions. */
export function createSkillWorkshopTool(options: SkillWorkshopToolOptions): AnyAgentTool {
  const workshopConfig = resolveSkillWorkshopConfig(options.config);
  const projectionBudgets = resolveSkillWorkshopProjectionBudgets(options.modelContextWindowTokens);
  const readSkillHashes =
    options.collectionReconcile?.readSkillHashes ??
    options.proposalMutationBudget?.readSkillHashes ??
    new Map<string, string>();
  const preparedSkillPatches = options.proposalMutationBudget?.preparedSkillPatches ?? new Map();
  if (options.collectionReconcile) {
    options.collectionReconcile.readSkillHashes = readSkillHashes;
    options.collectionReconcile.readSkillTreeHashes ??= new Map();
  }
  if (options.proposalMutationBudget) {
    options.proposalMutationBudget.readSkillHashes = readSkillHashes;
    options.proposalMutationBudget.preparedSkillPatches = preparedSkillPatches;
  }
  // 【2026-12-01】提案模式下真正放行的动作。提到这里算，是为了**同时**喂给下面的 schema
  // 与 execute：模型看得见的枚举 = 运行时放行的集合，两边同源。
  // 此前 schema 列全集、execute 才按白名单拒 —— 模型看得见 `apply`，调了才被拒，
  // 审阅官被拒之后不再调 `complete`，整批停在「有进度、没收尾」
  // （现场：Windows 测试机 2026-11-30 18:32 `Skill Workshop does not own this skill path`）。
  // 详见 buildSkillWorkshopToolSchema 的 `allowedActions`。
  const proposalOnlyActions = resolveProposalOnlyActions(
    options.updateProposals === true,
    options.proposalReviewCompletion !== undefined,
    options.denyCreate === true,
  );
  return {
    label: "Skill Workshop",
    name: "skill_workshop",
    displaySummary: "Propose or improve a reusable skill",
    description: buildSkillWorkshopToolDescription({
      autonomousMode: workshopConfig.autonomous.mode,
      collectionOnly: options.collectionReconcile !== undefined,
      proposalRevision: options.proposalRevision !== undefined,
      denyCreate: options.denyCreate === true,
    }),
    parameters: buildSkillWorkshopToolSchema(
      options.collectionReconcile !== undefined,
      options.proposalRevision !== undefined,
      options.denyCreate === true,
      // 只在「提案模式且不是集合校对」时收窄 —— 与 execute 里那道白名单的生效条件一致。
      options.proposalOnly === true && !options.collectionReconcile ? proposalOnlyActions : undefined,
      // 【2026-12-02】propose 模式下把 apply/reject/quarantine 从动作说明里降级为「仅用户可用」。
      // 条件与 execute 里那道硬闸完全一致（propose 且非提案模式）。
      workshopConfig.autonomous.mode === "propose" && options.proposalOnly !== true,
    ),
    execute: async (_toolCallId, args) => {
      const rawParams = asToolParamsRecord(args);
      const action = readToolStringParam(rawParams, "action", { required: true });
      const params = bindProposalRevisionConstraint(rawParams, action, options.proposalRevision);
      const proposalActions = proposalOnlyActions;

      if (options.collectionReconcile && action !== "read" && action !== "reconcile") {
        throw new ToolInputError("this Skill Workshop session can only read and reconcile skills");
      }

      if (
        options.proposalOnly === true &&
        !options.collectionReconcile &&
        !proposalActions.includes(action)
      ) {
        throw new ToolInputError(
          `this Skill Workshop review allows only: ${proposalActions.join(", ")}`,
        );
      }

      // 2026-10-30 需求方口径：denyCreate 的 run（历史扫描）只做更新、不做新建。
      // 上面的白名单只在 proposalOnly 时生效，这里再补一道独立硬拦 —— 不管这条 run
      // 是不是提案模式，create 一律拒绝。存量 create 提案的采纳走 apply，不受影响。
      if (options.denyCreate === true && action === "create") {
        throw new ToolInputError(
          "this Skill Workshop session can only update existing skills; creating a new skill is not allowed",
        );
      }

      // 【2026-12-02】propose 模式 = 「只出提案，采纳/不采纳由用户在界面上手动确认」。
      // apply / reject / quarantine 是改写技能终态的动作，模型不能自己做。
      // 现场：Mac dev，propose 模式，对话里模型给 poetry-generator 建完提案 44 秒后
      // 自己调了 apply（事件表 actor=agent，14:58:19 created → 14:59:03 applied），
      // 用户没点过采纳，提案却从「待处理」消失、变成「已采纳」。
      // 这里是硬闸，不靠工具描述里的一句话约束（描述只是引导，模型可以不遵守）。
      // ⚠️ 作用范围 = 不是提案模式的普通对话工具。内部审阅 run（proposalOnly）另有
      //    自己的白名单，本来就到不了这里；auto 模式的自动采纳是既定行为，不动。
      if (
        isOperatorOnlyLifecycleAction(action) &&
        workshopConfig.autonomous.mode === "propose" &&
        options.proposalOnly !== true
      ) {
        throw new ToolInputError(
          `this Skill Workshop session cannot ${action} a proposal: autonomous mode propose keeps proposals pending until the user decides in Skill Workshop`,
        );
      }

      if (action === "complete") {
        if (!options.proposalReviewCompletion) {
          throw new ToolInputError("this Skill Workshop session cannot complete a review");
        }
        return await completeProposalReview(options.proposalReviewCompletion);
      }
      if (
        options.proposalReviewCompletion &&
        proposalReviewPhase(options.proposalReviewCompletion) !== "open"
      ) {
        throw new ToolInputError("this Skill Workshop review is already completing or complete");
      }

      if (action === "restore_collection") {
        return await executeSkillCollectionRestore(options);
      }

      if (action === "history") {
        return executeSkillCollectionHistory(options, projectionBudgets.collectionHistoryChars);
      }

      if (action === "read") {
        if (
          options.proposalOnly === true &&
          !options.collectionReconcile &&
          options.updateProposals !== true
        ) {
          throw new ToolInputError("this Skill Workshop session cannot read live skills");
        }
        const skill = await readWritableWorkspaceSkill(
          options.workspaceDir,
          readToolStringParam(params, "skill_name", { required: true, label: "skill_name" }),
          { config: options.config, agentId: options.agentId },
        );
        if (
          options.collectionReconcile &&
          !options.collectionReconcile.approvedSkillNames?.has(skill.skillKey)
        ) {
          throw new ToolInputError(`skill is outside this collection review: ${skill.skillKey}`);
        }
        const readMaxChars = projectionBudgets.artifactChars;
        const truncated = skill.content.length > readMaxChars;
        // A truncated read is context, not sight of the whole skill: it earns no
        // receipt, so oversized skills cannot be patched by a reviewer that never
        // saw their later content.
        if (options.collectionReconcile) {
          await recordSkillCollectionReadReceipt({
            context: options.collectionReconcile,
            readSkillHashes,
            skill,
            truncated,
          });
        } else if (truncated) {
          readSkillHashes.delete(skill.skillKey);
        } else {
          readSkillHashes.set(skill.skillKey, sha256Hex(skill.content));
          preparedSkillPatches.delete(skill.skillKey);
        }
        const sizeBytes = Buffer.byteLength(skill.content);
        const text = truncated
          ? truncateUtf16Safe(
              [
                `Skill: ${skill.skillKey} (${sizeBytes} bytes)`,
                "Content omitted: the complete skill exceeds the selected-model read budget.",
                options.collectionReconcile
                  ? "Next: leave this skill unlisted in the reconcile call; only the operator can change it."
                  : "Next: call action=prepare_patch with a non-empty exact old_string for a targeted patch, or use operator/CLI access for the complete skill. Full updates require a complete model read.",
              ].join("\n"),
              readMaxChars,
            )
          : skill.content;
        return {
          content: [{ type: "text", text }],
          details: { skillKey: skill.skillKey, sizeBytes, contentIncluded: !truncated },
        };
      }

      if (action === "prepare_patch") {
        if (
          options.proposalOnly === true &&
          !options.collectionReconcile &&
          options.updateProposals !== true
        ) {
          throw new ToolInputError("this Skill Workshop session cannot prepare live skill patches");
        }
        return await executePrepareSkillPatch({
          workspaceDir: options.workspaceDir,
          config: options.config,
          agentId: options.agentId,
          toolParams: params,
          preparedSkillPatches,
          proposalMutationBudgetRemaining: options.proposalMutationBudget?.remaining,
          maxChars: projectionBudgets.artifactChars,
        });
      }

      if (action === "reconcile") {
        if (!options.collectionReconcile) {
          throw new ToolInputError("only an isolated collection review can reconcile skills");
        }
        return await executeSkillCollectionReconcile({
          toolParams: params,
          workspaceDir: options.workspaceDir,
          readSkillHashes,
          context: options.collectionReconcile,
          config: options.config,
          agentId: options.agentId,
          env: options.env,
        });
      }

      if (action === "list") {
        const status = readProposalStatusParam(params, SKILL_PROPOSAL_STATUSES);
        const query = readToolStringParam(params, "query");
        const limit = readListLimitParam(params);
        const proposals = listProposalEntries({
          proposals: (
            await listSkillProposals({
              agentId: options.agentId,
              workspaceDir: options.workspaceDir,
              env: options.env,
            })
          ).proposals,
          status,
          query,
          limit,
        });
        return {
          content: [{ type: "text", text: formatProposalList(proposals) }],
          details: {
            proposals,
          },
        };
      }

      if (action === "inspect") {
        const proposal = await readProposalForInspect(
          params,
          options.workspaceDir,
          options.env,
          options.agentId,
        );
        const artifactPath = readToolStringParam(params, "artifact_path", {
          label: "artifact_path",
        });
        const artifact = resolveProposalInspectArtifact(proposal, artifactPath);
        if (!artifact) {
          const available = [
            PROPOSAL_DRAFT_FILE,
            ...(proposal.record.supportFiles ?? []).map((file) => file.path),
          ];
          throw new ToolInputError(
            truncateUtf16Safe(
              `proposal artifact not found: ${artifactPath}. Inspect without artifact_path for the bounded manifest. Available artifacts: ${available.join(", ")}`,
              projectionBudgets.artifactChars,
            ),
          );
        }
        const projection = formatProposalInspect(
          proposal,
          artifact,
          projectionBudgets.artifactChars,
        );
        return proposalResult(proposal, {
          contentText: projection.text,
          inspect: {
            artifactPath: artifact.path,
            artifactSizeBytes: artifact.sizeBytes,
            availableArtifacts: projection.availableArtifacts,
            contentIncluded: projection.contentIncluded,
          },
        });
      }

      if (action === "evaluate") {
        const evaluated = await evaluateSkillProposal({
          workspaceDir: options.workspaceDir,
          agentId: options.agentId,
          eventActor: skillWorkshopAgentEventActor(options.agentId),
          env: options.env,
          proposalId: readLifecycleProposalIdParam(params),
          expectedRevisionHash: readToolStringParam(params, "expected_revision_hash"),
          correlationId: readToolStringParam(params, "correlation_id"),
        });
        return {
          content: [
            {
              type: "text",
              text: formatProposalEvaluation(evaluated.evaluation, evaluated.record.id),
            },
          ],
          details: {
            id: evaluated.record.id,
            proposedVersion: evaluated.evaluation.proposedVersion,
            revisionHash: evaluated.evaluation.revisionHash,
            evaluation: evaluated.evaluation,
          },
        };
      }

      if (action === "apply") {
        const applied = await applySkillProposal({
          workspaceDir: options.workspaceDir,
          agentId: options.agentId,
          eventActor: skillWorkshopAgentEventActor(options.agentId),
          config: options.config,
          env: options.env,
          proposalId: readLifecycleProposalIdParam(params),
          expectedRevisionHash: readToolStringParam(params, "expected_revision_hash"),
          correlationId: readToolStringParam(params, "correlation_id"),
          reason: readToolStringParam(params, "reason"),
        });
        return actionResult(applied.record, {
          contentText: `Applied skill proposal ${applied.record.id}.`,
          targetSkillFile: applied.targetSkillFile,
        });
      }

      if (action === "reject") {
        const rejected = await rejectSkillProposal({
          workspaceDir: options.workspaceDir,
          agentId: options.agentId,
          eventActor: skillWorkshopAgentEventActor(options.agentId),
          env: options.env,
          proposalId: readLifecycleProposalIdParam(params),
          expectedRevisionHash: readToolStringParam(params, "expected_revision_hash"),
          correlationId: readToolStringParam(params, "correlation_id"),
          reason: readToolStringParam(params, "reason"),
        });
        return actionResult(rejected, {
          contentText: `Rejected skill proposal ${rejected.id}.`,
        });
      }

      if (action === "quarantine") {
        const quarantined = await quarantineSkillProposal({
          workspaceDir: options.workspaceDir,
          agentId: options.agentId,
          eventActor: skillWorkshopAgentEventActor(options.agentId),
          env: options.env,
          proposalId: readLifecycleProposalIdParam(params),
          expectedRevisionHash: readToolStringParam(params, "expected_revision_hash"),
          correlationId: readToolStringParam(params, "correlation_id"),
          reason: readToolStringParam(params, "reason"),
        });
        return actionResult(quarantined, {
          contentText: `Quarantined skill proposal ${quarantined.id}.`,
        });
      }

      const proposalContent = readToolStringParam(params, "proposal_content", {
        required: action !== "revise" && action !== "patch",
        label: "proposal_content",
        trim: false,
      });
      if (proposalContent !== undefined && proposalContent.trim().length === 0) {
        throw new ToolInputError("proposal_content required");
      }
      const supportFiles = readSupportFilesParam(params);
      const goal = readToolStringParam(params, "goal");
      const evidence = readToolStringParam(params, "evidence");

      // 【2026-12-03 技能进化描述文案优化】自进化写出的提案必须带 `goal`。
      // 工坊卡片上的描述读的就是 `goal`（空则回退技能功能介绍）：模型不填，卡片就退回
      // 老样子，而且没有任何征兆。所以这里按「缺失即拒绝」处理 —— 模型被拒后会补上，
      // 代价是这轮最多 3 次写机会少一次。
      // ⚠️ 作用范围只有自进化写提案（`proposalOnly` + `updateProposals`，即历史扫描 /
      //    定向回溯）。下面三类**不受影响**：
      //    · 采集模式（`collectionReconcile`，同样是 proposalOnly，但它只 read / reconcile）；
      //    · 用户在对话里主动让模型改技能（非 proposalOnly）；
      //    · create（历史扫描本来就不允许，见下方 denyCreate）。
      // ⚠️ revise 的入参省略 `goal` 表示「沿用原值」，所以它的判定放在 revise 分支里，
      //    要等读到原提案之后才能判（见下方「review revise requires a goal」）。
      if (
        action === "update" &&
        options.proposalOnly === true &&
        options.updateProposals === true &&
        !goal
      ) {
        throw new ToolInputError(SKILL_PROPOSAL_GOAL_REQUIRED_MESSAGE);
      }
      // 【2026-12-07】有了 `goal` 还得是中文（理由见 SKILL_PROPOSAL_GOAL_LANGUAGE_MESSAGE）。
      // 同样发生在扣写机会之前；范围与上面那条一致。
      if (
        action === "update" &&
        options.proposalOnly === true &&
        options.updateProposals === true &&
        goal &&
        !containsHan(goal)
      ) {
        throw new ToolInputError(SKILL_PROPOSAL_GOAL_LANGUAGE_MESSAGE);
      }
      // 【2026-12-03】自进化**只改 SKILL.md，不动依赖文件**（用户口径）。
      // 原因：「回退上一版」只把 SKILL.md 写回上一版（回退链只存 SKILL.md 的快照，见
      // rollback-chain.ts），依赖文件回不去。自进化一旦改了依赖文件，回退后就是
      // 「旧 SKILL.md + 新依赖文件」的两不对齐状态。⇒ 自进化写提案时禁止携带 support_files，
      // 存量技能已有的依赖文件原样保留、不受影响。提示词（history-scan-prompt.ts）里同一条限制。
      // ⚠️ 作用范围与上面 goal 那条一致：仅自进化写提案（历史扫描 / 定向回溯）。
      //    用户在对话里主动让模型写技能、带依赖文件，不受影响。
      if (
        (action === "update" || action === "revise" || action === "patch") &&
        options.proposalOnly === true &&
        options.updateProposals === true &&
        (supportFiles?.length ?? 0) > 0
      ) {
        throw new ToolInputError(SKILL_PROPOSAL_SUPPORT_FILES_FORBIDDEN_MESSAGE);
      }
      if (action === "patch" && options.proposalOnly === true && options.updateProposals !== true) {
        throw new ToolInputError("this Skill Workshop session cannot patch live skills");
      }
      const foregroundRepair = action === "patch" && options.proposalOnly !== true;
      if (foregroundRepair && workshopConfig.autonomous.mode === "off") {
        throw new ToolInputError("foreground skill repair is disabled by autonomous mode off");
      }
      let expectedCurrentContentHash: string | undefined;
      let currentSkillContent: string | undefined;
      const patchOldString = action === "patch" ? readSkillPatchText(params).oldString : undefined;
      const requiresRead = action === "patch" || (action === "update" && options.updateProposals);
      if (requiresRead) {
        // Full rewrites require a complete model read. A targeted patch may instead
        // redeem one exact span prepared from the authoritative full skill.
        const target = await readWritableWorkspaceSkill(
          options.workspaceDir,
          readToolStringParam(params, "skill_name", { required: true, label: "skill_name" }),
          { config: options.config, agentId: options.agentId },
        );
        const readHash = readSkillHashes.get(target.skillKey);
        const contentHash = sha256Hex(target.content);
        currentSkillContent = target.content;
        const preparedHash =
          action === "patch"
            ? resolveSkillPatchAuthorization({
                skill: target,
                oldString: patchOldString ?? "",
                readHash,
                preparedSkillPatches,
              })
            : undefined;
        if (
          !readHash &&
          !preparedHash &&
          !(
            action === "update" &&
            options.autonomousCapture === true &&
            target.content.length > AUTONOMOUS_SKILL_MAX_CHARS
          )
        ) {
          throw new ToolInputError(
            target.content.length > projectionBudgets.artifactChars
              ? action === "patch"
                ? `skill "${target.skillKey}" exceeds the reviewer read budget: call action=prepare_patch with the non-empty exact old_string before patching`
                : `skill "${target.skillKey}" exceeds the reviewer read budget and cannot be updated autonomously`
              : `read the live skill first: call action=read with skill_name "${target.skillKey}", then ${action === "patch" ? "quote its current text in the patch" : "rewrite it from the returned content"}`,
          );
        }
        if (readHash && readHash !== contentHash) {
          readSkillHashes.delete(target.skillKey);
          throw new ToolInputError(
            `skill "${target.skillKey}" changed since it was read: call action=read again and redraft the ${action} from the current content`,
          );
        }
        expectedCurrentContentHash = readHash ?? preparedHash ?? contentHash;
        if (action === "patch") {
          assertSkillPatchRunUsage({
            skill: target,
            foregroundRepair,
            runId: options.origin?.runId,
          });
          try {
            composeSkillBodyPatch(
              stripProposalFrontmatterForSkill(target.content),
              readSkillPatchText(params),
            );
          } catch (error) {
            throw new ToolInputError(error instanceof Error ? error.message : String(error));
          }
        }
      }

      if (
        options.autonomousCapture &&
        (action === "create" || action === "update" || action === "patch")
      ) {
        const name =
          action === "create"
            ? readToolStringParam(params, "name", { required: true })
            : readToolStringParam(params, "skill_name", { required: true, label: "skill_name" });
        const content =
          action === "patch"
            ? composeSkillBodyPatch(
                stripProposalFrontmatterForSkill(currentSkillContent ?? ""),
                readSkillPatchText(params),
              )
            : requireProposalContent(proposalContent);
        assertAutonomousSkillSize(
          name,
          readToolStringParam(params, "description"),
          content,
          currentSkillContent,
          workshopConfig.maxSkillBytes,
        );
      }

      const reservesMutation = SKILL_WORKSHOP_MUTATION_ACTIONS.has(action);
      if (
        reservesMutation &&
        options.proposalMutationBudget !== undefined &&
        options.proposalMutationBudget.remaining <= 0
      ) {
        throw new ToolInputError(
          "this Skill Workshop session has reached its proposal mutation limit",
        );
      }
      const releaseMutation = reservesMutation
        ? beginProposalReviewMutation(options.proposalReviewCompletion)
        : undefined;
      try {
        if (reservesMutation && options.proposalMutationBudget) {
          options.proposalMutationBudget.remaining -= 1;
        }

        let proposal: SkillProposalReadResult;
        let contentText: string;
        if (action === "create") {
          proposal = await proposeCreateSkill({
            workspaceDir: options.workspaceDir,
            agentId: options.agentId,
            eventActor: skillWorkshopAgentEventActor(options.agentId),
            config: options.config,
            env: options.env,
            name: readCreateSkillName(params),
            description: readToolStringParam(params, "description", { required: true }),
            content: requireProposalContent(proposalContent),
            supportFiles,
            createdBy: "skill-workshop",
            ...(options.autonomousCapture ? { autonomousCapture: true } : {}),
            ...(options.origin ? { origin: options.origin } : {}),
            goal,
            evidence,
          });
          contentText = proposalMutationText("Created skill proposal", proposal.record);
        } else if (action === "update") {
          proposal = await proposeUpdateSkill({
            workspaceDir: options.workspaceDir,
            agentId: options.agentId,
            eventActor: skillWorkshopAgentEventActor(options.agentId),
            config: options.config,
            env: options.env,
            skillName: readToolStringParam(params, "skill_name", {
              required: true,
              label: "skill_name",
            }),
            expectedCurrentContentHash,
            description: readToolStringParam(params, "description"),
            content: requireProposalContent(proposalContent),
            supportFiles,
            createdBy: "skill-workshop",
            ...(options.autonomousCapture ? { autonomousCapture: true } : {}),
            ...(options.origin ? { origin: options.origin } : {}),
            goal,
            evidence,
          });
          contentText = proposalMutationText("Created skill update proposal", proposal.record);
        } else if (action === "patch") {
          // No description forwarding: a patch may only change the quoted span, and
          // proposal rendering would regenerate frontmatter from a new description.
          proposal = await proposeUpdateSkill({
            workspaceDir: options.workspaceDir,
            agentId: options.agentId,
            eventActor: skillWorkshopAgentEventActor(options.agentId),
            config: options.config,
            env: options.env,
            skillName: readToolStringParam(params, "skill_name", {
              required: true,
              label: "skill_name",
            }),
            expectedCurrentContentHash,
            composePatch: readSkillPatchText(params),
            createdBy: "skill-workshop",
            ...(options.autonomousCapture || foregroundRepair ? { autonomousCapture: true } : {}),
            ...(options.origin ? { origin: options.origin } : {}),
            goal,
            evidence,
          });
          contentText = foregroundRepair
            ? workshopConfig.autonomous.mode === "propose"
              ? `Created skill patch proposal ${proposal.record.id} (pending) for ${proposal.record.target.skillKey}; autonomous mode propose requires operator review.`
              : proposalMutationText("Created skill patch proposal", proposal.record)
            : proposalMutationText("Created skill patch proposal", proposal.record);
        } else if (action === "revise") {
          let proposalId = options.proposalRevision?.proposalId;
          let expectedRevisionHash = options.proposalRevision?.expectedRevisionHash;
          if (!proposalId) {
            const pendingProposal = await resolvePendingSkillProposal({
              proposalId: readToolStringParam(params, "proposal_id", {
                label: "proposal_id",
              }),
              name: readToolStringParam(params, "name"),
              workspaceDir: options.workspaceDir,
              agentId: options.agentId,
              env: options.env,
            });
            proposalId = pendingProposal.record.id;
            expectedRevisionHash =
              readToolStringParam(params, "expected_revision_hash") ?? pendingProposal.revisionHash;
          }
          // 1119（用户拍板边界：未安装的技能不属于自进化）：进化审阅 run（历史扫描 /
          // 定向回溯，proposalOnly=true）里的 revise 只作用于「目标已安装」的提案。
          // create 型提案的目标技能从未落盘——它不是进化对象（1119 现场：product-research
          // 被创建会话的转录当使用证据、落了 revise 反馈）。这里按 kind 拒绝；
          // 提案保留 pending 等用户在工坊自己处理。手动 revise（用户改自己的
          // create 提案）不走 review run，不受影响。
          if (options.proposalOnly === true) {
            // inspect 是纯读（不 reconcile、不改状态），这里只取 kind。
            const resolved = await inspectSkillProposal(proposalId, {
              workspaceDir: options.workspaceDir,
              agentId: options.agentId,
              env: options.env,
            });
            if (!resolved) {
              throw new ToolInputError(
                `skill proposal not found: ${proposalId}`,
              );
            }
            if (resolved.record.kind === "create") {
              throw new ToolInputError(
                `this Skill Workshop review cannot revise proposal for "${resolved.record.target.skillKey}": ` +
                  "that skill is not installed yet (create proposal). Self-evolution only mutates " +
                  "proposals for installed skills; leave uninstalled proposals to the user's review.",
              );
            }
            // 同上的「自进化提案必须带 goal」：revise 省略 goal = 沿用原值，
            // 所以这里要等读到原提案之后再判 —— 入参没带、原值也为空才拒绝。
            if (options.updateProposals === true && !goal && !resolved.record.goal?.trim()) {
              throw new ToolInputError(SKILL_PROPOSAL_GOAL_REQUIRED_MESSAGE);
            }
            // 语言同理：入参带了就按入参判；没带则沿用原值，原值是英文（存量提案）时
            // 要求模型这次顺手改成中文 —— 否则修订出的新版仍是英文卡片。
            const effectiveGoal = goal || resolved.record.goal || "";
            if (options.updateProposals === true && containsHan(effectiveGoal) === false) {
              throw new ToolInputError(SKILL_PROPOSAL_GOAL_LANGUAGE_MESSAGE);
            }
          }
          proposal = await reviseSkillProposal({
            workspaceDir: options.workspaceDir,
            agentId: options.agentId,
            eventActor: skillWorkshopAgentEventActor(options.agentId),
            config: options.config,
            env: options.env,
            proposalId,
            expectedRevisionHash,
            correlationId: readToolStringParam(params, "correlation_id"),
            content: proposalContent,
            supportFiles,
            description: readToolStringParam(params, "description"),
            ...(options.origin ? { origin: options.origin } : {}),
            goal,
            evidence,
          });
          contentText = proposalMutationText("Revised skill proposal", proposal.record);
        } else {
          throw new ToolInputError(`action must be one of ${SKILL_WORKSHOP_ACTIONS.join(", ")}`);
        }

        if (reservesMutation && options.proposalMutationBudget) {
          const mutatedProposalIds =
            options.proposalMutationBudget.mutatedProposalIds ?? new Set<string>();
          mutatedProposalIds.add(proposal.record.id);
          options.proposalMutationBudget.mutatedProposalIds = mutatedProposalIds;
          options.proposalMutationBudget.completed = mutatedProposalIds.size;
          options.proposalMutationBudget.successfulMutations =
            (options.proposalMutationBudget.successfulMutations ?? 0) + 1;
          await options.proposalReviewCompletion?.recordProgress?.({
            proposalIds: [...mutatedProposalIds],
            remaining: options.proposalMutationBudget.remaining,
            successfulMutations: options.proposalMutationBudget.successfulMutations,
          });
        }

        if (foregroundRepair && workshopConfig.autonomous.mode === "auto") {
          const autonomous = await applyAutonomousSkillProposal({
            workspaceDir: options.workspaceDir,
            agentId: options.agentId,
            config: options.config,
            env: options.env,
            eventActor: skillWorkshopAgentEventActor(options.agentId),
            proposal,
            reason: "Foreground repair of a used skill",
          });
          if (autonomous.status === "pending") {
            return proposalResult(
              { ...proposal, record: autonomous.record },
              {
                contentText: `Skill ${autonomous.record.target.skillKey} is user-authored; proposal ${autonomous.record.id} awaits operator review.`,
              },
            );
          }
          return actionResult(autonomous.record, {
            contentText: `Repaired used skill ${autonomous.record.target.skillKey} through proposal ${autonomous.record.id}.`,
            targetSkillFile: autonomous.targetSkillFile,
          });
        }
        return proposalResult(proposal, { contentText });
      } catch (error) {
        if (reservesMutation && options.proposalMutationBudget) {
          // A concurrent live edit is not a reviewer mutation. Preserve the budget
          // so the reviewer can re-read the new body and redraft either update form.
          if (error instanceof SkillProposalStaleTargetError) {
            options.proposalMutationBudget.remaining += 1;
          }
          // 2026-11-07：把「模型自己改一改就能过」的校验拒绝单独计数，不参与判死。
          // 历史扫描只做 update/revise 之后，这两条路都带硬门槛（先 read / 不撞已有
          // pending / 有同名待修订提案），模型试错是常态而非故障；混进 failedMutations
          // 就会让收尾的 complete 被判死，界面弹「有提案没能保存」而磁盘上什么都没坏。
          // 仍然扣一次 mutation 预算（remaining 不退，模型自愈预算有限），只是不判死整批。
          if (isRecoverableReviewRejection(error) || error instanceof SkillProposalStaleTargetError) {
            options.proposalMutationBudget.rejectedMutations =
              (options.proposalMutationBudget.rejectedMutations ?? 0) + 1;
          } else {
            options.proposalMutationBudget.failedMutations =
              (options.proposalMutationBudget.failedMutations ?? 0) + 1;
          }
        }
        throw error;
      } finally {
        releaseMutation?.();
      }
    },
  };
}
