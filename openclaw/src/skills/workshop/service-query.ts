import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { isPathInside } from "../../infra/path-safety.js";
import { OpenClawStateLeaseError } from "../../state/openclaw-state-lease.js";
import { normalizeSkillIndexName } from "../discovery/skill-index.js";
import { isEncryptedSkillFileSync } from "../loading/skill-crypto.js";
import {
  assertInsideWorkspace,
  isSkillEncryptedNotEditableError,
  readWorkspaceSkillFile,
} from "../lifecycle/workspace-skill-write.js";
import { transitionPendingSkillProposalToStale } from "./apply-transition.js";
import { dispatchSkillProposalChanged } from "./plugin-hooks.js";
import { hashSkillProposalRevision } from "./revision-hash.js";
import {
  SkillProposalDraftMissingError,
  readSkillProposal,
  readSkillProposalManifest,
  readSkillProposalRecord,
  readSkillProposalRollback,
} from "./store.js";
import { withSkillProposalCommitLock } from "./target-lock.js";
import type { SkillProposalManifest, SkillProposalReadResult } from "./types.js";

type SkillProposalScopeOptions = {
  agentId?: string;
  env?: NodeJS.ProcessEnv;
  workspaceDir?: string;
};

type RequiredProposalReadOptions = {
  config?: OpenClawConfig;
  reconcile?: boolean;
};

function storeOptions(env?: NodeJS.ProcessEnv) {
  return env ? { env } : {};
}

