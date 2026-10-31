import { parentPort, workerData } from 'node:worker_threads';

import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import { parserErrorDetails, ParserPhase, type ParserWorkerMessage } from './parserDiagnostics';

const send = (message: ParserWorkerMessage): void => { parentPort?.postMessage(message); };

void (async () => {
  try {
    send({ phase: ParserPhase.Load });
    const { parseDocument } = await import('./documentParser');
    const result = await parseDocument(String(workerData), phase => send({ phase }));
    send({ result });
  } catch (error) {
    send({ errorCode: error instanceof DistillationError ? error.code : DistillationErrorCode.ParseFailed,
      diagnostic: parserErrorDetails(error) });
  }
})();
