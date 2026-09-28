/**
 * Routing ledger: append-only JSONL records of complexity-classifier turns —
 * the structured "consultation sheet" shared across the direct channel
 * (main.ts DirectStart), the engine channel (openclawRuntimeAdapter runTurn),
 * and app restarts. Consumers: cold-window tuning (null-rate stats), Step 4
 * rule-layer inheritance (read the latest record of the session), and
 * post-mortems ("why did this session upgrade tiers").
 *
 * Storage: userData/routing-ledger/ledger-YYYYMMDD.jsonl, daily rollup, 5MB
 * per-file split, keep the latest 10 slices. Write failures are silent — the
 * ledger must never block the routing hot path (same rule as the classifier:
 * worst case is "no record", not "broken turn").
 *
 * Privacy: user prompts are stored verbatim, local-only (userData), never
 * synced — decision ③, 2026-09-13. See docs/复杂度路由/分类台账设计.md.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DirectClassification } from './directCoworkClassify';

export type RoutingLedgerNullReason =
  | 'timeout'
  | 'parse-failed'
  | '503-auth'
  | 'thinking-tail'
  | 'prewarm-miss';

export type RoutingLedgerUpgrade = {
  ts: string;
  from: string;
  to: string;
  /** 'engine-route'/'direct-route' = judged upgrade (complex/reasoning);
   * 'null-fallback' = conservative upgrade on a null (timeout) verdict over
   * a long-task-shaped prompt (0913 §九) — stats must keep these separate.
   * 'vision' = the turn carried image attachments and was moved onto an
   * image-capable model regardless of the text verdict (2026-09-22); the
   * tier field still records the judged tier, so stats reading `via` alone
   * must not fold these into the judged-upgrade bucket.
   * 'long-task-shape' = the local deterministic shape rule
   * (isLongTaskShaped) overrode a NON-null verdict that said simple/medium
   * (2026-09-28). Kept separate from 'null-fallback' on purpose: that one
   * means "the classifier failed", this one means "the classifier answered
   * and was overruled" — two different defects to fix. */
  via: 'engine-route' | 'direct-route' | 'null-fallback' | 'vision' | 'long-task-shape';
};

export type RoutingLedgerEntry = {
  /** ISO timestamp of the classification call. */
  ts: string;
  sessionId: string;
  channel: 'direct' | 'engine';
  /** Engine lifecycle phase when the classify fired — the cold-window stats
   * key (first-message-in-cold-start is the §二#10 scenario). */
  enginePhase: string;
  input: {
    /** The classifier's actual input (last 2 user messages, assistant
     * stripped — manual §4.2). Verbatim per decision ③. */
    recentUserMessages: string[];
  };
  result: { category: string; complexity: string } | null;
  nullReason: RoutingLedgerNullReason | null;
  /** Classifier model actually used. */
  model: string;
  tookMs: number;
  tier: 'strong' | 'default';
  pinned: boolean;
  /** Set when the Step 4 rule layer supplied the verdict (no model call
   * ran); stats exclude rule rows from latency quantiles.
   * 'short-anaphora-tier' = anaphora turn inheriting the latest row's
   * effective TIER (no non-null classification existed — 2026-09-16);
   * 'skill-forced' = retired 2026-09-17 (leader decision: skills/digital
   * employees are judged by the classifier via the session-environment
   * hint, no longer hard-forced to strong) — kept in the union so
   * historical rows keep deserializing. */
  ruleId?: 'greeting' | 'short-anaphora' | 'short-anaphora-tier' | 'skill-forced';
  /** Engine-channel rows from the 2026-09-13 null-retry era: the retry turn
   * granted after a first classify null. Kept for historical data only —
   * per-turn routing (0914 领导评审#4, no session pin) retired the
   * mechanism, new rows never set it. */
  nullRetry?: boolean;
  /** Session model-change history (latest first, capped at 5). */
  upgradeTrail?: RoutingLedgerUpgrade[];
};

const MAX_SLICE_BYTES = 5 * 1024 * 1024;
const KEEP_SLICES = 10;
const MAX_TRAIL = 5;

let ledgerDir: string | null = null;
let currentSlice: { file: string; handle: number } | null = null;

/** Cap an upgrade trail at MAX_TRAIL entries (latest first). */
export function capUpgradeTrail(trail: RoutingLedgerUpgrade[]): RoutingLedgerUpgrade[] {
  return trail.slice(0, MAX_TRAIL);
}

/**
 * Derive nullReason from the classification outcome. The classifier itself
 * stays a pure function (no ledger side effects); call sites reconstruct the
 * reason from the signals they already have: outcome timing vs the window,
 * and error markers in the (already-logged) diagnostics.
 */
export function classifyNullReason(
  classification: DirectClassification | null,
  tookMs: number,
  timeoutMs: number,
): RoutingLedgerNullReason | null {
  if (classification) return null;
  if (tookMs >= timeoutMs) return 'timeout';
  // Below the window but still null: the classifier's diagnostics saw bytes
  // arrive but no balanced JSON — the thinking-tail long-tail shape (§二#5).
  return 'thinking-tail';
}

/**
 * Initialize the ledger directory (userData/routing-ledger). Idempotent; safe
 * to call before app ready. Failure is remembered as a null dir — every
 * append then no-ops, routing never notices.
 */
export function initRoutingLedger(userDataPath: string): void {
  ledgerDir = path.join(userDataPath, 'routing-ledger');
}

