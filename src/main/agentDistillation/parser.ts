import { type ChildProcess, fork, type ForkOptions } from 'node:child_process';
import path from 'node:path';

import { DistillationErrorCode, DistillationLimits, type ParsedDocument } from '../../shared/agentDistillation/contracts';
import { checkCancelled, DistillationError } from './errors';
import {
  type ParserErrorDetails, parserErrorDetails, ParserFailure, parserLogContext, ParserPhase, type ParserWorkerMessage,
} from './parserDiagnostics';

export function parseInWorker(filePath: string, signal: AbortSignal): Promise<ParsedDocument> {
  checkCancelled(signal);
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const workerPath = path.join(__dirname, 'parserWorker.js');
    const context = { ...parserLogContext(filePath, workerPath), isolation: 'process' };
    let phase: ParserPhase = ParserPhase.Start;
    let worker: ChildProcess;
    const logFailure = (reason: ParserFailure, error: unknown, diagnostic?: ParserErrorDetails,
      exitCode?: number | null, exitSignal?: NodeJS.Signals | null): void => {
      try {
        console.error('[DistillationParser] Failed', { ...context, phase, reason,
          elapsedMs: Date.now() - startedAt, processId: worker?.pid, exitCode, exitSignal }, diagnostic ?? parserErrorDetails(error));
      } catch { return; }
    };
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    delete env.ELECTRON_NO_ASAR;
    try {
      const options: ForkOptions & { windowsHide: boolean } = {
        execPath: process.execPath,
        execArgv: ['--max-old-space-size=256', '--stack-size=8192'],
        env, serialization: 'advanced', windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      };
      worker = fork(workerPath, [filePath], options);
    } catch (error) {
      logFailure(ParserFailure.Start, error);
      reject(new DistillationError(DistillationErrorCode.ParseFailed));
      return;
    }
    let settled = false;
    let outcome: { error?: DistillationError; result?: ParsedDocument } | undefined;
    const finish = (error?: DistillationError, result?: ParsedDocument, stopProcess = true): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (stopProcess && worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
      if (error) reject(error); else resolve(result!);
    };
    const abort = () => finish(new DistillationError(DistillationErrorCode.Cancelled));
    const timer = setTimeout(() => {
      const error = new DistillationError(DistillationErrorCode.Timeout);
      logFailure(ParserFailure.Timeout, error);
      finish(error);
    }, DistillationLimits.ParserTimeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    worker.on('message', (message: ParserWorkerMessage) => {
      if (settled) return;
      if (!message || typeof message !== 'object' || outcome) {
        const error = new DistillationError(DistillationErrorCode.ParseFailed);
        logFailure(ParserFailure.Message, error);
        finish(error);
      } else if ('phase' in message && Object.values(ParserPhase).includes(message.phase)) {
        phase = message.phase;
      } else if ('errorCode' in message && Object.values(DistillationErrorCode).includes(message.errorCode)) {
        const error = new DistillationError(message.errorCode);
        logFailure(ParserFailure.Document, error, message.diagnostic);
        outcome = { error };
      } else if ('result' in message && message.result && Array.isArray(message.result.blocks)) {
        outcome = { result: message.result };
      } else {
        const error = new DistillationError(DistillationErrorCode.ParseFailed);
        logFailure(ParserFailure.Message, error);
        finish(error);
      }
    });
    worker.once('error', error => {
      if (settled) return;
      logFailure(ParserFailure.Runtime, error);
      finish(new DistillationError(DistillationErrorCode.ParseFailed));
    });
    worker.once('close', (exitCode, exitSignal) => {
      if (settled) return;
      if (exitCode !== 0 || exitSignal || !outcome) {
        const error = new DistillationError(DistillationErrorCode.ParseFailed);
        logFailure(ParserFailure.Exit, error, undefined, exitCode, exitSignal);
        finish(error, undefined, false);
        return;
      }
      finish(outcome.error, outcome.result, false);
      if (outcome.result) {
        try {
          console.debug('[DistillationParser] Completed', { ...context, phase, elapsedMs: Date.now() - startedAt,
            processId: worker.pid, blockCount: outcome.result.blocks.length, image: Boolean(outcome.result.image) });
        } catch { return; }
      }
    });
    if (signal.aborted) abort();
  });
}
