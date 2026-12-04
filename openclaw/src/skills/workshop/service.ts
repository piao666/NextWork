import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import {
  assertInsideWorkspace,
  readWorkspaceSkillFile,
  readWorkspaceSupportFile,
} from "../lifecycle/workspace-skill-write.js";
import {
  applySkillProposalTransition,
  assertSkillProposalSupportTargetUnchanged,
  markSkillProposalStale,
  withSkillProposalLifecycleDispatch,
  type SkillProposalApplyTransitionDependencies,
  type SkillProposalTransitionInput,
} from "./apply-transition.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import { createSkillProposalEvent, dispatchSkillProposalChanged } from "./plugin-hooks.js";
import { nextProposalVersion, prepareSkillProposalDraft } from "./proposal-draft.js";
import { createSkillProposalGenerationDraftFile } from "./proposal-generation.js";
import { hashSkillProposalRevision } from "./revision-hash.js";
import { computeOptimizedDimensionsForProposal } from "./rubric-compare-evaluator.js";
import {
  assertExpectedRevisionHash,
  evaluateSkillProposal,
  SkillProposalCreateTargetConflictError,
} from "./service-evaluation.js";
import {
  buildSupportFileMetadata,
  mergeProposalOriginRunProvenance,
  normalizeProposalOrigin,
} from "./service-propose.js";
import { readRequiredProposal } from "./service-query.js";
import {
  hashSkillProposalContent,
  readSkillProposalRecord,
  replaceSkillProposalDraft,
  updateSkillProposalRecord,
  withSkillProposalTargetLock,
} from "./store.js";
import type {
  SkillProposalActionInput,
  SkillProposalApplyResult,
  SkillProposalReadResult,
  SkillProposalRecord,
  SkillProposalReviseInput,
} from "./types.js";
export { readSkillProposalDraftDirectory, readSkillProposalDraftFile } from "./proposal-draft.js";
export {
  composeSkillBodyPatch,
  findUniqueSkillPatchSpan,
  proposeCreateSkill,
  proposeUpdateSkill,
  SkillProposalStaleTargetError,
} from "./service-propose.js";
export {
  getSkillProposalRunProgress,
  inspectSkillProposal,
  listSkillProposals,
  resolvePendingSkillProposal,
} from "./service-query.js";
export { evaluateSkillProposal, listSkillProposalEvents } from "./service-evaluation.js";

function proposalStoreOptions(env?: NodeJS.ProcessEnv) {
  return env ? { env } : {};
}

const APPLY_TRANSITION_DEPENDENCIES = {
  assertExpectedRevisionHash,
  evaluateSkillProposal,
  isCreateTargetConflict: (error: unknown) =>
    error instanceof SkillProposalCreateTargetConflictError,
  readRequiredProposal,
} satisfies SkillProposalApplyTransitionDependencies;

