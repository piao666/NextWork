import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { describe, expect, test } from 'vitest';

import {
  digestEngineEventPayload,
  digestTrajectoryEventRow,
  digestTranscriptEventRow,
  summarizeEvidenceFileMeta,
} from './engineEventDigest';

const SECRET = 'SECRET-PLAINTEXT-4242';

describe('digestEngineEventPayload', () => {
  test('keeps structure, leaks no content', () => {
    const digest = digestEngineEventPayload({ type: 'user_message', text: SECRET });
    const serialized = JSON.stringify(digest);
    expect(serialized).not.toContain(SECRET);
    expect(digest.eventKind).toBe('user_message');
    expect(digest.keys).toEqual(['type', 'text']);
    expect(digest.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(digest.bytes).toBeGreaterThan(0);
    expect(digest.serialized).toBe(true);
  });

  test('digests scalar, array, null and non-serializable payloads safely', () => {
    expect(digestEngineEventPayload(null).keys).toEqual([]);
    expect(digestEngineEventPayload([SECRET]).keys).toEqual([]);
    expect(digestEngineEventPayload(SECRET).sha256).toMatch(/^[a-f0-9]{64}$/);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(digestEngineEventPayload(circular).serialized).toBe(false);
  });
});

describe('digest*EventRow wiring shape', () => {
  test('transcript row: addressing columns kept, payload digested', () => {
    const row = digestTranscriptEventRow({
      session_id: 'sess-1',
      seq: 3,
      created_at: 42,
      event_json: JSON.stringify({ type: 'tool_result', content: SECRET }),
    });
    expect(row.session_id).toBe('sess-1');
    expect(row.seq).toBe(3);
    expect(row.created_at).toBe(42);
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });

  test('trajectory row keeps run_id correlation', () => {
    const row = digestTrajectoryEventRow({
      session_id: 'sess-1',
      seq: 1,
      run_id: 'run-9',
      created_at: 7,
      event_json: { payload: SECRET },
    });
    expect(row.run_id).toBe('run-9');
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });
});

describe('summarizeEvidenceFileMeta', () => {
  test('hashes without leaking content, name preserved', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'engine-digest-'));
    const file = path.join(dir, `sess-1.jsonl`);
    writeFileSync(file, SECRET, 'utf8');
    const meta = summarizeEvidenceFileMeta(file, 'sess-1.jsonl');
    expect(meta).toBeDefined();
    expect(meta!.name).toBe('sess-1.jsonl');
    expect(meta!.bytes).toBe(Buffer.byteLength(SECRET, 'utf8'));
    // Only the digest is exposed — never file content.
    expect(JSON.stringify(meta)).not.toContain(SECRET);
  });

  test('returns null for missing files', () => {
    expect(summarizeEvidenceFileMeta(path.join(tmpdir(), 'no-such-file'), 'x')).toBeNull();
  });
});
