/**
 * Digest helpers that let diagnostics ship engine transcript evidence without
 * shipping transcript content. Raw event payloads (user messages, tool
 * results) must never leave the machine inside an exported evidence bundle;
 * structural facts — event kind, top-level key names, byte sizes and sha256
 * digests — are enough to correlate and prove which events existed.
 */
import { createHash } from 'crypto';
import fs from 'fs';

function sha256Of(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Replaces one raw event payload with a content-free structural digest. */
export function digestEngineEventPayload(payload: unknown): {
  eventKind: string | null;
  keys: string[];
  bytes: number;
  sha256: string;
  serialized: boolean;
} {
  let text: string;
  let serialized = true;
  try {
    text = JSON.stringify(payload);
  } catch {
    text = '';
    serialized = false;
  }
  const keys =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? Object.keys(payload as Record<string, unknown>)
      : [];
  const eventKindValue =
    payload !== null && typeof payload === 'object'
      ? (payload as Record<string, unknown>).type
      : undefined;
  return {
    eventKind: typeof eventKindValue === 'string' ? eventKindValue : null,
    keys,
    bytes: Buffer.byteLength(text, 'utf8'),
    sha256: serialized ? sha256Of(text) : '',
    serialized,
  };
}

/**
 * Transcript row projection: keeps the addressing columns (session/seq/time
 * are correlation metadata) and digests the payload column.
 */
export function digestTranscriptEventRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    session_id: row.session_id,
    seq: row.seq,
    created_at: row.created_at,
    event: digestEngineEventPayload(parseJsonLike(row.event_json)),
  };
}

/** Trajectory variant: `run_id` is correlation metadata and stays. */
export function digestTrajectoryEventRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    session_id: row.session_id,
    seq: row.seq,
    run_id: row.run_id,
    created_at: row.created_at,
    event: digestEngineEventPayload(parseJsonLike(row.event_json)),
  };
}

function parseJsonLike(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * Structural summary for a transcript file on disk. Reads the file once to
 * hash it; the file itself is never copied into the evidence bundle.
 */
export function summarizeEvidenceFileMeta(
  filePath: string,
  name: string,
): { name: string; bytes: number; sha256: string } | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const buffer = fs.readFileSync(filePath);
    return {
      name,
      bytes: buffer.byteLength,
      sha256: createHash('sha256').update(buffer).digest('hex'),
    };
  } catch {
    // File vanished between listing and hashing — skip it.
    return null;
  }
}
