import type Database from 'better-sqlite3';

import { AgentId } from '../../shared/agent';

/**
 * 主 agent 不持有 per-agent 工作目录（2026-11-19 用户拍板：主 agent 新建对话一律用
 * 全局默认目录 `cowork_config.workingDirectory`；2026-11-27 测试机现场后补存量清理）。
 *
 * 现场的来历：11-19 之前，首页会话内选目录会把选择「记住」写进 `agents.working_directory`
 * （主 agent 也是）。11-19 起首页与会话内都不再回写主 agent，但 11-19 **之前**已经写进去
 * 的值没有人清——设置面板里也早已没有工作目录入口，用户看不到、改不掉。
 *
 * 危害不在首页（首页 11-19 起已不读它），而在会话内兜底：
 * `CoworkSessionDetail` 对没有 cwd 的主 agent 会话回退到 `agent.workingDirectory`，
 * 于是测试机 zskjyxgs 上主 agent 存着 `D:\app`，新建对话一路显示并落到 `D:\app`。
 *
 * 写入侧已在 `CoworkStore.createAgent/updateAgent` 加闸（主 agent 恒为空），这里只负责
 * 把闸门生效前留下的存量清掉。幂等：已为空时不动行，不产生写事务。
 */

export interface ClearMainAgentWorkingDirectoryResult {
  /** 被清空的行数：0 或 1。 */
  cleared: number;
}

function hasAgentsWorkingDirectoryColumn(db: Database.Database): boolean {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'agents'").all();
  if (rows.length === 0) return false;
  const columns = db.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>;
  return columns.some(column => column.name === 'working_directory');
}

/**
 * 把主 agent 的 `working_directory` 清成空串。每次启动调用都安全。
 * 缺表/缺列不是错误（测试夹具、早期库）。
 */
export function clearMainAgentWorkingDirectory(params: {
  db: Database.Database;
}): ClearMainAgentWorkingDirectoryResult {
  const { db } = params;
  if (!hasAgentsWorkingDirectoryColumn(db)) return { cleared: 0 };

  const row = db
    .prepare('SELECT working_directory AS value FROM agents WHERE id = ?')
    .get(AgentId.Main) as { value: string | null } | undefined;
  if (!row) return { cleared: 0 };
  if (!(row.value ?? '').trim()) return { cleared: 0 };

  const result = db
    .prepare("UPDATE agents SET working_directory = '' WHERE id = ? AND TRIM(COALESCE(working_directory, '')) <> ''")
    .run(AgentId.Main);
  return { cleared: result.changes };
}
