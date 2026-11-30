import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  buildEngineSessionKey,
  collectEngineEvidence,
  isDerivedSessionKey,
  type EngineEvidenceInput,
} from './engineEvidence';
import type { CoworkSessionDiagnosticsEvidenceSection } from './types';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-evidence-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

const AGENT_ID = 'main';
const COWORK_SESSION_ID = 'cowork-abc';
const BASE_KEY = `agent:${AGENT_ID}:lobsterai:${COWORK_SESSION_ID}`;

interface EngineLayout {
  stateDir: string;
  agentDbPath: string;
  stateDbPath: string;
  sessionsDir: string;
}

const createLayout = (): EngineLayout => {
  const stateDir = makeTempDir();
  const agentDir = path.join(stateDir, 'agents', AGENT_ID, 'agent');
  const sessionsDir = path.join(stateDir, 'agents', AGENT_ID, 'sessions');
  const sharedDir = path.join(stateDir, 'state');
  for (const dir of [agentDir, sessionsDir, sharedDir]) fs.mkdirSync(dir, { recursive: true });
  return {
    stateDir,
    agentDbPath: path.join(agentDir, 'openclaw-agent.sqlite'),
    stateDbPath: path.join(sharedDir, 'openclaw.sqlite'),
    sessionsDir,
  };
};

const createAgentDb = (agentDbPath: string): Database.Database => {
  const db = new Database(agentDbPath);
  db.exec(`
    CREATE TABLE session_windows (
      session_id TEXT PRIMARY KEY,
      session_key TEXT NOT NULL,
      status TEXT,
      model TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE session_nodes (
      session_key TEXT NOT NULL,
      entry_json TEXT
    );
    CREATE TABLE transcript_events (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      created_at INTEGER,
      event_json TEXT NOT NULL
    );
    CREATE TABLE trajectory_runtime_events (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      run_id TEXT,
      created_at INTEGER,
      event_json TEXT
    );
  `);
  return db;
};

