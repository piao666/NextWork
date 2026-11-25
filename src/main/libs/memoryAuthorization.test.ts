import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { authorizeDesktopMemoryWrite } from './memoryAuthorization';

const databases: Database.Database[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

function fixture() {
  const database = new Database(':memory:');
  databases.push(database);
  database.exec('CREATE TABLE agents (id TEXT, enabled INTEGER); CREATE TABLE cowork_sessions (id TEXT, agent_id TEXT, owner_account_key TEXT, scheduled_task_id TEXT, parent_session_id TEXT); CREATE TABLE im_session_mappings (cowork_session_id TEXT);');
  database.prepare('INSERT INTO cowork_sessions VALUES (?, ?, ?, NULL, NULL)').run('desktop', 'main', 'owner');
  const check = (sessionKey = 'agent:main:lobsterai:desktop', agentId = 'main', owner = 'owner') => authorizeDesktopMemoryWrite(database, owner, { text: 'hello', agentId, sessionKey });
  return { database, check };
}

describe('desktop memory authorization', () => {
  test('permits owned main and enabled custom agent sessions', () => {
    const { database, check } = fixture();
    expect(check()).toMatchObject({ identityVerified: true, channelAllowed: true, memberAuthorized: true });
    database.exec("INSERT INTO agents VALUES ('designer', 1); UPDATE cowork_sessions SET agent_id = 'designer';");
    expect(check('agent:designer:lobsterai:desktop', 'designer')?.agentId).toBe('designer');
    database.exec('UPDATE agents SET enabled = 0');
    expect(check('agent:designer:lobsterai:desktop', 'designer')).toBeNull();
  });

  test('rejects owner and agent mismatches, missing sessions and unknown contexts', () => {
    const { check } = fixture();
    expect(check(undefined, undefined, 'different-owner')).toBeNull();
    expect(check(undefined, 'designer')).toBeNull();
    for (const sessionKey of ['agent:main:lobsterai:missing', 'agent:main:telegram:chat', 'agent:main:cron:job:run:id', 'agent:main:subagent:id', '']) {
      expect(check(sessionKey)).toBeNull();
    }
  });

  test('rejects IM mappings and scheduled origins even on managed keys', () => {
    const { database, check } = fixture();
    database.exec("INSERT INTO im_session_mappings VALUES ('desktop')");
    expect(check()).toBeNull();
    database.exec("DELETE FROM im_session_mappings; UPDATE cowork_sessions SET scheduled_task_id = 'job'");
    expect(check()).toBeNull();
  });

  test('verifies the complete fork lineage and rejects unknown or cyclic ancestry', () => {
    const { database, check } = fixture();
    database.exec("INSERT INTO cowork_sessions VALUES ('parent', 'main', 'owner', NULL, NULL); UPDATE cowork_sessions SET parent_session_id = 'parent' WHERE id = 'desktop'");
    expect(check()).not.toBeNull();
    database.exec("INSERT INTO im_session_mappings VALUES ('parent')");
    expect(check()).toBeNull();
    database.exec("DELETE FROM im_session_mappings; UPDATE cowork_sessions SET parent_session_id = 'desktop' WHERE id = 'parent'");
    expect(check()).toBeNull();
    database.exec("DELETE FROM cowork_sessions WHERE id = 'parent'");
    expect(check()).toBeNull();
  });
});
