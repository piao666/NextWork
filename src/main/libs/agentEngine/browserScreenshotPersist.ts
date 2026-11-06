/**
 * Browser screenshot persistence (adapter-side copy, no vendor patch).
 *
 * Live defect (P3 run, 2026-11-03, evidence: run/p3/raw2/outcome2.md): the
 * bundled browser tool's `action=screenshot` accepted the model's `path`
 * argument but ignored it — the PNG only ever appeared in the OpenClaw media
 * store (`state\media\outbound\<id>.png`). The model then had to burn an
 * `exec Copy-Item` call per screenshot to move it into the requested artifact
 * path, and one of those hand-copies moved JPEG bytes into a `.png` name
 * (B08/T2). Product fix: when a browser `screenshot` tool result comes back,
 * copy the produced image to the path the model actually asked for.
 *
 * Why here instead of an OpenClaw patch: the ignored `path` argument is inside
 * the pinned runtime's browser tool (vendor/openclaw-runtime), but the product
 * only needs the resulting media file at a model-chosen location. The adapter
 * already receives every browser tool event (`phase=start/update/result`) and
 * is the integration boundary AGENTS.md tells us to prefer. A small
 * self-contained copy step keeps the pinned runtime untouched, is trivially
 * reversible, and cannot break screenshot capture itself — every failure path
 * returns `{ copied: false, error }` instead of throwing.
 *
 * Input shapes this module must survive (turn records are frequently stringified):
 *   - tool event args: `{ action: 'screenshot', path: 'E:\\...\\out.png', ... }`
 *     or the `tool_call` wrapper `{ id: 'browser', args: { action, path } }`
 *   - tool event result: `{ content: [...], details: { ok, path, targetId, url } }`
 *     where `details.path` is the media file the runtime wrote; a vision-model
 *     failure additionally leaves `[Screenshot saved to "<outbound path>"]`
 *     inside a text block (this is how the model found the outbound copies in P3)
 *   - both sides stringified as JSON, e.g. `"{\"action\":\"screenshot\",...}"`
 *
 * The requested file name, directory, and extension are used verbatim; the copy
 * only happens when the requested path and the media path differ after
 * normalization. No new dependencies.
 */

import * as fs from 'node:fs/promises';
import path from 'node:path';

/** Tool names the adapter emits for a browser call (`data.name`). */
const BROWSER_TOOL_NAMES = new Set(['browser', 'tool_call']);

/** Result fields that may carry the produced media file. */
const MEDIA_PATH_KEYS = ['path', 'savedPath', 'file'] as const;

/** Result keys worth descending into for the media path. */
const RESULT_NESTED_KEYS = ['content', 'result', 'output', 'text'] as const;

/** Recursion guard for stringified / nested tool payloads. */
const LOOKUP_MAX_DEPTH = 6;

/** Guard for unwrapping `{ id, args: { ... } }` turn-record shapes. */
const ARGS_UNWRAP_MAX_DEPTH = 3;

/**
 * The browser screenshot tool appends this hint to its result text. It points
 * at the sanitized `state\media\outbound` copy the runtime staged for sharing —
 * the only media path observable to the model when the vision call fails.
 * The path is JSON-quoted (`"E:\\state\\...png"`) inside the sentence, so the
 * capture group keeps it JSON-escaped for `JSON.parse`.
 */
const SCREENSHOT_SHARE_HINT_PATTERN = /\[Screenshot saved to ("(?:[^"\\]|\\.)*")/;

const WINDOWS_DRIVE_PATH_PATTERN = /^[a-zA-Z]:[\\/]/;
const WINDOWS_UNC_PATH_PATTERN = /^\\\\[^\\]/;
const POSIX_ABSOLUTE_PATH_PATTERN = /^\//;

const JSON_PARSE_FAILED = Symbol('browser-screenshot-json-parse-failed');

/** Reasons a tool event is not persisted; stable discriminants for logs/tests. */
export const BrowserScreenshotSkipReason = {
  ToolNotBrowser: 'tool-not-browser',
  ActionNotScreenshot: 'action-not-screenshot',
  ArgsUnparsable: 'args-unparsable',
  RequestedPathMissing: 'requested-path-missing',
  RequestedPathNotAbsolute: 'requested-path-not-absolute',
  ResultUnparsable: 'result-unparsable',
  MediaPathMissing: 'media-path-missing',
  MediaPathNotAbsolute: 'media-path-not-absolute',
} as const;

