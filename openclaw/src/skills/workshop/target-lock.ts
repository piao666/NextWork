import { withOpenClawStateLease } from "../../state/openclaw-state-lease.js";
import { canonicalSkillCollectionWorkspace } from "./collection-paths.js";
import { hashSkillProposalContent } from "./proposal-hash.js";
import {
  databaseOptions,
  ensureSkillWorkshopSchema,
  type SkillWorkshopStoreOptions,
} from "./store-sqlite-schema.js";
import type { SkillProposalRecord } from "./types.js";

const TARGET_LEASE_MS = 60_000;
export const TARGET_LEASE_WAIT_MS = 5_000;
const COLLECTION_LEASE_MS = 10 * 60_000;

export async function withSkillCollectionLock<T>(
  workspaceDir: string,
  fn: () => Promise<T>,
  options: SkillWorkshopStoreOptions = {},
): Promise<T> {
  ensureSkillWorkshopSchema(options);
  return await withOpenClawStateLease(
    {
      scope: "skill-collection",
      key: hashSkillProposalContent(canonicalSkillCollectionWorkspace(workspaceDir)),
      database: { scope: "shared", options: databaseOptions(options) },
      leaseMs: COLLECTION_LEASE_MS,
      waitMs: TARGET_LEASE_WAIT_MS,
      leaseLabel: "skill collection lease",
      operationLabel: "skill-collection.commit",
    },
    async () => await fn(),
  );
}

/**
 * 页面读取时等锁的上限（2026-12-01）。
 *
 * 写操作沿用 `TARGET_LEASE_WAIT_MS`（5 秒）。页面读取（列表 / 详情）只等这么一点：
 * 读列表会对每条待处理提案各拿一次锁，若有人正在对话里建 / 改提案，其中几条会被
 * 长时间占着 —— 每条都等满 5 秒，三条就是 15 秒，客户端 20 秒就超时了。
 * 读取在拿不到锁时有降级（见 `readSkillProposal` 的 `tolerateLockTimeout`），
 * 所以这里只需要「试一下」：锁空闲时立即拿到、照常在锁内读；被占就马上降级。
 * 取 150ms：锁空闲时获取本身只要几毫秒，这个值足够区分「空闲」和「被占」。
 */
export const TARGET_LEASE_READ_WAIT_MS = 150;

export async function withSkillProposalTargetLock<T>(
  record: SkillProposalRecord,
  fn: () => Promise<T>,
  options: SkillWorkshopStoreOptions = {},
  /** 等锁上限；省略 = 写操作的 5 秒。 */
  waitMs: number = TARGET_LEASE_WAIT_MS,
): Promise<T> {
  ensureSkillWorkshopSchema(options);
  return await withOpenClawStateLease(
    {
      scope: "skill-workshop-target",
      key: hashSkillProposalContent(record.target.skillFile),
      database: { scope: "shared", options: databaseOptions(options) },
      leaseMs: TARGET_LEASE_MS,
      waitMs,
      leaseLabel: "Skill Workshop target lease",
      operationLabel: "skill-workshop.target-lease",
    },
    async () => await fn(),
  );
}

export async function withSkillProposalCommitLock<T>(
  workspaceDir: string,
  record: SkillProposalRecord,
  fn: () => Promise<T>,
  options: SkillWorkshopStoreOptions = {},
): Promise<T> {
  return await withSkillCollectionLock(
    workspaceDir,
    async () => await withSkillProposalTargetLock(record, fn, options),
    options,
  );
}
