import { type ChildProcess, execFileSync, spawn } from 'child_process';
import fs from 'fs';

interface OpenClawGatewaySpawnOptions {
  executablePath: string;
  entryPath: string;
  args: string[];
  execArgv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

const GATEWAY_STOP_GRACE_MS = 6_000;
const GATEWAY_STOP_FORCE_MS = 2_000;
// Windows kernel teardown and exit notification can outlast the short POSIX
// deadline. Keep waiting for confirmed exit before touching state or respawning.
const WINDOWS_GATEWAY_STOP_FORCE_MS = 30_000;
const WINDOWS_GATEWAY_EXIT_POLL_MS = 250;
const PROCESS_TREE_SCAN_TIMEOUT_MS = 2_000;
const PROCESS_QUERY_TIMEOUT_MS = 5_000;

/**
 * Every pid below `root`, deepest first. Unix only — on Windows the tree walk
 * happens inside `taskkill /T`.
 */
function collectDescendantPids(root: number): number[] {
  const out: number[] = [];
  const walk = (pid: number): void => {
    let children: number[];
    try {
      children = execFileSync('pgrep', ['-P', String(pid)], {
        encoding: 'utf8',
        timeout: PROCESS_TREE_SCAN_TIMEOUT_MS,
      })
        .split('\n')
        .map((line) => Number.parseInt(line.trim(), 10))
        .filter((value) => Number.isInteger(value) && value > 0);
    } catch {
      // `pgrep` exits 1 when the process has no children — the common case.
      return;
    }
    for (const child of children) {
      walk(child);
      out.push(child);
    }
  };
  walk(root);
  return out;
}

/**
 * How many processes `taskkill` reported terminating.
 *
 * The report is localised — Chinese Windows prints
 * "成功: 已终止 PID 12345 (属于 PID 67890 子进程) 的进程" — so match the tokens
 * that are not: the literal `PID` and the digits after it. Those are ASCII and
 * survive whatever code page the console is using, which is why this reads the
 * raw text instead of trying to parse the sentence.
 *
 * Each line names two pids — the process that was terminated, then its parent,
 * which is usually still alive. Only the first counts; taking both inflates the
 * report by the (living) parent of the outermost process, which the first
 * version of this did.
 */
function countTaskkillPids(output: string): number {
  const killed = new Set<number>();
  for (const line of output.split('\n')) {
    const match = /\bPID\s+(\d+)/i.exec(line);
    if (match) {
      killed.add(Number(match[1]));
    }
  }
  return killed.size;
}

/**
 * Terminate a process *and its descendants*.
 *
 * `child.kill()` reaches only the gateway itself. The gateway is a Node process
 * (spawnOpenClawGatewayProcess starts it with ELECTRON_RUN_AS_NODE) that spawns
 * children of its own — SQLite workers, plugins, whatever a skill shells out to.
 * On Windows SIGTERM is TerminateProcess, so the gateway never gets a chance to
 * reap them, and they outlive the app as orphans. Killing the tree is what
 * actually bounds the process count after quit.
 *
 * The count is returned so shutdown can report what it actually did. This call
 * is otherwise silent, which left "did the tree really go away?" unanswerable
 * from the logs — a real gap, since the process that motivated all of this was
 * spotted only by eye in a process list.
 */
export function killProcessTree(pid: number, signal: NodeJS.Signals): number {
  if (process.platform === 'win32') {
    // `/T` walks the child tree. Synchronous on purpose: callers reclaim state
    // (gateway lock files) that is only safe to touch once the process is
    // really gone, and there is no graceful signal to send first anyway — a
    // console-less child has nobody to translate Ctrl events, and Node maps
    // SIGTERM to TerminateProcess regardless.
    try {
      const output = execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        timeout: PROCESS_TREE_SCAN_TIMEOUT_MS,
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return countTaskkillPids(output);
    } catch {
      // Non-zero exit means it was already gone — the outcome we wanted.
      return 0;
    }
  }
  let killed = 0;
  // Deepest first, so no parent can re-spawn between two of our signals.
  for (const descendant of collectDescendantPids(pid)) {
    try {
      process.kill(descendant, signal);
      killed += 1;
    } catch {
      // Already gone.
    }
  }
  try {
    process.kill(pid, signal);
    killed += 1;
  } catch {
    // Already gone; the 'exit' listener settles the promise either way.
  }
  return killed;
}

/**
 * Windows PowerShell writes stdout in the OEM code page by default, which
 * turns any non-ASCII path into U+FFFD once Node decodes the pipe as UTF-8.
 * Every path this file reads back is a candidate for matching against a
 * runtime root, so a mojibake'd answer is not merely cosmetic: it makes the
 * check silently report "not ours" for every gateway under a CJK install
 * path. Force UTF-8 for the pipe, and drop the BOM PowerShell may then emit.
 */
const POWERSHELL_UTF8_PREAMBLE = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ';

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

/**
 * The command line of `pid`, or null when it cannot be read.
 *
 * Exists so a pid recorded in a gateway lock file can be *proven* to be our
 * gateway before we terminate it. Pid reuse is real — a force-kill frees the
 * number for whatever the OS hands it to next — and `process.kill(pid, 0)`
 * only proves that *something* is alive. Acting on liveness alone would
 * eventually kill a stranger, so callers must treat null as "unknown", never
 * as a match.
 *
 * Windows shells out to PowerShell (~0.5s). That cost is acceptable because
 * the only caller runs on the rare path where a live lock owner was found — a
 * clean shutdown removes its lock, so this never lands on the ordinary boot.
 */
export function readProcessCommandLine(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  try {
    if (process.platform === 'win32') {
      const raw = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `${POWERSHELL_UTF8_PREAMBLE}(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ],
        { encoding: 'utf8', timeout: PROCESS_QUERY_TIMEOUT_MS, windowsHide: true },
      );
      const trimmed = stripBom(raw).trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (process.platform === 'linux') {
      // /proc/<pid>/cmdline is NUL-separated by definition.
      const raw = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const trimmed = raw.split('\0').filter(Boolean).join(' ').trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    const raw = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: PROCESS_QUERY_TIMEOUT_MS,
    });
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    // Process gone, access denied, or no `ps`/`powershell` available.
    return null;
  }
}

/**
 * Whether `cmdline` is a gateway launched from one of `runtimePaths`.
 *
 * The spawned shape is `<node-runtime> <entry.js> gateway --bind loopback
 * --port N --token …`, where the entry is `<runtimeRoot>/gateway-launcher.cjs`
 * or `<runtimeRoot>/openclaw.mjs`. `runtimePaths` carries the runtime root in
 * both its configured and its resolved form, because the entry is reached
 * through a `current` symlink. Requiring the runtime path *and* the `gateway`
 * subcommand is what keeps this from matching an unrelated `node` process that
 * merely happens to live in the same tree — the check exists to make killing
 * safe, so a loose match would defeat its whole purpose.
 *
 * On Windows the path comparison is case-insensitive, matching the OS itself:
 * the same install shows up as `...\Nextwork\...` in one record and
 * `...\NextWork\...` in another (observed 2026-11-10 on a live user whose
 * backup file path and log path disagreed on the casing of the app directory),
 * and a case-sensitive `includes` rejected the orphan reclaim — the leftover
 * gateway from a previous run then blocked every restart attempt with
 * "gateway already running (pid …); lock timeout" until the five-attempt
 * circuit breaker gave up. Other platforms keep exact matching.
 *
 * This deliberately does not separate two installs of this app from each
 * other; the caller pairs it with a parent-process check, which is what tells
 * a sibling instance's live gateway apart from an orphan.
 */
export function isOwnGatewayCommandLine(
  cmdline: string,
  runtimePaths: string | readonly string[],
): boolean {
  const normalized = cmdline.replace(/\\/g, '/');
  const caseInsensitive = process.platform === 'win32';
  const candidates = typeof runtimePaths === 'string' ? [runtimePaths] : runtimePaths;
  const normalizeCandidate = (candidate: string): string => {
    const withForwardSlashes = candidate.replace(/\\/g, '/');
    return caseInsensitive ? withForwardSlashes.toLowerCase() : withForwardSlashes;
  };
  const haystack = caseInsensitive ? normalized.toLowerCase() : normalized;
  return (
    candidates.some((candidate) => haystack.includes(normalizeCandidate(candidate))) &&
    /\bgateway\b/.test(normalized)
  );
}

/**
 * Whether `pid` names a process that currently exists.
 *
 * Re-exported from `processLiveness`, which carries the Windows EPERM caveat
 * that used to strand stale gateway locks here: a pid that is already gone can
 * still raise EPERM, so "EPERM means alive" kept dead owners alive forever.
 */
export { isProcessAlive } from './processLiveness';

/**
 * The parent pid of `pid`, or null when it cannot be read.
 *
 * Paired with `isOwnGatewayCommandLine` this is what tells an orphan apart
 * from a gateway a *sibling* app instance is still supervising. Our gateway is
 * a direct child of the main process, so once that process is gone the
 * recorded pid has no living parent any more. A parent that is still alive
 * means somebody still owns the process and we must leave it alone — and
 * since this runs only for a lock we already cannot reclaim, paying for a
 * second PowerShell round trip on Windows is acceptable.
 *
 * Windows leaves a stale ParentProcessId behind for a dead parent instead of
 * reparenting; Unix reparents to init. Callers resolve both by testing
 * whether the returned pid is itself alive.
 */
export function readProcessParentPid(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  try {
    let raw: string;
    if (process.platform === 'win32') {
      raw = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `${POWERSHELL_UTF8_PREAMBLE}(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`,
        ],
        { encoding: 'utf8', timeout: PROCESS_QUERY_TIMEOUT_MS, windowsHide: true },
      );
    } else if (process.platform === 'linux') {
      // /proc/<pid>/stat is `pid (comm) state ppid …`; comm may itself contain
      // spaces and parentheses, so split after the last ')'.
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      raw = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] ?? '';
    } else {
      raw = execFileSync('ps', ['-p', String(pid), '-o', 'ppid='], {
        encoding: 'utf8',
        timeout: PROCESS_QUERY_TIMEOUT_MS,
      });
    }
    const value = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    // Process gone, access denied, or no way to query it on this platform.
    return null;
  }
}

/**
 * Whether the gateway process is positively gone.
 *
 * A signal exit has a null exitCode. A failed spawn has no PID and cannot own
 * gateway state; neither needs another termination request. On Windows the
 * kernel can finish tearing the process down before Electron delivers the exit
 * event, so probe liveness directly instead of trusting the cached status.
 */
function hasGatewayProcessExited(child: ChildProcess): boolean {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return true;
  if (process.platform === 'win32') {
    try {
      // Signal 0 only probes liveness; a reused PID conservatively keeps waiting.
      process.kill(child.pid, 0);
    } catch (error) {
      // Access denied and other query failures do not prove the process exited.
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
  }
  return false;
}

export function stopOpenClawGatewayProcess(child: ChildProcess): Promise<void> {
  if (hasGatewayProcessExited(child)) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    let exitPoll: ReturnType<typeof setInterval> | undefined;
    let lastError: Error | undefined;

    const cleanup = () => {
      clearTimeout(forceTimer);
      clearTimeout(exitTimer);
      clearInterval(exitPoll);
      child.removeListener('exit', onExit);
      child.removeListener('error', onError);
    };
    const onExit = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      lastError = error;
    };
    const sendSignal = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        const killed = killProcessTree(child.pid, signal);
        console.log(
          `[OpenClaw] gateway stop: ${signal} sent to the process tree of pid=${child.pid} (${killed} process(es) terminated)`,
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    };

    child.once('exit', onExit);
    child.on('error', onError);
    if (process.platform === 'win32') {
      exitPoll = setInterval(() => {
        if (hasGatewayProcessExited(child)) onExit();
      }, WINDOWS_GATEWAY_EXIT_POLL_MS);
    }
    forceTimer = setTimeout(() => {
      if (hasGatewayProcessExited(child)) { onExit(); return; }
      console.warn(`[OpenClaw] gateway shutdown exceeded ${GATEWAY_STOP_GRACE_MS}ms; sending SIGKILL to pid=${child.pid}`);
      exitTimer = setTimeout(() => {
        if (hasGatewayProcessExited(child)) { onExit(); return; }
        cleanup();
        reject(new Error(
          `OpenClaw gateway process ${child.pid} did not exit after SIGKILL.`
          + (lastError ? ` ${lastError.message}` : ''),
        ));
      }, process.platform === 'win32' ? WINDOWS_GATEWAY_STOP_FORCE_MS : GATEWAY_STOP_FORCE_MS);
      sendSignal('SIGKILL');
    }, GATEWAY_STOP_GRACE_MS);
    sendSignal('SIGTERM');
  });
}

export function spawnOpenClawGatewayProcess(options: OpenClawGatewaySpawnOptions): ChildProcess {
  // OpenClaw launches SQLite and other Node workers through process.execPath.
  // Start the gateway in Node mode so those children inherit it too. Setting
  // this flag on utilityProcess.fork instead breaks Chromium's utility args.
  return spawn(
    options.executablePath,
    [...options.execArgv, options.entryPath, ...options.args],
    {
      cwd: options.cwd,
      env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
}
