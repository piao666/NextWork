import {
  type IsolatedParseRequest,
  type IsolatedParseWireResponse,
  PARSE_WORKER_ENV,
  serializeParseError,
} from './isolatedParse';
import { parseDocxEvidenceInline, parsePdfEvidenceInline } from './parseAdapter';

function respond(message: IsolatedParseWireResponse): void {
  if (typeof process.send !== 'function') {
    process.exit(1);
    return;
  }
  process.send(message, () => process.exit(0));
}

async function handle(request: IsolatedParseRequest): Promise<void> {
  try {
    if (!request || (request.kind !== 'docx' && request.kind !== 'pdf')) {
      throw new Error('解析子进程收到未知请求');
    }
    const buffer = Buffer.from(request.buffer.buffer, request.buffer.byteOffset, request.buffer.byteLength);
    const result = request.kind === 'docx'
      ? await parseDocxEvidenceInline(buffer, request.fileName, request.filePath, request.entryLimit)
      : await parsePdfEvidenceInline(buffer, request.fileName, request.filePath, request.maxPages);
    respond({ ok: true, result });
  } catch (error) {
    respond({ ok: false, error: serializeParseError(error) });
  }
}

// 只响应带标记 env 的子进程：Vitest forks pool 的 worker 也有 process.send。
if (process.env[PARSE_WORKER_ENV] === '1' && typeof process.send === 'function') {
  process.on('message', (request: IsolatedParseRequest) => {
    void handle(request);
  });
  process.on('disconnect', () => process.exit(0));
}
