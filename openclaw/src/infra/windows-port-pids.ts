// Resolves Windows process identity and listening-port ownership.
import { spawnSync } from "node:child_process";
import { parseStrictPositiveInteger } from "@openclaw/normalization-core/number-coercion";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { parseCmdScriptCommandLine } from "../daemon/cmd-argv.js";
import { parseWindowsNetstatListeners } from "./ports-netstat.js";
import {
  getWindowsPowerShellExePath,
  getWindowsSystem32ExePath,
  getWindowsWmicExePath,
} from "./windows-install-roots.js";

const DEFAULT_TIMEOUT_MS = 5_000;

export type WindowsListeningPidsResult =
  | { ok: true; pids: number[] }
  | { ok: false; permanent: boolean };

export type WindowsProcessArgsResult =
  | { ok: true; args: string[] | null }
  | { ok: false; permanent: boolean };

// ---------------------------------------------------------------------------
// Windows listening-PID discovery (PowerShell → netstat fallback)
// ---------------------------------------------------------------------------

function readListeningPidsViaPowerShell(port: number, timeoutMs: number): number[] | null {
  const ps = spawnSync(
    getWindowsPowerShellExePath(),
    [
      "-NoProfile",
      "-Command",
      `(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess)`,
    ],
    {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
    },
  );
  if (ps.error || ps.status !== 0) {
    return null;
  }
  return ps.stdout.split(/\r?\n/).flatMap((line) => parseStrictPositiveInteger(line.trim()) ?? []);
}

function parseListeningPidsFromNetstat(stdout: string, port: number): number[] {
  return [...new Set(parseWindowsNetstatListeners(stdout, port).map((listener) => listener.pid))];
}

export function readWindowsListeningPidsOnPortSync(
  port: number,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): number[] {
  const result = readWindowsListeningPidsResultSync(port, timeoutMs);
  return result.ok ? result.pids : [];
}

export function readWindowsListeningPidsResultSync(
  port: number,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): WindowsListeningPidsResult {
  const powershellPids = readListeningPidsViaPowerShell(port, timeoutMs);
  if (powershellPids != null) {
    return { ok: true, pids: powershellPids };
  }
  const netstat = spawnSync(getWindowsSystem32ExePath("netstat.exe"), ["-ano"], {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (netstat.error) {
    const code = (netstat.error as NodeJS.ErrnoException).code;
    return { ok: false, permanent: code === "ENOENT" || code === "EACCES" || code === "EPERM" };
  }
  if (netstat.status !== 0) {
    return { ok: false, permanent: false };
  }
  return { ok: true, pids: parseListeningPidsFromNetstat(netstat.stdout, port) };
}

// ---------------------------------------------------------------------------
// Windows process identity reading (PowerShell → WMIC fallback)
// ---------------------------------------------------------------------------

function decodeWindowsProcessOutput(output: Buffer | string): string {
  if (!Buffer.isBuffer(output)) {
    return output;
  }
  return output.length >= 2 && output[0] === 0xff && output[1] === 0xfe
    ? output.toString("utf16le")
    : output.toString("utf8");
}

function extractWindowsCommandLine(raw: Buffer | string): string | null {
  const lines = normalizeStringEntries(decodeWindowsProcessOutput(raw).split(/\r?\n/));
  for (const line of lines) {
    if (!normalizeLowercaseStringOrEmpty(line).startsWith("commandline=")) {
      continue;
    }
    const value = line.slice("commandline=".length).trim();
    return value || null;
  }
  return lines.find((line) => normalizeLowercaseStringOrEmpty(line) !== "commandline") ?? null;
}

function parseWindowsProcessStartTime(raw: Buffer | string): number | null {
  const lines = normalizeStringEntries(decodeWindowsProcessOutput(raw).split(/\r?\n/));
  const value =
    lines
      .find((line) => normalizeLowercaseStringOrEmpty(line).startsWith("creationdate="))
      ?.slice("creationdate=".length)
      .trim() ??
    lines.find((line) => normalizeLowercaseStringOrEmpty(line) !== "creationdate") ??
    "";
  const parsedIso = Date.parse(value);
  if (Number.isFinite(parsedIso)) {
    return parsedIso;
  }
  const dmtf = value.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-])(\d{3})$/);
  if (!dmtf) {
    return null;
  }
  const [, year, month, day, hour, minute, second, microseconds, offsetSign, offset] = dmtf;
  const localTimeMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    Math.floor(Number(microseconds) / 1000),
  );
  const offsetMs = Number(offset) * 60_000 * (offsetSign === "+" ? 1 : -1);
  return localTimeMs - offsetMs;
}

