/**
 * 【2026-12-09】品牌改名迁移后，把技能自进化的扫描进度接到新的目录名上。
 *
 * 现象（Mac 测试机，1.2.4）：迁移到 `KoniKoniTest` 之后，进化工坊显示「已审阅 0 个会话」，
 * 而迁移前是 22。
 *
 * 原因：扫描进度存在引擎库的 `plugin_state_entries`（namespace = `history-scan`）里，
 * 每条记录的键是 `historyScanStateKey(agentId, workspaceDir, storePath)` ——
 * 「员工编号 : sha256(员工编号 \0 工作目录 \0 会话记录文件位置)」（引擎
 * `openclaw/src/skills/workshop/history-scan-state.ts`）。迁移把数据目录从旧名改成了新名
 * （如 `NextWorkTest` → `KoniKoniTest`），工作目录和会话记录文件位置都跟着变了，
 * 键也就变了。引擎按键取记录，取不到就新建一条空的 ⇒ 旧的进度还在库里，只是再也读不到。
 *
 * 迁移本身会改写库里的路径（见 brandDataMigration 的 rewriteDatabase），但这个键是一串
 * 哈希、不含路径字样，不在改写范围内，所以需要单独处理。
 *
 * 做法：按迁移记录里的「旧目录 → 新目录」对应关系，把旧键换成新键。
 * 两个键都用引擎的同一个公式算出来（不读记录内容去猜——记录里只有统计数字，
 * 没有存工作目录，无法判断某条记录属于哪个目录）。
 *
 * 合并规则：新键上已经有一条记录时（迁移后引擎已经按新键扫描过），保留「已审阅会话数」
 * 大的那一条，另一条删除；两者相同时保留旧的（迁移前的完整进度）。
 */
import crypto from 'node:crypto';
import path from 'node:path';

import type Database from 'better-sqlite3';

import { OPENCLAW_ENGINE_HOME_DIRNAME } from '../../shared/openclawEngineHome';
import type { BrandPathMapping } from './brandMigrationPaths';

/**
 * 用真实的数据库类型，而不是自己简化的声明：
 * `transaction(fn)` 返回的是「事务函数」，要再调用一次才执行。自己声明成
 * `<T>(fn: () => T) => T` 会让漏写最后一对括号的写法通过类型检查，而那段代码
 * 实际一次都不会运行、也不报错（2026-12-09 第一版就是这么错的）。
 */
export type SkillScanStateDatabase = Database.Database;

/** 扫描进度在引擎库里的表、归属方与命名空间（引擎 history-scan-state.ts 的 historyScanStore）。 */
const SCAN_STATE_TABLE = 'plugin_state_entries';
const SCAN_STATE_OWNER = 'core:skill-workshop';
const SCAN_STATE_NAMESPACE = 'history-scan';
const DEFAULT_AGENT_ID = 'main';

export type SkillScanStateRepairResult = {
  /** 找到的、键按旧目录算出来的记录数。 */
  stale: number;
  /** 键已改成新目录的记录数。 */
  renamed: number;
  /** 因新键上已有记录而合并掉的记录数。 */
  merged: number;
  /** 合并时旧进度被丢弃的条数（新键上的记录进度更大）。 */
  staleDiscarded: number;
  /** 改名后的键，按改名前排列（用于留痕）。 */
  details: Array<{ agentId: string; from: string; to: string; action: 'renamed' | 'kept-old' | 'kept-new' }>;
};

/** 拼路径、算键时用的路径风格：与引擎在那台机器上所用的一致。 */
type PathStyle = 'posix' | 'win32';

/** 当前系统的路径风格。 */
const CURRENT_PATH_STYLE: PathStyle = process.platform === 'win32' ? 'win32' : 'posix';

/**
 * 与引擎 `historyScanStateKey` 完全相同的公式。
 * 改动前请同步改引擎，否则这里算出的键与引擎对不上。
 *
 * 路径风格必须与「引擎当年算这个键的那台机器」一致：公式里有路径解析，
 * 分隔符不同（`/` 与 `\`）算出的哈希就不同。实际运行时这里与引擎在同一台机器上，
 * 用系统默认风格即可；`style` 只给测试用，用来核对另一平台上的真实键。
 */
export function skillHistoryScanStateKey(
  agentId: string,
  workspaceDir: string,
  storePath: string,
  style: PathStyle = CURRENT_PATH_STYLE,
): string {
  const paths = style === 'win32' ? path.win32 : path.posix;
  const scope = crypto
    .createHash('sha256')
    .update(`${agentId}\0${paths.resolve(workspaceDir)}\0${paths.resolve(storePath)}`)
    .digest('hex');
  return `${agentId}:${scope}`;
}

