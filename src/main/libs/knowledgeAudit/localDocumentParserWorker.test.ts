import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditErrorCode,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import { parseLocalDocument, type ParseLocalDocumentInput } from './localDocumentParser';
import {
  handleParseRequest,
  type ParseResponseMessage,
  type SendResponse,
} from './localDocumentParserWorker';

// 替换解析实现，直接驱动 handleParseRequest 的三条分支。
vi.mock('./localDocumentParser', () => ({ parseLocalDocument: vi.fn() }));

const parseLocalDocumentMock = vi.mocked(parseLocalDocument);

describe('localDocumentParserWorker handleParseRequest', () => {
  let sent: ParseResponseMessage[];
  let send: SendResponse;

  const input = (): ParseLocalDocumentInput => ({
    fileId: 'f1',
    filePath: '/tmp/f1.txt',
    fileHash: 'h1',
  });

  const document = (): LocalParsedDocument => ({
    fileId: 'f1',
    filePath: '/tmp/f1.txt',
    fileName: 'f1.txt',
    fileHash: 'h1',
    extension: 'txt',
    mimeType: 'text/plain',
    text: 'sample',
    sections: [],
    tables: [],
    parseCoverage: 1,
    warnings: [],
  });

  beforeEach(() => {
    sent = [];
    send = vi.fn(async (message: ParseResponseMessage) => {
      sent.push(message);
    });
    parseLocalDocumentMock.mockReset();
  });

  test('sends { id, result } on success', async () => {
    const parsed = document();
    parseLocalDocumentMock.mockResolvedValue({ ok: true, document: parsed });

    await handleParseRequest({ id: 7, input: input() }, send);

    expect(sent).toEqual([{ id: 7, result: parsed }]);
  });

  test('sends { id, errorCode, errorMessage } when parsing returns { ok: false }', async () => {
    parseLocalDocumentMock.mockResolvedValue({
      ok: false,
      code: KnowledgeAuditErrorCode.FileMissing,
      message: '文件不存在',
    });

    await handleParseRequest({ id: 3, input: input() }, send);

    expect(sent).toEqual([
      { id: 3, errorCode: KnowledgeAuditErrorCode.FileMissing, errorMessage: '文件不存在' },
    ]);
  });

  test('sends parse_failed when parsing throws', async () => {
    parseLocalDocumentMock.mockRejectedValue(new Error('boom'));

    await handleParseRequest({ id: 5, input: input() }, send);

    expect(sent).toEqual([
      { id: 5, errorCode: KnowledgeAuditErrorCode.ParseFailed, errorMessage: 'boom' },
    ]);
  });
});

describe('localDocumentParserWorker wiring', () => {
  test('importing the worker registers no global process listeners when the env flag is unset', async () => {
    // Vitest 4 默认 forks pool 的 worker 也有 process.send：入口必须靠显式的
    // LOCAL_DOCUMENT_PARSER_WORKER 判断，不能污染 process 监听。
    expect(process.env.LOCAL_DOCUMENT_PARSER_WORKER).toBeUndefined();
    const beforeMessage = process.listenerCount('message');
    const beforeDisconnect = process.listenerCount('disconnect');

    vi.resetModules();
    await import('./localDocumentParserWorker');

    expect(process.listenerCount('message')).toBe(beforeMessage);
    expect(process.listenerCount('disconnect')).toBe(beforeDisconnect);
  });
});
