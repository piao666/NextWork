import type Database from 'better-sqlite3';

import { AgentId } from '../../shared/agent/constants';
import type { MemoryWriteRequest } from '../../shared/memory/constants';
import type { MemoryAuthorization } from './memoryService';
import { parseManagedSessionKey } from './openclawChannelSessionSync';

export function authorizeDesktopMemoryWrite(
  database: Database.Database,
  ownerAccountKey: string,
  request: MemoryWriteRequest,
): MemoryAuthorization | null {
  const managed = parseManagedSessionKey(request.sessionKey);
  if (!managed || (managed.agentId && managed.agentId !== request.agentId)) return null;
  if (request.agentId !== AgentId.Main) {
    const agent = database.prepare('SELECT enabled FROM agents WHERE id = ?').get(request.agentId) as { enabled: number } | undefined;
    if (agent?.enabled !== 1) return null;
  }
  let sessionId: string | null = managed.sessionId;
  const visited = new Set<string>();
  for (let depth = 0; sessionId && depth < 16; depth += 1) {
    if (visited.has(sessionId)) return null;
    visited.add(sessionId);
    const session = database.prepare('SELECT agent_id, owner_account_key, scheduled_task_id, parent_session_id FROM cowork_sessions WHERE id = ?')
      .get(sessionId) as { agent_id: string | null; owner_account_key: string; scheduled_task_id: string | null; parent_session_id: string | null } | undefined;
    if (!session || session.owner_account_key !== ownerAccountKey || session.scheduled_task_id) return null;
    if (depth === 0 && (session.agent_id || AgentId.Main) !== request.agentId) return null;
    if (database.prepare('SELECT 1 FROM im_session_mappings WHERE cowork_session_id = ? LIMIT 1').get(sessionId)) return null;
    sessionId = session.parent_session_id;
    if (!sessionId) return { agentId: request.agentId, identityVerified: true, channelAllowed: true, memberAuthorized: true };
  }
  return null;
}