function proposalScope(options: SkillProposalScopeOptions) {
  return {
    ...(options.agentId ? { agentId: options.agentId } : {}),
    ...(options.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
  };
}

export async function listSkillProposals(
  options: SkillProposalScopeOptions = {},
  /**
   * `page` = 工坊页面的列表读取：循环里的读取与对账拿不到锁时「跳过这一条」，
   * 不报错也不长时间等。默认（不传）行为**完全不变**。
   *
   * 【2026-12-01】这个函数有 7 个调用方。market-merge / rollback-chain /
   * directed-review-run / 模型的 skill_workshop 工具 / CLI 都可能把
   * 「列表里的每条都是对账过的」当前提，不能在函数里给所有人悄悄改掉。
   * 只有页面的列表接口（skills.proposals.list）传 `page`。
   *
   * 为什么页面需要：这个循环对**每一条待处理提案**读一次、（新建类的）再对账一次。
   * 模型在对话里建 / 改提案时会长时间占着某个技能的锁，此前任何一条被占都会让
   * 整个列表卡住（引擎侧实测等了 146 秒才报错，客户端 20 秒就超时）。
   * 对账在这里只是「顺便」：跳过某条不影响显示（显示用的是库里现存的记录），
   * 也不影响正确性 —— apply / revise 自己会拿锁并对账。
   */
  mode: "default" | "page" = "default",
): Promise<SkillProposalManifest> {
  const store = storeOptions(options.env);
  const scope = proposalScope(options);
  const manifest = await readSkillProposalManifest(store, scope);
  const missingDrafts = new Set<string>();
  // Pending proposals whose target became an encrypted skill are filtered from
  // the manifest (both create and update kinds): the workshop UI never lists
  // proposals it cannot apply, and apply-time G3 refusals cannot strand a
  // "forever pending" row.
  const encryptedTargets = new Set<string>();
  // Every reconciliation takes the same collection lease. Serialize them so a
  // large manifest cannot make its own waiters exhaust the bounded lease wait.
  const page = mode === "page";
  for (const proposal of manifest.proposals) {
    if (proposal.status !== "pending") {
      continue;
    }
    let read: SkillProposalReadResult | null;
    try {
      read = await readSkillProposal(
        proposal.id,
        store,
        scope,
        page ? PAGE_READ_OPTIONS : {},
      );
    } catch (error) {
      if (!(error instanceof SkillProposalDraftMissingError)) {
        throw error;
      }
      missingDrafts.add(error.proposalId);
      continue;
    }
    if (!read) {
      continue;
    }
    const targetSkillFile = (read.record as { target?: { skillFile?: string } }).target
      ?.skillFile;
    if (targetSkillFile && isEncryptedSkillFileSync(targetSkillFile)) {
      encryptedTargets.add(proposal.id);
      continue;
    }
    if (proposal.kind === "create") {
      try {
        await reconcilePendingCreateProposal(read, options);
      } catch (error) {
        // 仅 page：目标锁 / 集合锁被占 ⇒ 这条这轮不对账，照常显示，下一次读取再试。
        if (page && isSkillWorkshopLeaseBusyError(error)) {
          continue;
        }
        if (isSkillEncryptedNotEditableError(error)) {
          encryptedTargets.add(proposal.id);
          continue;
        }
        throw error;
      }
    }
  }
  const reconciled = await readSkillProposalManifest(store, scope);
  // Freshly read manifest rows are locally owned; mark degraded entries in place.
  for (const proposal of reconciled.proposals) {
    if (missingDrafts.has(proposal.id)) {
      proposal.degradedState = "draft-missing";
    }
  }
  if (encryptedTargets.size === 0) {
    return reconciled;
  }
  return {
    ...reconciled,
    proposals: reconciled.proposals.filter((proposal) => !encryptedTargets.has(proposal.id)),
  };
}

export async function getSkillProposalRunProgress(
  options: SkillProposalScopeOptions & { runId: string },
): Promise<{ mutationCount: number; proposalIds: string[] }> {
  const store = storeOptions(options.env);
  const manifest = await readSkillProposalManifest(store, options);
  const ids: string[] = [];
  let mutationCount = 0;
  for (const proposal of manifest.proposals) {
    const record = await readSkillProposalRecord(proposal.id, store, options);
    if (!record) {
      continue;
    }
    if (record.origin?.runId === options.runId || record.originRunIds?.includes(options.runId)) {
      ids.push(record.id);
      mutationCount += record.originRunMutationCounts?.[options.runId] ?? 1;
    }
  }
  return { mutationCount, proposalIds: ids };
}

/**
 * 「只是因为锁被占而失败」（2026-12-01）。
 *
 * 只认「等锁超时」这一种：锁存储本身坏了、被中止，都是真的读不了，不能当成「忙」。
 * 与 `readSkillProposal` 的 `tolerateLockTimeout` 同一判据。
 */
function isSkillWorkshopLeaseBusyError(error: unknown): boolean {
  return (
    error instanceof OpenClawStateLeaseError && error.code === "OPENCLAW_STATE_LEASE_TIMEOUT"
  );
}

/** 页面读取用的读选项：拿不到目标锁时降级为读库里现存的内容（见 SkillProposalReadOptions）。 */
const PAGE_READ_OPTIONS = { tolerateLockTimeout: true } as const;

export async function inspectSkillProposal(
  proposalId: string,
  options: SkillProposalScopeOptions = {},
  /**
   * `page` = 页面显示用的读取：拿不到锁时降级为「返回库里现存的内容」，不报错也不长时间等。
   *
   * 【2026-12-01】⚠️ 默认（不传）行为**完全不变** —— 拿不到锁照旧等满 5 秒后报错。
   * 这个函数有 11 个调用方，其中好几个把「读到的一定是对账过的」当前提
   * （模型在对话里用 skill_workshop 工具读提案、CLI、经验沉淀、回退链），
   * 不能在函数里悄悄给所有人降级。只有**纯显示**的页面接口才传 `page`：
   * 页面只需要标题 / 描述 / 版本号（都在库里），而模型在对话里建 / 改同一个技能时
   * 会长时间占着锁，此前页面一读就卡十几秒到两分钟 ⇒ 客户端超时 ⇒
   * 「采纳一直灰、提示数据没读取到」。
   *
   * 降级安全性：对账在这里只是「顺便」（新建类提案是否已被别人建出来、该标 stale）。
   * 真正改技能文件的操作（apply / revise / rollback）自己会拿锁并对账，不依赖这里。
   */
  mode: "default" | "page" = "default",
): Promise<SkillProposalReadResult | null> {
  const read = await readSkillProposal(
    proposalId,
    storeOptions(options.env),
    proposalScope(options),
    mode === "page" ? PAGE_READ_OPTIONS : {},
  );
  if (!read) {
    return null;
  }
  if (mode !== "page") {
    return await reconcilePendingCreateProposal(read, options);
  }
  try {
    return await reconcilePendingCreateProposal(read, options);
  } catch (error) {
    // 只吞「等锁超时」；锁存储坏了 / 被中止 / 其它读取失败照旧抛。
    if (isSkillWorkshopLeaseBusyError(error)) {
      return read;
    }
    throw error;
  }
}

export async function resolvePendingSkillProposal(input: {
  agentId?: string;
  env?: NodeJS.ProcessEnv;
  proposalId?: string;
  name?: string;
  workspaceDir?: string;
}): Promise<SkillProposalReadResult> {
  const proposalId = normalizeOptionalString(input.proposalId);
  if (proposalId) {
    const direct = await reconcilePendingCreateProposal(
      await readRequiredProposal(proposalId, input.workspaceDir, input.env, input.agentId),
      input,
    );
    if (direct.record.status !== "pending") {
      throw new Error(
        `Only pending proposals can be revised. Current status: ${direct.record.status}.`,
      );
    }
    return direct;
  }
  const name = normalizeOptionalString(input.name);
  if (!name) {
    throw new Error("proposal_id or name required.");
  }
  const manifest = await listSkillProposals({
    agentId: input.agentId,
    workspaceDir: input.workspaceDir,
    env: input.env,
  });
  const matches = manifest.proposals.filter(
    (proposal) => proposal.status === "pending" && proposalMatchesName(proposal, name),
  );
  if (matches.length === 0) {
    throw new Error(`No pending skill proposal matched: ${name}`);
  }
  if (matches.length > 1) {
    const candidates = matches
      .slice(0, 8)
      .map((proposal) => `${proposal.id} (${proposal.skillKey})`)
      .join(", ");
    throw new Error(`Multiple pending skill proposals matched ${name}: ${candidates}`);
  }
  const matched = await reconcilePendingCreateProposal(
    await readRequiredProposal(
      expectDefined(matches[0], "matches capture group 0").id,
      input.workspaceDir,
      input.env,
      input.agentId,
    ),
    input,
  );
  if (matched.record.status !== "pending") {
    throw new Error(
      `Only pending proposals can be revised. Current status: ${matched.record.status}.`,
    );
  }
  return matched;
}

export async function readRequiredProposal(
  proposalId: string,
  workspaceDir?: string,
  env?: NodeJS.ProcessEnv,
  agentId?: string,
  readOptions: RequiredProposalReadOptions = {},
): Promise<SkillProposalReadResult> {
  const read = await readSkillProposal(
    proposalId,
    storeOptions(env),
    {
      ...(agentId ? { agentId } : {}),
      ...(workspaceDir ? { workspaceDir } : {}),
    },
    readOptions,
  );
  if (!read) {
    throw new Error(`Skill proposal not found: ${proposalId}`);
  }
  return read;
}

async function reconcilePendingCreateProposal(
  read: SkillProposalReadResult,
  options: SkillProposalScopeOptions,
): Promise<SkillProposalReadResult> {
  const workspaceDir = options.workspaceDir;
  if (!workspaceDir || read.record.kind !== "create" || read.record.status !== "pending") {
    return read;
  }
  const resolvedWorkspaceDir = path.resolve(workspaceDir);
  const resolvedTarget = path.resolve(read.record.target.skillFile);
  // Agent-scoped reads intentionally include proposals bound to earlier workspaces.
  // Only reconcile a target against the workspace that owns it.
  if (
    options.agentId &&
    resolvedTarget !== resolvedWorkspaceDir &&
    !isPathInside(resolvedWorkspaceDir, resolvedTarget)
  ) {
    return read;
  }
  const store = storeOptions(options.env);
  const scope = proposalScope(options);
  const reconciled = await withSkillProposalCommitLock(
    workspaceDir,
    read.record,
    async () => {
      const current = await readSkillProposal(read.record.id, store, scope, { reconcile: false });
      if (!current || current.record.kind !== "create" || current.record.status !== "pending") {
        return { read: current ?? read };
      }
      assertInsideWorkspace(workspaceDir, current.record.target.skillFile, "skill file");
      if (await readSkillProposalRollback(current.record.id, store)) {
        return { read: current };
      }
      let targetEncrypted = false;
      let targetContent: string | null;
      try {
        targetContent = await readWorkspaceSkillFile(current.record.target.skillFile);
      } catch (error) {
        if (!isSkillEncryptedNotEditableError(error)) {
          throw error;
        }
        // The target turned into an encrypted skill after the proposal was
        // created: reconcile it to stale instead of failing the whole call.
        targetEncrypted = true;
        targetContent = null;
      }
      if (targetContent === null && !targetEncrypted) {
        return { read: current };
      }
      const transition = transitionPendingSkillProposalToStale({
        record: current.record,
        reason: targetEncrypted
          ? "Target skill is encrypted and not workshop-editable."
          : "Target skill was created after proposal creation.",
        input: {
          workspaceDir,
          ...(options.agentId ? { agentId: options.agentId } : {}),
          eventActor: { type: "system" },
          ...(options.env ? { env: options.env } : {}),
        },
      });
      return {
        read: {
          ...current,
          record: transition.record,
          revisionHash: hashSkillProposalRevision(transition.record),
        },
        transition,
      };
    },
    store,
  );
  if (reconciled.transition) {
    await dispatchSkillProposalChanged({
      event: reconciled.transition.event,
      record: reconciled.transition.record,
      workspaceDir,
      ...(options.agentId ? { agentId: options.agentId } : {}),
    });
  }
  return reconciled.read;
}

function proposalMatchesName(
  proposal: SkillProposalManifest["proposals"][number],
  name: string,
): boolean {
  const normalizedName = normalizeSkillIndexName(name);
  const candidates = [
    proposal.id,
    proposal.skillName,
    proposal.skillKey,
    proposal.title,
    proposal.description,
  ];
  return candidates.some((candidate) => {
    if (!candidate) {
      return false;
    }
    if (candidate === name || candidate.toLowerCase() === name.toLowerCase()) {
      return true;
    }
    const normalizedCandidate = normalizeSkillIndexName(candidate);
    return Boolean(
      normalizedName &&
      normalizedCandidate &&
      (normalizedCandidate === normalizedName ||
        normalizedCandidate.includes(normalizedName) ||
        normalizedName.includes(normalizedCandidate)),
    );
  });
}
