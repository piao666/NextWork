/**
 * 2026-11-27 存量回填：把旧快照表里**已采纳**提案的快照搬进多级回退链。
 *
 * 【为什么要回填】
 * 回退链表 `skill_workshop_rollback_chain` 自 11-17 上线起就没在真实环境被建
 * 出来过（病史见 `store-sqlite-schema.ts` 的 `ensureRollbackChainSchema`），
 * 这段时间所有 apply 都没写链。但同一次 apply **旧表**
 * `skill_workshop_proposal_rollbacks` 一直是正常写的 —— 1127 测试机取证
 * （limengke Intel Mac）：28 条已应用提案里 19 条的快照内容（SKILL.md 全文）
 * 原封不动躺在旧表里。只补建表不回填，这些内容永远用不上。
 *
 * 【语义等价，原样搬运】
 * 两张表的 `previous_content` 取自同一个 `mutation.skillFile.previousContent`
 * （apply 那一刻磁盘上的旧内容），见 apply-transition.ts 的
 * `createSkillProposalRollbackFromMutation` 与 appendRollbackChainEntry 调用处。
 *
 * 【规则】
 * - 只搬 `status='applied'` 的提案：rejected / stale / pending 的快照不是
 *   「被应用过的版本」，进链会让活跃版本判断错位；
 * - `target_skill_file` 走 `canonicalizePath`，与读写链同一口径（否则回填了
 *   也查不到 —— 大小写不敏感文件系统上 realpath 会改大小写）；
 * - `create` 型提案的快照是 null（采纳前磁盘上没这个文件），照搬 null —— 与
 *   正常 apply 写链的值一致，回退时按「无快照」跳过。
 *
 * 【序号怎么定 —— 这里的坑】
 * 回填的行在时间上**必然早于**链上已有的任何行（它们是「表建出来之前」的
 * 历史）。如果只是接着 MAX(sequence)+1 往后追加，老提案会排到新提案**后面**；
 * 而「活跃版本 = 序号最大的未回退行」，回退时就会把老提案当成最新版，恢复
 * 出错误的内容。所以对每个技能：把「已有链行 + 回填行」合并、按时间重排、
 * **整体重编号**。
 *
 * 链上已有被回退过的行（rolled_back_at 非空）时不回填该技能 —— 那条链已经
 * 被人动过、顺序是有状态的，宁可不回填也不能打乱。
 *
 * 【失败不抛】回填是尽力而为的补救设施，不该让 ensure 失败进而拖垮工坊。
 *
 * 本文件是**叶子模块**（只依赖 state-db / kysely / paths），不 import
 * store-sqlite-schema 或 rollback-chain —— 那两个模块都 import 本文件，
 * 反过来引用会成环。
 */
import type { DatabaseSync } from "node:sqlite";
import { canonicalizePath } from "../../agents/utils/paths.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { tableExists } from "../../state/openclaw-state-db-schema-helpers.js";
import type { DB as OpenClawStateDatabase } from "../../state/openclaw-state-db.generated.js";

const log = createSubsystemLogger("skills/workshop");

type BackfillDatabase = Pick<
  OpenClawStateDatabase,
  "skill_workshop_rollback_chain" | "skill_workshop_proposal_rollbacks" | "skill_workshop_proposals"
>;

/** backfilled = 新插入的行数；skipped = 链里已有、无需再插的行数。 */
export type RollbackChainBackfillResult = {
  backfilled: number;
  skipped: number;
};

type ChainRow = {
  sequence: number;
  proposal_id: string;
  written_at: string;
  rolled_back_at: string | null;
};

type LegacyRow = {
  proposal_id: string;
  written_at: string;
  target_skill_file: string;
  previous_content: string | null;
  applied_at: string | null;
};

/** 时间序：written_at 优先（快照落库 ≈ 采纳时刻），相同再比 proposal_id 保证稳定。 */
function byWrittenAt(
  a: { written_at: string; proposal_id: string },
  b: { written_at: string; proposal_id: string },
): number {
  return a.written_at < b.written_at ? -1 : a.written_at > b.written_at ? 1 : a.proposal_id < b.proposal_id ? -1 : 1;
}

/**
 * 在**调用方的事务内**执行回填。调用方（ensureSkillWorkshopSchema）已经建好
 * 两张表并开了写事务，这里不再自己开事务，保证「建表 + 回填」原子成立 ——
 * 不存在「表建好了但数据没搬」的中间态，也就不需要任何「是否回填过」的标记位。
 *
 * 失败隔离用 SAVEPOINT：回填出错时回滚到保存点 —— 回填可能已经改了一半
 * （挪了序号还没写回），必须整段撤销，否则链会停在损坏的中间态；而保存点
 * 之前的建表 DDL 不受影响。函数自身不向外抛。
 */