export type BrowserScreenshotSkipReasonCode =
  (typeof BrowserScreenshotSkipReason)[keyof typeof BrowserScreenshotSkipReason];

/** Reasons a resolved target was not copied, in addition to the skip reasons. */
export const BrowserScreenshotPersistReason = {
  NotPersistable: 'not-persistable',
  AlreadyAtTarget: 'already-at-target',
} as const;

export type BrowserScreenshotPersistReasonCode =
  (typeof BrowserScreenshotPersistReason)[keyof typeof BrowserScreenshotPersistReason];

export type BrowserScreenshotResolveReason =
  | BrowserScreenshotSkipReasonCode
  | BrowserScreenshotPersistReasonCode;

/** What the resolver learned about one browser screenshot tool event. */
export type BrowserScreenshotTarget = {
  shouldPersist: boolean;
  /** Model-requested path (`args.path` or `args.file_path`), verbatim. */
  requestedPath?: string;
  /** Media file the browser tool actually produced. */
  mediaPath?: string;
  reason?: BrowserScreenshotResolveReason;
};

/** Filesystem seams, injected in tests; defaults are `node:fs/promises`. */
export type BrowserScreenshotFileSystem = {
  copyFile: (sourcePath: string, targetPath: string) => Promise<void>;
  mkdir: (directoryPath: string, options: { recursive: true }) => Promise<unknown>;
  stat: (filePath: string) => Promise<{ size: number }>;
};

export type BrowserScreenshotPersistResult = {
  copied: boolean;
  /** Requested path when known, otherwise the media path, otherwise ''. */
  path: string;
  /** Size of the written file in bytes (successful copies only). */
  bytes?: number;
  /** True when the requested path already existed and was replaced. */
  overwrote?: boolean;
  reason?: BrowserScreenshotResolveReason;
  /** Present on failure; the copy never throws. */
  error?: string;
};

const defaultFileSystem: BrowserScreenshotFileSystem = {
  copyFile: (sourcePath, targetPath) => fs.copyFile(sourcePath, targetPath),
  mkdir: (directoryPath, options) => fs.mkdir(directoryPath, options),
  stat: filePath => fs.stat(filePath),
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const readTrimmedString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
);

const toErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'browser screenshot persist failed';
};

const tryParseJson = (text: string): unknown | typeof JSON_PARSE_FAILED => {
  try {
    return JSON.parse(text);
  } catch {
    return JSON_PARSE_FAILED;
  }
};

const isAbsolutePathLike = (candidate: string): boolean => (
  WINDOWS_DRIVE_PATH_PATTERN.test(candidate)
  || WINDOWS_UNC_PATH_PATTERN.test(candidate)
  || POSIX_ABSOLUTE_PATH_PATTERN.test(candidate)
);

const isWindowsPathLike = (candidate: string): boolean => (
  WINDOWS_DRIVE_PATH_PATTERN.test(candidate) || WINDOWS_UNC_PATH_PATTERN.test(candidate)
);

/**
 * Comparison key for "is the media already at the requested path?".
 *
 * Host-independent on purpose: tool payloads carry `E:\...` even when a unit
 * test runs on Linux, so Windows-shaped paths are normalized with
 * `path.win32` (case-insensitively, matching Windows semantics) and everything
 * else with `path.posix`.
 */
