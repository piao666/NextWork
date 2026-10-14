import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, test } from 'vitest';

import { collectAppEvidence } from './appEvidence';
import type { CoworkSessionDiagnosticsEvidenceSection } from './types';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-evidence-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

const SESSION_ID = 'cowork-abc';

/**
 * Column names follow the real DDL in sqliteStore.ts — in particular
 * `subagent_runs` has no `run_id` column, and `subagent_messages.run_id` points
 * at `subagent_runs.id`. Getting that wrong silently drops every subagent
 * message from the package.
 */
const createDb = (): Database.Database => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE subagent_runs (
      id TEXT PRIMARY KEY,
      parent_session_id TEXT NOT NULL,
      session_key TEXT,
      child_cowork_session_id TEXT,
      agent_id TEXT,
      task TEXT,
      label TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      created_at INTEGER NOT NULL,
      ended_at INTEGER
    );
    CREATE TABLE subagent_messages (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      metadata TEXT,
      created_at INTEGER NOT NULL,
      sequence INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE im_session_mappings (
      im_conversation_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      cowork_session_id TEXT NOT NULL
    );
    CREATE TABLE library_artifact_sessions (
      artifact_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      PRIMARY KEY (artifact_id, session_id)
    );
    CREATE TABLE user_memory_sources (
      id TEXT PRIMARY KEY,
      memory_id TEXT NOT NULL,
      session_id TEXT
    );
  `);
  return db;
};

const sectionFor = (
  sections: CoworkSessionDiagnosticsEvidenceSection[],
  name: string,
): CoworkSessionDiagnosticsEvidenceSection | undefined => (
  sections.find((section) => section.name === name)
);

const readJsonl = (content: string | undefined): Array<Record<string, unknown>> => (
  (content ?? '')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
);

describe('collectAppEvidence', () => {
  test('pairs subagent messages with their run through subagent_runs.id', () => {
    const db = createDb();
    db.prepare('INSERT INTO subagent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('run-1', SESSION_ID, 'agent:main:cron:x', null, 'main', 'task', 'label', 'completed', 1, 2);
    db.prepare('INSERT INTO subagent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('run-2', 'someone-else', null, null, 'main', 'task', null, 'completed', 1, 2);
    db.prepare('INSERT INTO subagent_messages VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('msg-1', 'run-1', 'assistant', 'from my run', null, 1, 0);
    db.prepare('INSERT INTO subagent_messages VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('msg-2', 'run-2', 'assistant', 'from another run', null, 1, 0);

    const result = collectAppEvidence({ db, userDataPath: makeTempDir(), sessionId: SESSION_ID });

    const runs = readJsonl(
      result.entries.find((entry) => entry.archiveName === 'app/subagent-runs.jsonl')?.content,
    );
    expect(runs.map((row) => row.id)).toEqual(['run-1']);

    const messages = readJsonl(
      result.entries.find((entry) => entry.archiveName === 'app/subagent-messages.jsonl')?.content,
    );
    expect(messages.map((row) => row.id)).toEqual(['msg-1']);
    expect(sectionFor(result.sections, 'app.subagent-messages')?.status).toBe('ok');
  });

  test('still records the messages section when the session has no subagent run', () => {
    const db = createDb();

    const result = collectAppEvidence({ db, userDataPath: makeTempDir(), sessionId: SESSION_ID });

    expect(sectionFor(result.sections, 'app.subagent-runs')?.status).toBe('empty');
    // Absent would read the same as "we never looked"; the manifest has to say
    // which one it is.
    const messagesSection = sectionFor(result.sections, 'app.subagent-messages');
    expect(messagesSection?.status).toBe('empty');
    expect(messagesSection?.reason).toContain('no subagent run');
  });

  test('matches a run started by this session on either end of the link', () => {
    const db = createDb();
    // The child side: this session is the child of a run started elsewhere.
    db.prepare('INSERT INTO subagent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('run-child', 'parent-session', null, SESSION_ID, 'main', 'task', null, 'completed', 1, 2);

    const result = collectAppEvidence({ db, userDataPath: makeTempDir(), sessionId: SESSION_ID });

    const runs = readJsonl(
      result.entries.find((entry) => entry.archiveName === 'app/subagent-runs.jsonl')?.content,
    );
    expect(runs.map((row) => row.id)).toEqual(['run-child']);
  });

  test('filters routing-ledger slices down to this session', () => {
    const userDataPath = makeTempDir();
    const ledgerDir = path.join(userDataPath, 'routing-ledger');
    fs.mkdirSync(ledgerDir);
    fs.writeFileSync(
      path.join(ledgerDir, 'ledger-20261014.jsonl'),
      [
        JSON.stringify({ sessionId: SESSION_ID, tier: 'complex' }),
        JSON.stringify({ sessionId: 'other-session', tier: 'simple' }),
        '{ half-written line',
        '',
      ].join('\n'),
    );

    const db = createDb();
    const result = collectAppEvidence({ db, userDataPath, sessionId: SESSION_ID });

    const ledger = readJsonl(
      result.entries.find((entry) => entry.archiveName === 'app/routing-ledger.jsonl')?.content,
    );
    expect(ledger).toHaveLength(1);
    expect(ledger[0].tier).toBe('complex');
    expect(sectionFor(result.sections, 'app.routing-ledger')?.status).toBe('ok');
  });

  test('reports sections that fail instead of throwing', () => {
    // A database with none of the expected tables, and no ledger directory.
    const db = new Database(':memory:');
    db.exec('CREATE TABLE unrelated (id TEXT)');

    const result = collectAppEvidence({ db, userDataPath: makeTempDir(), sessionId: SESSION_ID });

    expect(result.entries).toEqual([]);
    for (const name of [
      'app.subagent-runs',
      'app.im-mappings',
      'app.artifacts',
      'app.memory-sources',
      'app.routing-ledger',
    ]) {
      expect(sectionFor(result.sections, name)?.status).toBe('failed');
    }
  });
});