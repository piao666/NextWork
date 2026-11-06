import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import { parserErrorDetails, ParserPhase, type ParserWorkerMessage } from './parserDiagnostics';

let completed = false;
process.once('disconnect', () => {
  if (!completed) process.exit(1);
});

const send = (message: ParserWorkerMessage): Promise<void> => new Promise((resolve, reject) => {
  if (!process.send || !process.connected) {
    reject(new Error('Parser IPC channel is unavailable'));
    return;
  }
  process.send(message, error => { if (error) reject(error); else resolve(); });
});

void (async () => {
  try {
    await send({ phase: ParserPhase.Load });
    const { parseDocument } = await import('./documentParser');
    const result = await parseDocument(process.argv[2], phase => {
      void send({ phase }).catch(() => process.exit(1));
    });
    await send({ result });
  } catch (error) {
    await send({ errorCode: error instanceof DistillationError ? error.code : DistillationErrorCode.ParseFailed,
      diagnostic: parserErrorDetails(error) }).catch(() => { process.exitCode = 1; });
  } finally {
    completed = true;
    if (process.connected) process.disconnect();
  }
})();