/** 某个数据目录下，默认员工的工作目录与会话记录文件位置（与引擎未显式配置 store 时一致）。 */
function scopePaths(profileDir: string, style: PathStyle = CURRENT_PATH_STYLE): {
  workspaceDir: string;
  storePath: string;
} {
  const paths = style === 'win32' ? path.win32 : path.posix;
  const stateDir = paths.join(profileDir, OPENCLAW_ENGINE_HOME_DIRNAME, 'state');
  return {
    workspaceDir: paths.join(stateDir, `workspace-${DEFAULT_AGENT_ID}`),
    storePath: paths.join(stateDir, 'agents', DEFAULT_AGENT_ID, 'sessions', 'sessions.json'),
  };
}

function readReviewedSessions(row: unknown): number {
  const record = row as { value_json?: unknown } | undefined;
  if (!record || typeof record.value_json !== 'string') return 0;
  try {
    const parsed = JSON.parse(record.value_json) as { reviewedSessions?: unknown };
    return typeof parsed.reviewedSessions === 'number' && Number.isFinite(parsed.reviewedSessions)
      ? parsed.reviewedSessions
      : 0;
  } catch {
    return 0;
  }
}

function tableExists(database: SkillScanStateDatabase, table: string): boolean {
  const row = database
    .prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?')
    .get('table', table) as { name?: string } | undefined;
  return row?.name === table;
}

/**
 * 把按旧目录名算出来的扫描进度记录，改成按新目录名算出来的键。
 * 返回 null 表示没有需要处理的（没有迁移记录、没有旧键、或库结构不符）。
 */
export function repairMigratedSkillScanStateKeys(params: {
  database: SkillScanStateDatabase;
  /** 迁移记录里的「旧目录 → 新目录」对应关系。 */
  mappings: readonly BrandPathMapping[];
}): SkillScanStateRepairResult | null {
  const { database, mappings } = params;
  if (!mappings.length || !tableExists(database, SCAN_STATE_TABLE)) return null;

  const result: SkillScanStateRepairResult = {
    stale: 0,
    renamed: 0,
    merged: 0,
    staleDiscarded: 0,
    details: [],
  };

  // better-sqlite3 的 transaction(fn) 返回的是「事务函数」，要再调用一次才真正执行。
  // 少写最后一对括号时不会报错，但里面的代码一次都不会运行。
  database.transaction(() => {
    const selectByKey = database.prepare(
      `SELECT entry_key, value_json FROM ${SCAN_STATE_TABLE}
       WHERE namespace = ? AND plugin_id = ? AND entry_key = ?`,
    );
    const deleteByKey = database.prepare(
      `DELETE FROM ${SCAN_STATE_TABLE}
       WHERE namespace = ? AND plugin_id = ? AND entry_key = ?`,
    );
    const renameKey = database.prepare(
      `UPDATE ${SCAN_STATE_TABLE} SET entry_key = ?
       WHERE namespace = ? AND plugin_id = ? AND entry_key = ?`,
    );
    const args = (key: string) => [SCAN_STATE_NAMESPACE, SCAN_STATE_OWNER, key];

    for (const mapping of mappings) {
      const oldScope = scopePaths(mapping.source);
      const newScope = scopePaths(mapping.target);
      const from = skillHistoryScanStateKey(DEFAULT_AGENT_ID, oldScope.workspaceDir, oldScope.storePath);
      const to = skillHistoryScanStateKey(DEFAULT_AGENT_ID, newScope.workspaceDir, newScope.storePath);
      if (from === to) continue;

      const staleRow = selectByKey.get(...args(from)) as { entry_key: string } | undefined;
      if (!staleRow) continue;
      result.stale += 1;

      const existingRow = selectByKey.get(...args(to)) as { entry_key: string } | undefined;
      if (!existingRow) {
        renameKey.run(to, ...args(from));
        result.renamed += 1;
        result.details.push({ agentId: DEFAULT_AGENT_ID, from, to, action: 'renamed' });
        continue;
      }

      const staleReviewed = readReviewedSessions(staleRow);
      const existingReviewed = readReviewedSessions(existingRow);
      if (staleReviewed >= existingReviewed) {
        deleteByKey.run(...args(to));
        renameKey.run(to, ...args(from));
        result.merged += 1;
        result.details.push({ agentId: DEFAULT_AGENT_ID, from, to, action: 'kept-old' });
      } else {
        deleteByKey.run(...args(from));
        result.merged += 1;
        result.staleDiscarded += 1;
        result.details.push({ agentId: DEFAULT_AGENT_ID, from, to, action: 'kept-new' });
      }
    }
  })();

  return result.stale === 0 ? { ...result, details: [] } : result;
}