/**
 * Self-pid cache for process start time. The OS creation time of a live pid is
 * constant for the process lifetime, and gateway lock payload construction
 * reads it for process.pid once per lock file (state + config), each a
 * synchronous PowerShell spawn (~1.7-2.2s on Windows). Caching the self-pid
 * result collapses the second read to a Map hit. Foreign pids are never
 * cached: a recycled pid would resolve stale owner checks to "alive".
 * Mirrors the bundle-level hot patch (scripts/tmp-stcache-patch.cjs).
 */
const selfProcessStartTimeCache = new Map<number, number>();

function rememberSelfProcessStartTime(pid: number, startTime: number): void {
  if (pid === process.pid) {
    selfProcessStartTimeCache.set(pid, startTime);
  }
}

/** Read a stable Windows process creation time for lock-owner identity checks. */
export function readWindowsProcessStartTimeSync(
  pid: number,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): number | null {
  // NextWorkDev short-circuit: the PowerShell Get-CimInstance query takes
  // 1.3-2.2s on our Windows fleet while callers cap it at
  // CMDLINE_EXEC_TIMEOUT_MS = 1000ms — every call ETIMEDOUTs and returns null,
  // so lock payloads never carried a startTime in the first place. Skipping
  // the doomed spawn is behavior-identical (owner checks fall back to the
  // cmdline identity chain) and saves ~1s per payload build. Opt back in with
  // OPENCLAW_KEEP_WIN_STARTTIME=1. Mirrors the bundle-level hot patch
  // (gateway-bundle.mjs hXo entry, deployed via direct Edit).
  if (process.env.OPENCLAW_KEEP_WIN_STARTTIME !== "1") {
    return null;
  }
  if (pid === process.pid && selfProcessStartTimeCache.has(pid)) {
    return selfProcessStartTimeCache.get(pid) ?? null;
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  const powershell = spawnSync(
    getWindowsPowerShellExePath(),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$process = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction Stop; [Console]::Out.Write($process.CreationDate.ToUniversalTime().ToString("o"))`,
    ],
    {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
    },
  );
  if (!powershell.error && powershell.status === 0) {
    const startTime = parseWindowsProcessStartTime(powershell.stdout);
    if (startTime !== null) {
      rememberSelfProcessStartTime(pid, startTime);
      return startTime;
    }
  }
  const wmic = spawnSync(
    getWindowsWmicExePath(),
    ["process", "where", `ProcessId=${pid}`, "get", "CreationDate", "/value"],
    {
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  if (!wmic.error && wmic.status === 0) {
    const startTime = parseWindowsProcessStartTime(wmic.stdout);
    if (startTime !== null) {
      rememberSelfProcessStartTime(pid, startTime);
      return startTime;
    }
  }
  return null;
}

export function readWindowsProcessArgsSync(
  pid: number,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): string[] | null {
  const result = readWindowsProcessArgsResultSync(pid, timeoutMs);
  return result.ok ? result.args : null;
}

export function readWindowsProcessArgsResultSync(
  pid: number,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): WindowsProcessArgsResult {
  const powershell = spawnSync(
    getWindowsPowerShellExePath(),
    [
      "-NoProfile",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" | Select-Object -ExpandProperty CommandLine)`,
    ],
    {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
    },
  );
  if (!powershell.error && powershell.status === 0) {
    const command = powershell.stdout.trim();
    return { ok: true, args: command ? parseCmdScriptCommandLine(command) : null };
  }
  const wmic = spawnSync(
    getWindowsWmicExePath(),
    ["process", "where", `ProcessId=${pid}`, "get", "CommandLine", "/value"],
    {
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  if (!wmic.error && wmic.status === 0) {
    const command = extractWindowsCommandLine(wmic.stdout);
    return { ok: true, args: command ? parseCmdScriptCommandLine(command) : null };
  }
  const code = ((wmic.error ?? powershell.error) as NodeJS.ErrnoException | undefined)?.code;
  return { ok: false, permanent: code === "ENOENT" || code === "EACCES" || code === "EPERM" };
}