const insertWindow = (
  db: Database.Database,
  sessionId: string,
  sessionKey: string,
  createdAt = 1,
): void => {
  db.prepare(
    'INSERT INTO session_windows (session_id, session_key, status, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(sessionId, sessionKey, 'completed', 'test-model', createdAt, createdAt);
};

const insertTranscriptEvent = (
  db: Database.Database,
  sessionId: string,
  seq: number,
  event: unknown,
): void => {
  db.prepare(
    'INSERT INTO transcript_events (session_id, seq, created_at, event_json) VALUES (?, ?, ?, ?)',
  ).run(sessionId, seq, seq, JSON.stringify(event));
};

const baseInput = (layout: EngineLayout): EngineEvidenceInput => ({
  stateDir: layout.stateDir,
  agentId: AGENT_ID,
  coworkSessionId: COWORK_SESSION_ID,
});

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

describe('buildEngineSessionKey', () => {
  test('rebuilds the managed key when the session row has none', () => {
    expect(buildEngineSessionKey(COWORK_SESSION_ID, AGENT_ID, null)).toBe(BASE_KEY);
    expect(buildEngineSessionKey(COWORK_SESSION_ID, AGENT_ID, '   ')).toBe(BASE_KEY);
    expect(buildEngineSessionKey(COWORK_SESSION_ID, '')).toBe(`agent:main:lobsterai:${COWORK_SESSION_ID}`);
  });

  test('prefers a persisted engine key over the rebuilt one', () => {
    expect(buildEngineSessionKey(COWORK_SESSION_ID, AGENT_ID, `agent:${AGENT_ID}:dashboard:row`)).toBe(
      `agent:${AGENT_ID}:dashboard:row`,
    );
  });

  // 遗留列里存的是裸 uuid（无 agent 命名空间）。多 agent 机器上引擎对这种 key
  // 一律抛 AGENT_SELECTION_REQUIRED，拿它去查 transcript 只会得到空证据 ——
  // 必须重建成 managed key（2026-10-19 客户反馈包 engine.transcript-events: empty）。
  test('discards a persisted key the engine cannot route', () => {
    expect(buildEngineSessionKey(COWORK_SESSION_ID, AGENT_ID, '5e7e7ccc-e7d9-4b43-a607-8a87aed271ef')).toBe(
      BASE_KEY,
    );
    expect(buildEngineSessionKey(COWORK_SESSION_ID, AGENT_ID, 'cron:job-1')).toBe(BASE_KEY);
  });
});

describe('isDerivedSessionKey', () => {
  test('matches the base key and everything derived from it', () => {
    expect(isDerivedSessionKey(BASE_KEY, BASE_KEY)).toBe(true);
    expect(isDerivedSessionKey(BASE_KEY, `${BASE_KEY}:heartbeat`)).toBe(true);
    expect(isDerivedSessionKey(BASE_KEY, `${BASE_KEY}:run:0193a1b2`)).toBe(true);
  });

  test('does not match an unrelated session or a shorter prefix', () => {
    expect(isDerivedSessionKey(BASE_KEY, `agent:${AGENT_ID}:lobsterai:other`)).toBe(false);
    expect(isDerivedSessionKey(BASE_KEY, `agent:${AGENT_ID}:lobsterai`)).toBe(false);
    // Same conversation id under a different agent is a different session.
    expect(isDerivedSessionKey(BASE_KEY, `agent:123:lobsterai:${COWORK_SESSION_ID}`)).toBe(false);
  });
});

describe('collectEngineEvidence', () => {
  test('gathers the base key and its derived run/heartbeat sessions only', () => {
    const layout = createLayout();
    const db = createAgentDb(layout.agentDbPath);
    insertWindow(db, 'session-base', BASE_KEY, 1);
    insertWindow(db, 'session-heartbeat', `${BASE_KEY}:heartbeat`, 2);
    insertWindow(db, 'session-run', `${BASE_KEY}:run:0193a1b2`, 3);
    insertWindow(db, 'session-other', 'agent:main:lobsterai:unrelated', 4);
    insertTranscriptEvent(db, 'session-base', 1, { kind: 'user-message', text: 'hello' });
    insertTranscriptEvent(db, 'session-run', 1, { kind: 'assistant-message', text: 'hi' });
    insertTranscriptEvent(db, 'session-other', 1, { kind: 'user-message', text: 'not mine' });
    db.close();

    const result = collectEngineEvidence(baseInput(layout));

    const sessionKeysEntry = result.entries.find(
      (entry) => entry.archiveName === 'engine/session-keys.json',
    );
    expect(sessionKeysEntry?.content).toBeDefined();
    const sessionKeys = JSON.parse(sessionKeysEntry?.content ?? '{}') as {
      baseKey: string;
      sessionIds: string[];
      sessionKeys: string[];
    };
    expect(sessionKeys.baseKey).toBe(BASE_KEY);
    expect([...sessionKeys.sessionIds].sort()).toEqual(['session-base', 'session-heartbeat', 'session-run']);
    expect(sessionKeys.sessionIds).not.toContain('session-other');

    const transcriptEntry = result.entries.find(
      (entry) => entry.archiveName === 'engine/transcript-events.jsonl',
    );
    const transcriptRows = readJsonl(transcriptEntry?.content);
    expect(transcriptRows).toHaveLength(2);
    expect(transcriptRows.map((row) => row.session_id)).not.toContain('session-other');
    // Ordered by session_id then seq, and the raw event body survives as an
    // object rather than a re-encoded string.
    expect(transcriptRows[0].event).toEqual({ kind: 'user-message', text: 'hello' });
    expect(transcriptRows[1].event).toEqual({ kind: 'assistant-message', text: 'hi' });
    expect(sectionFor(result.sections, 'engine.transcript-events')?.status).toBe('ok');
  });

  test('degrades to empty, not failure, when the session never reached the engine', () => {
    const layout = createLayout();
    const db = createAgentDb(layout.agentDbPath);
    insertWindow(db, 'session-other', 'agent:main:lobsterai:unrelated', 1);
    db.close();

    const result = collectEngineEvidence(baseInput(layout));

    const transcriptSection = sectionFor(result.sections, 'engine.transcript-events');
    expect(transcriptSection?.status).toBe('empty');
    expect(transcriptSection?.reason).toContain('never');
    expect(result.entries.some(
      (entry) => entry.archiveName === 'engine/transcript-events.jsonl',
    )).toBe(false);
  });

  test('reports a missing engine database instead of throwing', () => {
    const stateDir = makeTempDir();

    const result = collectEngineEvidence({
      stateDir,
      agentId: AGENT_ID,
      coworkSessionId: COWORK_SESSION_ID,
    });

    expect(sectionFor(result.sections, 'engine.agent-db')?.status).toBe('failed');
    expect(sectionFor(result.sections, 'engine.state-db')?.status).toBe('failed');
    expect(result.entries).toEqual([]);
  });

  test('keeps agent-side evidence when a shared-state table is missing', () => {
    const layout = createLayout();
    const agentDb = createAgentDb(layout.agentDbPath);
    insertWindow(agentDb, 'session-base', BASE_KEY, 1);
    insertTranscriptEvent(agentDb, 'session-base', 1, { kind: 'user-message' });
    agentDb.close();

    // Shared state DB exists but has none of the tables this build queries —
    // the schema-drift case seen on deployed machines.
    const stateDb = new Database(layout.stateDbPath);
    stateDb.exec('CREATE TABLE unrelated (id TEXT)');
    stateDb.close();

    const result = collectEngineEvidence(baseInput(layout));

    expect(sectionFor(result.sections, 'engine.transcript-events')?.status).toBe('ok');
    expect(sectionFor(result.sections, 'engine.state-events')?.status).toBe('failed');
    expect(sectionFor(result.sections, 'engine.audit-events')?.status).toBe('failed');
    expect(sectionFor(result.sections, 'engine.task-runs')?.status).toBe('failed');
    expect(result.entries.some((entry) => entry.archiveName === 'engine/transcript-events.jsonl')).toBe(true);
  });

  test('copies the engine transcript file when one exists on disk', () => {
    const layout = createLayout();
    const db = createAgentDb(layout.agentDbPath);
    insertWindow(db, 'session-base', BASE_KEY, 1);
    db.close();
    fs.writeFileSync(path.join(layout.sessionsDir, 'session-base.jsonl'), '{"seq":1}\n');

    const result = collectEngineEvidence(baseInput(layout));

    const transcriptFile = result.entries.find(
      (entry) => entry.archiveName === 'engine/transcripts/session-base.jsonl',
    );
    expect(transcriptFile?.filePath).toBe(path.join(layout.sessionsDir, 'session-base.jsonl'));
    expect(sectionFor(result.sections, 'engine.transcript-files')?.status).toBe('ok');
  });

  test('collects shared-state rows keyed by either side of a task run', () => {
    const layout = createLayout();
    const agentDb = createAgentDb(layout.agentDbPath);
    insertWindow(agentDb, 'session-base', BASE_KEY, 1);
    // Task runs are matched on the exact session keys, so the derived run key
    // has to be present here for the child side of the run to be collected.
    insertWindow(agentDb, 'session-run', `${BASE_KEY}:run:x`, 2);
    agentDb.close();

    const stateDb = new Database(layout.stateDbPath);
    stateDb.exec(`
      CREATE TABLE session_state_events (session_id TEXT, sequence INTEGER, payload_json TEXT);
      CREATE TABLE audit_events (session_id TEXT, sequence INTEGER, payload_json TEXT);
      CREATE TABLE task_runs (
        requester_session_key TEXT,
        child_session_key TEXT,
        created_at INTEGER
      );
    `);
    stateDb.prepare('INSERT INTO session_state_events VALUES (?, ?, ?)').run('session-base', 1, '{}');
    stateDb.prepare('INSERT INTO task_runs VALUES (?, ?, ?)').run(BASE_KEY, null, 1);
    stateDb.prepare('INSERT INTO task_runs VALUES (?, ?, ?)').run(null, `${BASE_KEY}:run:x`, 2);
    stateDb.prepare('INSERT INTO task_runs VALUES (?, ?, ?)').run('agent:main:lobsterai:other', null, 3);
    stateDb.close();

    const result = collectEngineEvidence(baseInput(layout));

    const stateRows = readJsonl(
      result.entries.find((entry) => entry.archiveName === 'engine/state-events.jsonl')?.content,
    );
    expect(stateRows).toHaveLength(1);

    const taskRows = readJsonl(
      result.entries.find((entry) => entry.archiveName === 'engine/task-runs.jsonl')?.content,
    );
    expect(taskRows).toHaveLength(2);
    expect(sectionFor(result.sections, 'engine.audit-events')?.status).toBe('empty');
  });

  // 2026-11-25 诊断包 d5fafb2c：流程图缺箭头，包里没有实际画出的 SVG，只能推断。
  test('copies the canvas documents referenced by show_widget results in this session', () => {
    const layout = createLayout();
    const db = createAgentDb(layout.agentDbPath);
    insertWindow(db, 'session-base', BASE_KEY, 1);
    insertWindow(db, 'session-other', 'agent:main:lobsterai:unrelated', 2);
    const toolResult = (viewId: string) => ({
      type: 'message',
      message: {
        role: 'toolResult',
        toolName: 'show_widget',
        content: [{ type: 'text', text: `{"view":{"url":"/__openclaw__/canvas/documents/${viewId}/index.html"}}` }],
      },
    });
    insertTranscriptEvent(db, 'session-base', 1, toolResult('cv_aaa'));
    insertTranscriptEvent(db, 'session-base', 2, toolResult('cv_aaa'));
    insertTranscriptEvent(db, 'session-base', 3, toolResult('cv_gone'));
    insertTranscriptEvent(db, 'session-other', 1, toolResult('cv_other'));
    db.close();
    for (const viewId of ['cv_aaa', 'cv_other']) {
      const dir = path.join(layout.stateDir, 'canvas', 'documents', viewId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), '<svg></svg>');
    }

    const result = collectEngineEvidence(baseInput(layout));

    const canvasEntries = result.entries.filter((entry) => entry.archiveName.startsWith('engine/canvas/'));
    expect(canvasEntries.map((entry) => entry.archiveName)).toEqual(['engine/canvas/cv_aaa.html']);
    expect(canvasEntries[0].filePath).toBe(
      path.join(path.resolve(layout.stateDir), 'canvas', 'documents', 'cv_aaa', 'index.html'),
    );
    const sections = result.sections.filter((section) => section.name === 'engine.canvas-documents');
    expect(sections.map((section) => section.status)).toEqual(['ok', 'empty']);
    expect(sections[1].reason).toContain('cv_gone');
  });

  test('reports empty canvas documents when the session drew nothing', () => {
    const layout = createLayout();
    const db = createAgentDb(layout.agentDbPath);
    insertWindow(db, 'session-base', BASE_KEY, 1);
    insertTranscriptEvent(db, 'session-base', 1, { kind: 'user-message', text: 'hello' });
    db.close();

    const result = collectEngineEvidence(baseInput(layout));

    expect(sectionFor(result.sections, 'engine.canvas-documents')?.status).toBe('empty');
    expect(result.entries.some((entry) => entry.archiveName.startsWith('engine/canvas/'))).toBe(false);
  });
});