/** Reset module state (tests). */
export function resetRoutingLedgerForTest(): void {
  closeRoutingLedger();
  ledgerDir = null;
}

/** Close the write side (app quit / tests). */
export function closeRoutingLedger(): void {
  if (currentSlice) {
    try { fs.closeSync(currentSlice.handle); } catch { /* already closed */ }
    currentSlice = null;
  }
}

function ensureDir(): string | null {
  if (!ledgerDir) return null;
  try {
    fs.mkdirSync(ledgerDir, { recursive: true });
    return ledgerDir;
  } catch {
    return null;
  }
}

function todaySliceFile(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `ledger-${now.getFullYear()}${mm}${dd}.jsonl`;
}

/** Keep only the newest KEEP_SLICES slices (incl. numbered splits). */
function pruneOldSlices(dir: string): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter(f => /^ledger-\d{8}(-\d+)?\.jsonl$/.test(f))
      .sort()
      .reverse();
    for (const file of files.slice(KEEP_SLICES)) {
      try { fs.unlinkSync(path.join(dir, file)); } catch { /* keep going */ }
    }
  } catch { /* listing failed — pruning is best-effort */ }
}

function sliceSizeBytes(dir: string, file: string): number {
  try {
    return fs.statSync(path.join(dir, file)).size;
  } catch {
    return 0;
  }
}

function openSlice(dir: string, file: string): number | null {
  try {
    return fs.openSync(path.join(dir, file), 'a');
  } catch {
    return null;
  }
}

/**
 * Append one ledger entry. Fire-and-forget: any write error is silently
 * dropped. Returns true if the line landed (interface symmetry with the
 * design doc §3 — callers ignore it).
 */
export function appendRoutingLedgerEntry(entry: RoutingLedgerEntry): boolean {
  const dir = ensureDir();
  if (!dir) return false;

  const baseFile = todaySliceFile();
  // Rotate when the date changes or the current slice exceeds 5MB: numbered
  // suffix keeps one logical day readable across splits.
  let file = baseFile;
  if (currentSlice && currentSlice.file !== file) {
    // Date rollover: close the old slice before picking today's.
    try { fs.closeSync(currentSlice.handle); } catch { /* ignore */ }
    currentSlice = null;
  }
  if (sliceSizeBytes(dir, file) >= MAX_SLICE_BYTES) {
    let seq = 1;
    while (sliceSizeBytes(dir, `ledger-${baseFileStem(file)}-${seq}.jsonl`) >= MAX_SLICE_BYTES) {
      seq += 1;
    }
    file = `ledger-${baseFileStem(file)}-${seq}.jsonl`;
  }

  if (!currentSlice || currentSlice.file !== file) {
    const opened = openSlice(dir, file);
    if (opened === null) return false;
    if (currentSlice) {
      try { fs.closeSync(currentSlice.handle); } catch { /* ignore */ }
    }
    currentSlice = { file, handle: opened };
    pruneOldSlices(dir);
  }

  try {
    fs.writeSync(currentSlice.handle, `${JSON.stringify(entry)}\n`);
    return true;
  } catch {
    return false;
  }
}

function baseFileStem(file: string): string {
  return file.replace(/^ledger-/, '').replace(/\.jsonl$/, '');
}

/**
 * Read the most recent entries for a session (Step 4 rule-layer inheritance
 * and post-mortems). Scans slices newest-first, at most `limit` entries back.
 * Read failures return an empty array — callers treat "no record" as "no
 * inheritance", never an error.
 */
export function readRecentRoutingLedgerBySession(
  sessionId: string,
  limit = 1,
): RoutingLedgerEntry[] {
  const dir = ensureDir();
  if (!dir) return [];
  let files: string[] = [];
  try {
    files = fs
      .readdirSync(dir)
      .filter(f => /^ledger-\d{8}(-\d+)?\.jsonl$/.test(f))
      .sort()
      .reverse();
  } catch {
    return [];
  }
  const out: RoutingLedgerEntry[] = [];
  for (const file of files) {
    if (out.length >= limit) break;
    let text = '';
    try {
      text = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch {
      continue;
    }
    // Lines are appended chronologically — scan backwards for recency.
    const lines = text.split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
      try {
        const entry = JSON.parse(lines[i]) as RoutingLedgerEntry;
        if (entry.sessionId === sessionId) out.push(entry);
      } catch {
        // torn/unknown line — skip
      }
    }
  }
  return out;
}

/**
 * The session's latest verdict for Step 4 anaphora inheritance (2026-09-16):
 * `classification` walks back for the latest NON-NULL result — a null verdict
 * is an absence, not a verdict; a timeout on the last turn must not erase the
 * class the session was already known to have. `tier` is the LATEST row's
 * effective tier, null-fallback upgrades included: 0916 live incident — a
 * long task upgraded via nullFallback→strong, then the「继续」turn found no
 * non-null classification to inherit and fell back to flash, rerunning the
 * long task on the baseline. Tier inheritance closes that hole: continue
 * turns keep the tier the task already ran. No record → classification null
 * / tier null (caller falls to the model).
 */
export function readLastRoutingVerdictBySession(
  sessionId: string,
): {
  classification: { category: string; complexity: string } | null;
  tier: 'strong' | 'default' | null;
} {
  const entries = readRecentRoutingLedgerBySession(sessionId, 5);
  let classification: { category: string; complexity: string } | null = null;
  for (const entry of entries) {
    if (entry.result) {
      classification = entry.result;
      break;
    }
  }
  return { classification, tier: entries[0]?.tier ?? null };
}
