import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, test } from 'vitest';

import {
  buildSessionDiagnosticsArchiveEntries,
  buildSessionDiagnosticsDefaultFileName,
  buildSessionDiagnosticsStats,
  exportSessionDiagnosticsZip,
} from './archive';
import type { CoworkSessionDiagnosticsData } from './types';

const createDiagnosticsData = (): CoworkSessionDiagnosticsData => ({
  session: {
    id: 'session-1234567890',
    title: 'LOFTER <content> safety review',
    claude_session_id: 'openclaw-session',
    status: 'completed',
    pinned: 0,
    pin_order: null,
    cwd: 'D:\\workspace',
    system_prompt: 'system',
    model_override: '',
    execution_mode: 'local',
    parent_session_id: null,
    forked_from_message_id: null,
    forked_at: null,
    fork_mode: 'none',
    fork_workspace_path: null,
    fork_git_branch: null,
    fork_git_base_ref: null,
    goal_json: null,
    active_skill_ids: '[]',
    agent_id: 'main',
    created_at: 1,
    updated_at: 2,
  },
  messages: [
    {
      id: 'message-user',
      session_id: 'session-1234567890',
      type: 'user',
      content: 'Prompt',
      metadata: null,
      created_at: 1,
      sequence: 1,
    },
    {
      id: 'message-thinking',
      session_id: 'session-1234567890',
      type: 'assistant',
      content: 'thinking',
      metadata: '{"isThinking":true}',
      created_at: 2,
      sequence: 2,
    },
    {
      id: 'message-tool',
      session_id: 'session-1234567890',
      type: 'tool_result',
      content: 'tool output',
      metadata: '{"toolName":"read"}',
      created_at: 3,
      sequence: 3,
    },
  ],
  capsule: null,
  agent: {
    id: 'main',
    name: 'Prompt PE',
    model: 'test-model',
    source: 'custom',
    presetId: '',
    isDefault: true,
    enabled: true,
    createdAt: 1,
    updatedAt: 2,
  },
});