export async function reviseSkillProposal(
  input: SkillProposalReviseInput,
): Promise<SkillProposalReadResult> {
  if (
    input.content === undefined &&
    input.supportFiles === undefined &&
    input.description === undefined &&
    input.goal === undefined &&
    input.evidence === undefined
  ) {
    // 2026-10-28：文案带上「该用哪个字段」。原来只有一句干巴巴的
    // "requires at least one changed field."，模型拿到这个才去猜字段名，
    // 猜到了 `collection`（inventory 专用、revise 根本不读），于是同一个错误连撞 12 次
    // 被 runaway 保护掐掉整轮。工具结果里点名可用字段，模型一次就能改对。
    // ⚠️ 前半句 "Skill proposal revision requires at least one changed field." 是既有接口文案，
    //    `service-evaluation.test.ts` 用子串断言它，**别改动这半句的措辞**，指导写在后面。
    throw new Error(
      "Skill proposal revision requires at least one changed field. " +
        "Pass the complete new skill body in `proposal_content`, or set one of `description` / `goal` / `evidence`. " +
        "`collection` is not read by action=revise — do not use it here.",
    );
  }
  const config = resolveSkillWorkshopConfig(input.config);
  const revision = withPendingSkillProposalMutation(input, "revised", async (read) => {
    const { record } = read;
    assertInsideWorkspace(input.workspaceDir, record.target.skillFile, "skill file");
    assertInsideWorkspace(input.workspaceDir, record.target.skillDir, "skill directory");

    // 【2026-12-04】磁盘上当前的 SKILL.md。更新类提案后面算「本次已优化 N 个维度」时要拿它
    // 当进化前的那一侧（见下方 optimizedDimensions）。create 型没有 baseline，保持 null。
    let liveSkillContent: string | null = null;
    if (record.kind === "create") {
      const currentContent = await readWorkspaceSkillFile(record.target.skillFile);
      if (currentContent !== null) {
        await markSkillProposalStale({
          record,
          reason: "Target skill was created after proposal creation.",
          message: "Target skill was created after proposal creation; proposal marked stale.",
          input,
        });
      }
    } else {
      const currentContent = await readWorkspaceSkillFile(record.target.skillFile);
      if (currentContent === null) {
        throw new Error(`Target skill is missing: ${record.target.skillFile}`);
      }
      liveSkillContent = currentContent;
      if (
        record.target.currentContentHash &&
        hashSkillProposalContent(currentContent) !== record.target.currentContentHash
      ) {
        await markSkillProposalStale({
          record,
          reason: "Target skill changed after proposal creation.",
          message: "Target skill changed after proposal creation; proposal marked stale.",
          input,
        });
      }
      await assertSupportTargetsUnchanged(record, input);
    }

    const supportFiles =
      input.supportFiles === undefined ? (read.supportFiles ?? []) : input.supportFiles;
    const requestedContent = input.content ?? read.content;
    const nextVersion = nextProposalVersion(record.proposedVersion);
    const description = normalizeOptionalString(input.description) ?? record.description;
    const now = new Date().toISOString();
    const prepared = prepareSkillProposalDraft({
      name: record.target.skillKey,
      description,
      content: requestedContent,
      fallbackFrontmatterContent: read.content,
      version: nextVersion,
      date: now,
      maxSkillBytes: config.maxSkillBytes,
      supportFiles,
      goal: input.goal === undefined ? record.goal : input.goal,
      evidence: input.evidence === undefined ? record.evidence : input.evidence,
    });
    if (!prepared.ok) {
      throw prepared.error.cause;
    }
    const {
      content: proposalContent,
      draftHash,
      evidence,
      goal,
      scan,
      supportFiles: preparedSupportFiles,
    } = prepared.value;
    const supportFileMetadata =
      preparedSupportFiles.length > 0
        ? await buildSupportFileMetadata(
            preparedSupportFiles,
            record.kind === "update" ? record.target.skillDir : undefined,
          )
        : [];
    const origin = normalizeProposalOrigin(input.origin);
    const originRunProvenance = mergeProposalOriginRunProvenance(record, origin);
    const revised: SkillProposalRecord = {
      ...record,
      description,
      updatedAt: now,
      proposedVersion: nextVersion,
      draftFile: createSkillProposalGenerationDraftFile(),
      draftHash,
      scan,
      ...(origin ? { origin } : {}),
      ...originRunProvenance,
    };
    delete revised.evaluation;
    if (preparedSupportFiles.length > 0) {
      revised.supportFiles = supportFileMetadata;
    } else {
      delete revised.supportFiles;
    }
    if (goal) {
      revised.goal = goal;
    } else {
      delete revised.goal;
    }
    if (evidence) {
      revised.evidence = evidence;
    } else {
      delete revised.evidence;
    }
    // 【2026-12-04 算法定案】「本次已优化 N 个维度」按**修订后的版本**重新计算（用户拍板：
    // 和磁盘上的技能比）。`revised` 是从旧记录展开来的，上面可能带着上一版的
    // optimizedDimensions ⇒ 这里必须明确覆盖或删除，否则新版算不出来时记录上会留着
    // 上一版的数字，界面显示的就是错的。
    const optimizedDimensions = computeOptimizedDimensionsForProposal({
      candidateText: proposalContent,
      baselineText: liveSkillContent,
    });
    if (optimizedDimensions) {
      revised.optimizedDimensions = optimizedDimensions;
    } else {
      delete revised.optimizedDimensions;
    }
    const event = await replaceSkillProposalDraft({
      expected: record,
      record: revised,
      content: proposalContent,
      supportFiles: preparedSupportFiles,
      event: createSkillProposalEvent({
        record: revised,
        type: "revised",
        actor: input.eventActor,
        ...(input.correlationId ? { correlationId: input.correlationId } : {}),
        occurredAt: now,
      }),
      store: proposalStoreOptions(input.env),
    });
    return {
      read: {
        record: revised,
        revisionHash: hashSkillProposalRevision(revised),
        content: proposalContent,
      },
      event,
    };
  });
  const revisedResult = await withSkillProposalLifecycleDispatch(input, revision);
  await dispatchSkillProposalChanged({
    event: revisedResult.event,
    record: revisedResult.read.record,
    workspaceDir: input.workspaceDir,
    ...(input.agentId ? { agentId: input.agentId } : {}),
  });
  return revisedResult.read;
}

export async function rejectSkillProposal(
  input: SkillProposalActionInput,
): Promise<SkillProposalRecord> {
  return await markProposal(input, "rejected");
}

