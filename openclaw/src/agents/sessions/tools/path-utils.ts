/**
 * Session tool path normalization helpers.
 *
 * Expands user/file URL inputs and resolves read/write paths against the active cwd with macOS filename variants.
 */
import { basename, dirname, isAbsolute, join, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expandHomePrefix, resolveOsHomeDir } from "../../../infra/home-dir.js";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const NARROW_NO_BREAK_SPACE = "\u202F";
function normalizeUnicodeSpaces(str: string): string {
  return str.replace(UNICODE_SPACES, " ");
}

function tryMacOSScreenshotPath(filePath: string): string {
  return filePath.replace(/ (?=(?:AM|PM)(?:\b|\.))/gi, NARROW_NO_BREAK_SPACE);
}

function normalizeAtPrefix(filePath: string): string {
  return filePath.startsWith("@") ? filePath.slice(1) : filePath;
}

/** Expand OS-home syntax without treating a POSIX backslash as a separator. */
export function expandOsHomePrefix(filePath: string): string {
  const isHomePath =
    filePath === "~" ||
    filePath.startsWith("~/") ||
    (process.platform === "win32" && filePath.startsWith("~\\"));
  if (!isHomePath) {
    return filePath;
  }
  const home = resolveOsHomeDir();
  return home ? expandHomePrefix(filePath, { home }) : filePath;
}

function expandPath(filePath: string): string {
  const normalized = normalizeAtPrefix(filePath);
  if (normalized.startsWith("file://")) {
    try {
      return fileURLToPath(normalized);
    } catch {
      return normalized;
    }
  }
  return expandOsHomePrefix(normalized);
}

/**
 * Resolve a path relative to the given cwd WITHOUT the LobsterAI legacy-home
 * redirect. Exported for callers that need to detect whether resolveToCwd
 * redirected (the write tool reports the redirected path only then).
 */
export function resolveToCwdLiteral(filePath: string, cwd: string): string {
  const expanded = expandPath(filePath);
  return isAbsolute(expanded) ? expanded : resolvePath(cwd, expanded);
}

/**
 * Resolve a path relative to the given cwd.
 * Handles ~ expansion and absolute paths.
 */
export function resolveToCwd(filePath: string, cwd: string): string {
  return redirectLegacyHomePath(resolveToCwdLiteral(filePath, cwd));
}

/**
 * LobsterAI: rewrite absolute paths that fall inside the retired legacy
 * engine home into the live engine home.
 *
 * The desktop app gives each runtime generation its own home
 * (`OPENCLAW_HOME=<userData>/openclaw-8.1`) and adopts the 6.1-era shared
 * dir (`<userData>/openclaw`) once at startup (openclawLegacyHomeAdoption).
 * Long-lived IM sessions keep tool-call history from before that switch, and
 * models copy those absolute paths verbatim — `write memory/2026-11-09.md`
 * became `/…/NextWorkTest/openclaw/state/workspace-main/memory/2026-11-09.md`
 * in the 2026-11-10 field diagnosis. The write tool's recursive mkdir then
 * silently revives the dead tree while every reader (cron workspace-memory
 * injection, skills, state) reads the live one: the daily note landed in the
 * dead tree, the cron weekly draft could not see it, and the weekly report
 * shipped the previous week. Redirecting here covers every session file tool
 * that resolves through resolveToCwd (read, write, edit, find, grep, ls) and
 * keeps reads and writes on the same tree.
 *
 * Only the desktop app sets OPENCLAW_HOME to a versioned home; when unset
 * (upstream CLI usage) this is a pass-through. A custom base dir that already
 * points at the legacy name is likewise a pass-through.
 */
export function redirectLegacyHomePath(
  absolutePath: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const home = env.OPENCLAW_HOME;
  if (!home || !isAbsolute(home)) {
    return absolutePath;
  }
  const live = resolvePath(home);
  const legacy = resolvePath(dirname(live), "openclaw");
  if (legacy === live || !isAbsolute(absolutePath)) {
    return absolutePath;
  }
  // Prefix compare is equality on `legacy + sep`, so the live home itself
  // (`openclaw-8.1`) never matches (its next separator position differs) and
  // the matched length is exact for the suffix slice below.
  const prefix = legacy + sep;
  const target = resolvePath(absolutePath);
  const candidate = target.slice(0, prefix.length);
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const matchesPrefix = caseInsensitive
    ? candidate.toLowerCase() === prefix.toLowerCase()
    : candidate === prefix;
  if (!matchesPrefix) {
    return absolutePath;
  }
  return join(live, target.slice(prefix.length));
}

function collectReadPathVariants(filePath: string, includeNfd: boolean): string[] {
  const variants = new Set<string>();
  const fileName = basename(filePath);
  const parentPrefix = filePath.slice(0, filePath.length - fileName.length);
  // The caller may already have authorized the parent directory. Only vary the
  // basename so a fallback cannot escape that validated boundary.
  const asciiSpace = normalizeUnicodeSpaces(fileName);
  for (const spaced of [asciiSpace, tryMacOSScreenshotPath(asciiSpace)]) {
    const straightQuotes = spaced.replace(/[\u2018\u2019]/g, "'");
    const curlyQuotes = spaced.replace(/['\u2018]/g, "\u2019");
    for (const quoted of [straightQuotes, curlyQuotes]) {
      variants.add(`${parentPrefix}${quoted.normalize("NFC")}`);
      // macOS filesystems resolve NFC/NFD spellings to the same entry; probing both
      // makes one file look ambiguous. Other platforms can store both distinctly.
      if (includeNfd) {
        variants.add(`${parentPrefix}${quoted.normalize("NFD")}`);
      }
    }
  }
  variants.delete(filePath);
  return [...variants];
}

/** Equivalent filename spellings worth probing after an exact read path misses. */
export function getReadPathVariants(filePath: string): string[] {
  return collectReadPathVariants(filePath, process.platform !== "darwin");
}

/** Every spelling an exact read or its fallback probes can accept. */
export function getReadQueuePaths(filePath: string): string[] {
  return [filePath, ...collectReadPathVariants(filePath, true)];
}