describe('sessionDiagnosticsArchive', () => {
  test('builds a stable diagnostics zip file name', () => {
    const fileName = buildSessionDiagnosticsDefaultFileName({
      title: 'LOFTER <>:"/\\|?* content safety review Prompt',
      sessionId: 'session-1234567890',
      now: new Date(2026, 6, 3, 1, 2, 3),
    });

    expect(fileName).toBe(
      'LOFTER content safety review Prompt-session--20260703-010203.zip',
    );
  });

  test('normalizes unusual characters and bounds the file name length', () => {
    const fileName = buildSessionDiagnosticsDefaultFileName({
      title: `CON.\u0000\u200B😀<>:"/\\|?* ${'会'.repeat(100)}`,
      sessionId: '../../会话?session-id',
      now: new Date(2026, 6, 3, 1, 2, 3),
    });

    expect(fileName).toBe(
      `CON ${'会'.repeat(36)}-session--20260703-010203.zip`,
    );
    expect(Array.from(fileName)).toHaveLength(69);
    expect(fileName).not.toMatch(/[<>:"/\\|?*\u0000-\u001F\u200B]/);
  });

  test('strips lobsterai branding from the file name', () => {
    const fileName = buildSessionDiagnosticsDefaultFileName({
      title: 'LobsterAI 你好靓仔',
      sessionId: 'fcbcffcb',
      now: new Date(2026, 7, 20, 17, 12, 28),
    });

    expect(fileName).toBe(
      '你好靓仔-fcbcffcb-20260820-171228.zip',
    );
  });

  test('strips lobsterai branding with various separators', () => {
    const cases = [
      ['lobsterai-你好靓仔', '你好靓仔-fcbc-20260820-171228.zip'],
      ['LobsterAI - 你好靓仔', '你好靓仔-fcbc-20260820-171228.zip'],
      ['lobster ai 你好靓仔', '你好靓仔-fcbc-20260820-171228.zip'],
      ['LOBSTERAI_你好靓仔', '你好靓仔-fcbc-20260820-171228.zip'],
    ];
    const now = new Date(2026, 7, 20, 17, 12, 28);

    for (const [title, expected] of cases) {
      expect(buildSessionDiagnosticsDefaultFileName({ title, sessionId: 'fcbc', now })).toBe(expected);
    }
  });

  test('builds archive entries with raw JSONL messages and stats', () => {
    const data = createDiagnosticsData();
    const entries = buildSessionDiagnosticsArchiveEntries({
      data,
      appVersion: '1.2.3',
      exportedAt: '2026-07-03T00:00:00.000Z',
    });

    expect(entries.map((entry) => entry.archiveName)).toEqual([
      'manifest.json',
      'session.json',
      'messages.jsonl',
      'capsule.json',
      'agent.json',
      'stats.json',
    ]);

    const messages = entries.find((entry) => entry.archiveName === 'messages.jsonl')?.content.trim().split('\n');
    expect(messages).toHaveLength(3);
    expect(JSON.parse(messages?.[0] ?? '{}')).toMatchObject({
      id: 'message-user',
      session_id: 'session-1234567890',
      metadata: null,
    });

    const stats = buildSessionDiagnosticsStats(data);
    expect(stats).toMatchObject({
      totalMessages: 3,
      messagesByType: {
        user: 1,
        assistant: 1,
        tool_result: 1,
      },
      visibleRailMessages: 1,
      maxToolResultContentChars: 11,
    });
  });

  test('lists an empty logs array when no logs ride along', () => {
    const entries = buildSessionDiagnosticsArchiveEntries({
      data: createDiagnosticsData(),
      appVersion: '1.2.3',
      exportedAt: '2026-07-03T00:00:00.000Z',
    });

    const manifest = JSON.parse(
      entries.find((entry) => entry.archiveName === 'manifest.json')?.content ?? '{}',
    );
    expect(manifest.schemaVersion).toBe(3);
    expect(manifest.logs).toEqual([]);
    expect(manifest.logSources).toEqual([]);
    expect(manifest.evidence).toEqual([]);
    expect(manifest.evidenceFiles).toEqual([]);
  });

  test('lists attached machine logs under logs/ in the manifest', () => {
    const entries = buildSessionDiagnosticsArchiveEntries({
      data: createDiagnosticsData(),
      appVersion: '1.2.3',
      exportedAt: '2026-07-03T00:00:00.000Z',
      logEntries: [
        { archiveName: 'logs/app/main-2026-09-30.log', filePath: '/nowhere/main-2026-09-30.log' },
        { archiveName: 'logs/engine/openclaw-2026-09-30.log', filePath: '/nowhere/openclaw-2026-09-30.log' },
      ],
      logSources: [
        { source: 'app', dir: '/nowhere', status: 'ok', files: ['main-2026-09-30.log'] },
        { source: 'engine-runtime-sys-tmp', dir: '/nowhere/tmp', status: 'missing', files: [] },
      ],
      evidenceEntries: [{ archiveName: 'engine/transcript-events.jsonl', content: '{}\n' }],
      evidenceSections: [{ name: 'engine.transcript-events', status: 'ok', rows: 1, bytes: 3 }],
    });

    const manifest = JSON.parse(
      entries.find((entry) => entry.archiveName === 'manifest.json')?.content ?? '{}',
    );
    // The manifest carries the in-zip path as handed over, so a reader can open
    // the entry directly instead of guessing a prefix.
    expect(manifest.logs).toEqual([
      'logs/app/main-2026-09-30.log',
      'logs/engine/openclaw-2026-09-30.log',
    ]);
    expect(manifest.evidenceFiles).toEqual(['engine/transcript-events.jsonl']);
    // Sources that held nothing are reported too: "there was no log directory"
    // has to be distinguishable from "we never looked". The on-disk path is
    // reduced to its final folder name before it reaches the manifest — the
    // package leaves the user's machine and the full path would embed the OS
    // username and home layout (P0-1 metadata redaction). `source` carries
    // what the directory means, so nothing diagnostic is lost.
    expect(manifest.logSources).toEqual([
      { source: 'app', dir: 'nowhere', status: 'ok', files: ['main-2026-09-30.log'] },
      { source: 'engine-runtime-sys-tmp', dir: 'tmp', status: 'missing', files: [] },
    ]);
    for (const source of manifest.logSources as Array<{ dir: string }>) {
      expect(source.dir).not.toContain('/');
      expect(source.dir).not.toContain('\\');
      expect(source.dir).not.toContain(':');
    }
    expect(manifest.evidence).toEqual([
      { name: 'engine.transcript-events', status: 'ok', rows: 1, bytes: 3 },
    ]);
  });

  test('writes attached logs into the zip and skips ones that vanished', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-diagnostics-archive-'));
    try {
      const logPath = path.join(dir, 'main-2026-09-30.log');
      // Incompressible payload: a run of repeated characters would deflate to
      // almost nothing, which would not prove the log bytes reached the zip.
      fs.writeFileSync(logPath, crypto.randomBytes(200_000));
      const outputPath = path.join(dir, 'out.zip');

      await exportSessionDiagnosticsZip(outputPath, {
        data: createDiagnosticsData(),
        appVersion: '1.2.3',
        exportedAt: '2026-07-03T00:00:00.000Z',
        logEntries: [
          { archiveName: 'logs/app/main-2026-09-30.log', filePath: logPath },
          { archiveName: 'logs/app/gone.log', filePath: path.join(dir, 'gone.log') },
        ],
      });

      expect(fs.existsSync(outputPath)).toBe(true);
      expect(fs.statSync(outputPath).size).toBeGreaterThan(150_000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('manifest log dirs never embed the OS username or machine layout', () => {
    const entries = buildSessionDiagnosticsArchiveEntries({
      data: createDiagnosticsData(),
      appVersion: '1.2.3',
      exportedAt: '2026-07-03T00:00:00.000Z',
      logEntries: [],
      logSources: [
        {
          source: 'app',
          dir: 'C:\\Users\\alice\\AppData\\Roaming\\LobsterAI\\logs',
          status: 'ok',
          files: ['main-2026-09-30.log'],
        },
        { source: 'engine', dir: '/var/folders/x8/lobster-runtime', status: 'ok', files: [] },
      ],
      evidenceEntries: [],
      evidenceSections: [],
    });

    const manifest = JSON.parse(
      entries.find((entry) => entry.archiveName === 'manifest.json')?.content ?? '{}',
    );
    const dirs = (manifest.logSources as Array<{ dir: string }>).map((s) => s.dir);
    // P0-1 metadata contract: fails on the pre-redaction build, which carried
    // the absolute path (and with it the OS username) into the package.
    expect(dirs).toEqual(['logs', 'lobster-runtime']);
    expect(JSON.stringify(manifest)).not.toContain('alice');
    expect(JSON.stringify(manifest)).not.toContain('/var/folders');
  });
});