export async function quarantineSkillProposal(
  input: SkillProposalActionInput,
): Promise<SkillProposalRecord> {
  const result = await withPendingSkillProposalMutation(input, "quarantined", async (read) => {
    const now = new Date().toISOString();
    const record: SkillProposalRecord = {
      ...read.record,
      status: "quarantined",
      updatedAt: now,
      quarantinedAt: now,
      statusReason: normalizeOptionalString(input.reason),
      scan: {
        ...read.record.scan,
        state: "quarantined",
      },
    };
    const event = await updateSkillProposalRecord({
      record,
      event: createSkillProposalEvent({
        record,
        type: "quarantined",
        actor: input.eventActor,
        ...(input.correlationId ? { correlationId: input.correlationId } : {}),
        occurredAt: now,
      }),
      store: proposalStoreOptions(input.env),
    });
    return { record, event };
  });
  if (result.event) {
    await dispatchSkillProposalChanged({
      event: result.event,
      record: result.record,
      workspaceDir: input.workspaceDir,
      ...(input.agentId ? { agentId: input.agentId } : {}),
    });
  }
  return result.record;
}

export async function applySkillProposal(
  input: SkillProposalActionInput,
): Promise<SkillProposalApplyResult> {
  return await applySkillProposalTransition(input, APPLY_TRANSITION_DEPENDENCIES);
}

async function markProposal(
  input: SkillProposalActionInput,
  status: "rejected",
): Promise<SkillProposalRecord> {
  const scope = {
    ...(input.agentId ? { agentId: input.agentId } : {}),
    workspaceDir: input.workspaceDir,
  };
  const initial = await readSkillProposalRecord(
    input.proposalId,
    proposalStoreOptions(input.env),
    scope,
  );
  if (!initial) {
    throw new Error(`Skill proposal not found: ${input.proposalId}`);
  }
  const result = await withSkillProposalTargetLock(
    initial,
    async () => {
      const current = await readSkillProposalRecord(
        input.proposalId,
        proposalStoreOptions(input.env),
        scope,
        { reconcile: false },
      );
      if (!current) {
        throw new Error(`Skill proposal not found: ${input.proposalId}`);
      }
      if (current.status !== "pending") {
        throw new Error(
          `Only pending proposals can be rejected. Current status: ${current.status}.`,
        );
      }
      assertExpectedRevisionHash(hashSkillProposalRevision(current), input.expectedRevisionHash);
      const now = new Date().toISOString();
      const record: SkillProposalRecord = {
        ...current,
        status,
        updatedAt: now,
        rejectedAt: now,
        statusReason: normalizeOptionalString(input.reason),
      };
      const event = await updateSkillProposalRecord({
        record,
        event: createSkillProposalEvent({
          record,
          type: status,
          actor: input.eventActor,
          ...(input.correlationId ? { correlationId: input.correlationId } : {}),
          occurredAt: now,
        }),
        store: proposalStoreOptions(input.env),
      });
      return { record, event };
    },
    proposalStoreOptions(input.env),
  );
  if (result.event) {
    await dispatchSkillProposalChanged({
      event: result.event,
      record: result.record,
      workspaceDir: input.workspaceDir,
      ...(input.agentId ? { agentId: input.agentId } : {}),
    });
  }
  return result.record;
}

async function withPendingSkillProposalMutation<T>(
  input: Pick<
    SkillProposalActionInput,
    | "agentId"
    | "config"
    | "env"
    | "eventActor"
    | "expectedRevisionHash"
    | "proposalId"
    | "workspaceDir"
  >,
  action: "applied" | "quarantined" | "rejected" | "revised",
  fn: (read: SkillProposalReadResult) => Promise<T>,
): Promise<T> {
  const recoveryReadOptions = input.config ? { config: input.config } : undefined;
  const lockedReadOptions = {
    ...(input.config ? { config: input.config } : {}),
    reconcile: false,
  };
  const initial = await readRequiredProposal(
    input.proposalId,
    input.workspaceDir,
    input.env,
    input.agentId,
    recoveryReadOptions,
  );
  return await withSkillProposalTargetLock(
    initial.record,
    async () => {
      const read = await readRequiredProposal(
        input.proposalId,
        input.workspaceDir,
        input.env,
        input.agentId,
        lockedReadOptions,
      );
      if (read.record.status !== "pending") {
        throw new Error(
          `Only pending proposals can be ${action}. Current status: ${read.record.status}.`,
        );
      }
      assertExpectedRevisionHash(read.revisionHash, input.expectedRevisionHash);
      if (hashSkillProposalContent(read.content) !== read.record.draftHash) {
        throw new Error("Proposal draft changed without updating proposal metadata.");
      }
      return await fn(read);
    },
    proposalStoreOptions(input.env),
  );
}

async function assertSupportTargetsUnchanged(
  record: SkillProposalRecord,
  input: SkillProposalTransitionInput,
): Promise<void> {
  if (record.kind !== "update" || !record.supportFiles) {
    return;
  }
  for (const file of record.supportFiles) {
    if (file.targetExisted === undefined) {
      continue;
    }
    const currentContent = await readWorkspaceSupportFile({
      skillDir: record.target.skillDir,
      relativePath: file.path,
    });
    await assertSkillProposalSupportTargetUnchanged({ record, file, currentContent, input });
  }
}