export function backfillRollbackChainFromLegacy(db: DatabaseSync): RollbackChainBackfillResult {
  if (
    !tableExists(db, "skill_workshop_rollback_chain") ||
    !tableExists(db, "skill_workshop_proposal_rollbacks")
  ) {
    return { backfilled: 0, skipped: 0 };
  }
  const SAVEPOINT = "skill_workshop_rollback_chain_backfill";
  // sqlite-allow-raw -- SAVEPOINT / ROLLBACK TO 无参数占位符，纯控制语句。
  db.exec(`SAVEPOINT ${SAVEPOINT}`);
  try {
    const result = runBackfill(db);
    db.exec(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    return result;
  } catch (error) {
    db.exec(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
    db.exec(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    log.warn(`rollback chain backfill from legacy snapshots failed: ${String(error)}`);
    return { backfilled: 0, skipped: 0 };
  }
}

function runBackfill(db: DatabaseSync): RollbackChainBackfillResult {
  const tx = getNodeSqliteKysely<BackfillDatabase>(db);
  // 1) 全部已采纳提案的旧表快照，按规范路径（= 链表主键）分组。
  const legacyRows = executeSqliteQuerySync(
    db,
    tx
      .selectFrom("skill_workshop_proposal_rollbacks as r")
      .innerJoin("skill_workshop_proposals as p", "p.proposal_id", "r.proposal_id")
      .select([
        "r.proposal_id as proposal_id",
        "r.written_at as written_at",
        "r.target_skill_file as target_skill_file",
        "r.previous_content as previous_content",
        "p.applied_at as applied_at",
      ])
      .where("p.status", "=", "applied"),
  ).rows as unknown as LegacyRow[];
  const bySkill = new Map<string, LegacyRow[]>();
  for (const row of legacyRows) {
    const skillFile = canonicalizePath(row.target_skill_file);
    const list = bySkill.get(skillFile);
    if (list) {
      list.push(row);
    } else {
      bySkill.set(skillFile, [row]);
    }
  }

  let backfilled = 0;
  let skipped = 0;
  for (const [skillFile, rows] of bySkill) {
    // 2) 该技能当前链上的全部行。
    const existing = executeSqliteQuerySync(
      db,
      tx
        .selectFrom("skill_workshop_rollback_chain")
        .select(["sequence", "proposal_id", "written_at", "rolled_back_at"])
        .where("target_skill_file", "=", skillFile),
    ).rows as unknown as ChainRow[];
    // 链被人动过（有已回退的行）：顺序有状态，不动它。
    if (existing.some((row) => row.rolled_back_at !== null)) {
      skipped += rows.length;
      continue;
    }
    // 3) 需要补的行。
    const existingIds = new Set(existing.map((row) => row.proposal_id));
    const toAdd = rows.filter((row) => {
      if (existingIds.has(row.proposal_id)) {
        skipped += 1;
        return false;
      }
      return true;
    });
    if (toAdd.length === 0) {
      continue;
    }
    // 4) 合并 + 按时间重排 + 整体重编号。
    //    主键是 (target_skill_file, sequence)：已有行直接改成最终序号会撞主键，
    //    所以分两步 —— 先把已有行的序号全部加一个大偏移挪开，再逐行写最终序号。
    //    偏移区间与最终区间（1..行数）不重叠，挪动时行与行之间保持原有相对
    //    顺序，所以两步都不会撞主键。
    const ordered = [
      ...existing.map((row) => ({ written_at: row.written_at, proposal_id: row.proposal_id })),
      ...toAdd.map((row) => ({ written_at: row.written_at, proposal_id: row.proposal_id })),
    ].sort(byWrittenAt);
    const OFFSET = 1_000_000;
    // proposal_id → 挪到后的序号。已有行的原序号未必连续（可能有空洞），
    // 所以用 Map 精确记录每一行挪到了哪，不靠算术推。
    const shiftedSequence = new Map<string, number>();
    for (const row of existing) {
      const shifted = row.sequence + OFFSET;
      executeSqliteQuerySync(
        db,
        tx
          .updateTable("skill_workshop_rollback_chain")
          .set({ sequence: shifted })
          .where("target_skill_file", "=", skillFile)
          .where("sequence", "=", row.sequence),
      );
      shiftedSequence.set(row.proposal_id, shifted);
    }
    const legacyByProposalId = new Map(toAdd.map((row) => [row.proposal_id, row]));
    for (const [index, row] of ordered.entries()) {
      const sequence = index + 1;
      const legacy = legacyByProposalId.get(row.proposal_id);
      if (legacy) {
        executeSqliteQuerySync(
          db,
          tx
            .insertInto("skill_workshop_rollback_chain")
            .values({
              target_skill_file: skillFile,
              sequence,
              proposal_id: legacy.proposal_id,
              previous_content: legacy.previous_content,
              written_at: legacy.written_at,
              rolled_back_at: null,
              applied_at: legacy.applied_at,
            }),
        );
        backfilled += 1;
        continue;
      }
      // 已有行：按 Map 找到它挪到的位置，改回最终序号。
      const shifted = shiftedSequence.get(row.proposal_id);
      if (shifted === undefined) {
        // 不可达：ordered 里的已有行必来自 existing，上面的循环一定写过 Map。
        throw new Error(`rollback chain backfill: lost shifted sequence for ${row.proposal_id}`);
      }
      executeSqliteQuerySync(
        db,
        tx
          .updateTable("skill_workshop_rollback_chain")
          .set({ sequence })
          .where("target_skill_file", "=", skillFile)
          .where("sequence", "=", shifted),
      );
    }
  }
  if (backfilled > 0 || skipped > 0) {
    log.info(
      `rollback chain backfill from legacy snapshots: backfilled=${backfilled} skipped=${skipped}`,
    );
  }
  return { backfilled, skipped };
}
