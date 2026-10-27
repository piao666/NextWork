import { parentPort, workerData } from 'node:worker_threads';

import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import { parseDocument } from './documentParser';
import { DistillationError } from './errors';

void parseDocument(String(workerData)).then(
  result => parentPort?.postMessage({ result }),
  error => parentPort?.postMessage({ errorCode: error instanceof DistillationError ? error.code : DistillationErrorCode.ParseFailed }),
);