const normalizePathKey = (candidate: string): string => {
  const trimmed = candidate.trim();
  if (isWindowsPathLike(trimmed)) {
    const normalized = path.win32.normalize(trimmed.replace(/\//g, '\\')).replace(/\\+$/, '');
    return normalized.toLowerCase();
  }
  const normalized = path.posix.normalize(trimmed).replace(/\/+$/, '');
  if (!normalized) return '/';
  return process.platform === 'linux' ? normalized : normalized.toLowerCase();
};

const directoryOfPath = (candidate: string): string => (
  isWindowsPathLike(candidate)
    ? path.win32.dirname(candidate.replace(/\//g, '\\'))
    : path.posix.dirname(candidate)
);

/** Extract the staged media path from `[Screenshot saved to "<path>"]`. */
const extractShareHintPath = (text: string): string | undefined => {
  const match = SCREENSHOT_SHARE_HINT_PATTERN.exec(text);
  if (!match) return undefined;
  const quoted = match[1];
  const parsed = tryParseJson(quoted);
  if (parsed !== JSON_PARSE_FAILED) {
    const asString = readTrimmedString(parsed);
    if (asString) return asString;
  }
  const unquoted = quoted.slice(1, -1).replace(/\\\\/g, '\\').trim();
  return unquoted || undefined;
};

type MediaPathLookup = { mediaPath?: string; unparsable: boolean };

/**
 * Walk a tool result (possibly stringified, possibly wrapped in
 * `{ content, details }`) for the produced media file.
 *
 * `unparsable` is only true for a string payload that is neither JSON nor a
 * recognizable screenshot hint — i.e. "cannot interpret this result at all".
 */
const lookupMediaPath = (value: unknown, depth = 0): MediaPathLookup => {
  if (value === null || value === undefined || depth > LOOKUP_MAX_DEPTH) {
    return { unparsable: false };
  }
  if (typeof value === 'string') return lookupMediaPathFromText(value, depth);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = lookupMediaPath(item, depth + 1);
      if (found.mediaPath) return found;
    }
    return { unparsable: false };
  }
  if (!isRecord(value)) return { unparsable: false };
  // The tool event result is `{ content, details }`; `details` carries the
  // screenshot fields (`ok`, `path`, `targetId`, `url`).
  if (isRecord(value.details)) {
    const found = lookupMediaPath(value.details, depth + 1);
    if (found.mediaPath) return found;
  }
  for (const key of MEDIA_PATH_KEYS) {
    const mediaPath = readTrimmedString(value[key]);
    if (mediaPath) return { mediaPath, unparsable: false };
  }
  for (const key of RESULT_NESTED_KEYS) {
    if (value[key] === undefined) continue;
    const found = lookupMediaPath(value[key], depth + 1);
    if (found.mediaPath) return found;
  }
  return { unparsable: false };
};

const lookupMediaPathFromText = (text: string, depth: number): MediaPathLookup => {
  const trimmed = text.trim();
  if (!trimmed) return { unparsable: false };
  const parsed = tryParseJson(trimmed);
  if (parsed !== JSON_PARSE_FAILED) {
    const found = lookupMediaPath(parsed, depth + 1);
    if (found.mediaPath) return found;
  }
  const hinted = extractShareHintPath(trimmed);
  if (hinted) return { mediaPath: hinted, unparsable: false };
  return { unparsable: parsed === JSON_PARSE_FAILED };
};

type ResolvedArgs = { args: Record<string, unknown>; reason?: BrowserScreenshotSkipReasonCode };

/** Unwrap `{ id: 'browser', args: { action, path } }` turn-record shapes. */
const unwrapArgsRecord = (record: Record<string, unknown>): Record<string, unknown> => {
  let current = record;
  for (let depth = 0; depth < ARGS_UNWRAP_MAX_DEPTH; depth += 1) {
    if (typeof current.action === 'string') return current;
    if (!isRecord(current.args)) return current;
    current = current.args;
  }
  return current;
};

const readToolArgs = (args: unknown): ResolvedArgs => {
  if (args === null || args === undefined) return { args: {} };
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (!trimmed) return { args: {} };
    const parsed = tryParseJson(trimmed);
    if (parsed === JSON_PARSE_FAILED || !isRecord(parsed)) {
      return { args: {}, reason: BrowserScreenshotSkipReason.ArgsUnparsable };
    }
    return { args: unwrapArgsRecord(parsed) };
  }
  if (!isRecord(args)) return { args: {} };
  return { args: unwrapArgsRecord(args) };
};

/**
 * Decide whether one browser tool event should persist a screenshot, and where.
 *
 * Never throws: malformed/stringified payloads resolve to `shouldPersist:false`
 * with a stable `reason` instead.
 *
 * A relative requested path is rejected (`requested-path-not-absolute`) because
 * the correct base directory (session workspace) is adapter knowledge, not tool
 * payload; the adapter should resolve it to an absolute path first.
 */
export function resolveBrowserScreenshotTarget(
  toolName: string,
  args: unknown,
  result: unknown,
): BrowserScreenshotTarget {
  const normalizedToolName = typeof toolName === 'string' ? toolName.trim().toLowerCase() : '';
  if (!BROWSER_TOOL_NAMES.has(normalizedToolName)) {
    return { shouldPersist: false, reason: BrowserScreenshotSkipReason.ToolNotBrowser };
  }

  const resolvedArgs = readToolArgs(args);
  if (resolvedArgs.reason) return { shouldPersist: false, reason: resolvedArgs.reason };

  const action = readTrimmedString(resolvedArgs.args.action)?.toLowerCase();
  if (action !== 'screenshot') {
    return { shouldPersist: false, reason: BrowserScreenshotSkipReason.ActionNotScreenshot };
  }

  const requestedPath = readTrimmedString(resolvedArgs.args.path)
    ?? readTrimmedString(resolvedArgs.args.file_path);
  if (!requestedPath) {
    return { shouldPersist: false, reason: BrowserScreenshotSkipReason.RequestedPathMissing };
  }
  if (!isAbsolutePathLike(requestedPath)) {
    return {
      shouldPersist: false,
      requestedPath,
      reason: BrowserScreenshotSkipReason.RequestedPathNotAbsolute,
    };
  }

  const lookup = lookupMediaPath(result);
  if (!lookup.mediaPath) {
    return {
      shouldPersist: false,
      requestedPath,
      reason: lookup.unparsable
        ? BrowserScreenshotSkipReason.ResultUnparsable
        : BrowserScreenshotSkipReason.MediaPathMissing,
    };
  }
  if (!isAbsolutePathLike(lookup.mediaPath)) {
    return {
      shouldPersist: false,
      requestedPath,
      mediaPath: lookup.mediaPath,
      reason: BrowserScreenshotSkipReason.MediaPathNotAbsolute,
    };
  }

  return { shouldPersist: true, requestedPath, mediaPath: lookup.mediaPath };
}

const readExistingSize = async (
  fileSystem: BrowserScreenshotFileSystem,
  filePath: string,
): Promise<number | undefined> => {
  try {
    const info = await fileSystem.stat(filePath);
    return typeof info?.size === 'number' ? info.size : 0;
  } catch {
    return undefined;
  }
};

/**
 * Copy the produced screenshot to the model-requested path.
 *
 * - creates the target directory when missing;
 * - overwrites an existing target and reports `overwrote: true`;
 * - skips the copy when both paths already point at the same file;
 * - never throws — failures come back as `{ copied: false, error }`.
 *
 * The requested file name, directory, and extension are used exactly as the
 * model asked; this function never rewrites the extension.
 */
export async function persistBrowserScreenshot(
  target: BrowserScreenshotTarget,
  fileSystem: Partial<BrowserScreenshotFileSystem> = {},
): Promise<BrowserScreenshotPersistResult> {
  const requestedPath = readTrimmedString(target?.requestedPath);
  const mediaPath = readTrimmedString(target?.mediaPath);
  const knownPath = requestedPath ?? mediaPath ?? '';

  if (!target?.shouldPersist) {
    return {
      copied: false,
      path: knownPath,
      reason: target?.reason ?? BrowserScreenshotPersistReason.NotPersistable,
    };
  }
  if (!requestedPath || !mediaPath) {
    return {
      copied: false,
      path: knownPath,
      error: 'browser screenshot target is missing its requested or media path',
    };
  }
  if (!isAbsolutePathLike(requestedPath) || !isAbsolutePathLike(mediaPath)) {
    return {
      copied: false,
      path: requestedPath,
      error: `browser screenshot paths must be absolute (requested=${JSON.stringify(requestedPath)}, `
        + `media=${JSON.stringify(mediaPath)})`,
    };
  }
  if (normalizePathKey(requestedPath) === normalizePathKey(mediaPath)) {
    return {
      copied: false,
      path: requestedPath,
      reason: BrowserScreenshotPersistReason.AlreadyAtTarget,
    };
  }

  const ops: BrowserScreenshotFileSystem = { ...defaultFileSystem, ...fileSystem };
  try {
    const previousSize = await readExistingSize(ops, requestedPath);
    await ops.mkdir(directoryOfPath(requestedPath), { recursive: true });
    await ops.copyFile(mediaPath, requestedPath);
    const writtenSize = await readExistingSize(ops, requestedPath);
    return {
      copied: true,
      path: requestedPath,
      ...(writtenSize !== undefined ? { bytes: writtenSize } : {}),
      ...(previousSize !== undefined ? { overwrote: true } : {}),
    };
  } catch (error) {
    return {
      copied: false,
      path: requestedPath,
      error: toErrorMessage(error),
    };
  }
}
