import type Database from 'better-sqlite3';

import { AgentId } from '../shared/agent';
import { CoworkForkMode } from '../shared/cowork/constants';
import { OpenClawCronRunMetadataKey } from '../shared/cowork/openclawCronSessionKey';

export function reconcileAgentUsage(db: Database.Database, sessionIds?: readonly string[]): void {
  if (sessionIds?.length === 0) return;
  const scope = sessionIds ? `AND session.id IN (${sessionIds.map(() => '?').join(', ')})` : '';
  db.transaction(() => {
    const rows = db.prepare(`
      SELECT session.agent_id AS agentId, MAX(message.created_at) AS lastUsedAt
      FROM cowork_sessions AS session
      JOIN cowork_messages AS message ON message.session_id = session.id
      JOIN agents AS agent ON agent.id = session.agent_id
      WHERE session.agent_id <> ?
        AND NULLIF(TRIM(session.scheduled_task_id), '') IS NULL
        AND (session.parent_session_id IS NULL OR (
          session.fork_mode <> ? AND message.created_at > COALESCE(session.forked_at, 0)
        ))
        AND message.type = 'user'
        AND message.created_at > MAX(COALESCE(agent.last_used_at, 0), 0)
        AND COALESCE(json_extract(
          CASE WHEN json_valid(message.metadata) THEN message.metadata ELSE '{}' END,
          '$.hidden'
        ), 0) <> 1
        AND json_extract(
          CASE WHEN json_valid(message.metadata) THEN message.metadata ELSE '{}' END,
          '$.${OpenClawCronRunMetadataKey.SessionKey}'
        ) IS NULL
        ${scope}
      GROUP BY session.agent_id
    `).all(AgentId.Main, CoworkForkMode.None, ...(sessionIds ?? [])) as Array<{
      agentId: string;
      lastUsedAt: number;
    }>;
    const update = db.prepare('UPDATE agents SET last_used_at = ? WHERE id = ?');
    for (const row of rows) update.run(row.lastUsedAt, row.agentId);
  })();
}
