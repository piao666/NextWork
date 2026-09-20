import { type ChildProcessWithoutNullStreams,spawn } from 'node:child_process';

export interface SandboxRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface SandboxRunOptions {
  timeoutMs: number;
}

const MAX_OUTPUT_CHARS = 65_536;
const RECEIPT_OUTPUT_LIMIT = 4_096;
const TIMEOUT_EXIT_CODE = 124;

const appendCapped = (current: string, chunk: Buffer): string => {
  if (current.length >= MAX_OUTPUT_CHARS) return current;
  return (current + chunk.toString('utf8')).slice(0, MAX_OUTPUT_CHARS);
};

const killProcessTree = (child: ChildProcessWithoutNullStreams): void => {
  if (child.pid === undefined) {
    child.kill();
    return;
  }
  if (process.platform === 'win32') {
    // taskkill /T kills the whole tree so grandchildren spawned by the script
    // do not outlive the timeout; plain child.kill() only stops the shell.
    const killer = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.on('error', () => child.kill());
  } else {
    child.kill('SIGKILL');
  }
};

/**
 * Runs the script body in an isolated child process. The process is never the
 * Electron main process itself (no eval / no vm), and Windows output is forced
 * to UTF-8 so the receipt does not capture GBK mojibake.
 *
 * The timeout path resolves (never rejects) with exitCode 124 so every outcome
 * flows through the same receipt shape.
 */
export const runInSandbox = (
  scriptBody: string,
  opts: SandboxRunOptions,
): Promise<SandboxRunResult> => {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const winScript = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${scriptBody}`;
    const child = isWin
      ? (spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', winScript], {
          windowsHide: true,
        }) as ChildProcessWithoutNullStreams)
      : (spawn('bash', ['-c', scriptBody]) as ChildProcessWithoutNullStreams);

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: timedOut ? TIMEOUT_EXIT_CODE : exitCode,
        stdout: stdout.slice(0, RECEIPT_OUTPUT_LIMIT),
        stderr: timedOut ? `TIMEOUT after ${opts.timeoutMs}ms` : stderr.slice(0, RECEIPT_OUTPUT_LIMIT),
        timedOut,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, opts.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendCapped(stdout, chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendCapped(stderr, chunk);
    });
    child.on('close', (code) => finish(code ?? -1));
    child.on('error', (err) => {
      stderr = appendCapped(stderr, Buffer.from(err.message));
      finish(-1);
    });
  });
};
