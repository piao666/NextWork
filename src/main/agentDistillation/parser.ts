import path from 'node:path';
import { Worker } from 'node:worker_threads';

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
    const context = parserLogContext(filePath, workerPath);
    let phase: ParserPhase = ParserPhase.Start;
    const logFailure = (reason: ParserFailure, error: unknown, diagnostic?: ParserErrorDetails, exitCode?: number): void => {
      try {
        console.error('[DistillationParser] Failed', { ...context, phase, reason,
          elapsedMs: Date.now() - startedAt, exitCode }, diagnostic ?? parserErrorDetails(error));
      } catch { return; }
    };
    let worker: Worker;
    try {
      worker = new Worker(workerPath, {
        workerData: filePath, resourceLimits: { maxOldGenerationSizeMb: 256, stackSizeMb: 8 },
      });
    } catch (error) {
      logFailure(ParserFailure.Start, error);
      reject(error);
      return;
    }
    let settled = false;
    const finish = (error?: DistillationError, result?: ParsedDocument): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void worker.terminate();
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
      if (message && 'phase' in message) {
        phase = message.phase;
        return;
      }
      if (message && 'errorCode' in message) {
        const error = new DistillationError(message.errorCode);
        logFailure(ParserFailure.Document, error, message.diagnostic);
        finish(error);
      } else if (message && 'result' in message) {
        finish(undefined, message.result);
        try {
          console.debug('[DistillationParser] Completed', { ...context, phase, elapsedMs: Date.now() - startedAt,
            blockCount: message.result.blocks.length, image: Boolean(message.result.image) });
        } catch { return; }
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
    worker.once('exit', exitCode => {
      if (settled) return;
      const error = new DistillationError(DistillationErrorCode.ParseFailed);
      logFailure(ParserFailure.Exit, error, undefined, exitCode);
      finish(error);
    });
    if (signal.aborted) abort();
  });
}
