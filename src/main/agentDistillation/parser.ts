import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { DistillationErrorCode, DistillationLimits, type ParsedDocument } from '../../shared/agentDistillation/contracts';
import { checkCancelled, DistillationError } from './errors';

export function parseInWorker(filePath: string, signal: AbortSignal): Promise<ParsedDocument> {
  checkCancelled(signal);
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'parserWorker.js'), {
      workerData: filePath, resourceLimits: { maxOldGenerationSizeMb: 256, stackSizeMb: 8 },
    });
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
    const timer = setTimeout(() => finish(new DistillationError(DistillationErrorCode.Timeout)), DistillationLimits.ParserTimeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (message: { result?: ParsedDocument; errorCode?: DistillationErrorCode }) => {
      finish(message.errorCode ? new DistillationError(message.errorCode) : undefined, message.result);
    });
    worker.once('error', () => finish(new DistillationError(DistillationErrorCode.ParseFailed)));
    worker.once('exit', () => { if (!settled) finish(new DistillationError(DistillationErrorCode.ParseFailed)); });
  });
}
