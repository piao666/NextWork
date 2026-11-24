import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { TianwenConfig } from '../../../shared/tianwen/constants';
import {
  downloadKbDocument,
  ensureNextWorkKb,
  normalizeTianwenSearchResponse,
  searchKnowledge,
} from './tianwenClient';

const config: TianwenConfig = {
  apiKey: 'sk-test',
  baseUrl: 'https://tianwen.example/api/v1',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Tianwen knowledge search', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('normalizes the current data-array response without losing Tianwen fields', () => {
    expect(normalizeTianwenSearchResponse({
      success: true,
      data: [{
        id: 'chunk-1',
        content: 'OCR text',
        knowledge_id: 'doc-1',
        knowledge_title: '扫描合同',
        score: 0.72,
        chunk_type: 'image',
        image_info: '[{"ocr_text":"OCR text"}]',
        route: 'pdf_drawing',
      }],
    })).toEqual({
      success: true,
      data: [{
        id: 'chunk-1',
        content: 'OCR text',
        knowledge_id: 'doc-1',
        knowledge_title: '扫描合同',
        score: 0.72,
        chunk_type: 'image',
        image_info: '[{"ocr_text":"OCR text"}]',
        route: 'pdf_drawing',
      }],
    });
  });

  test('keeps compatibility with the legacy data.chunks response', () => {
    expect(normalizeTianwenSearchResponse({
      success: true,
      data: {
        chunks: [{ content: 'legacy', document_id: 'doc-old' }],
      },
    })).toEqual({
      success: true,
      data: [{ content: 'legacy', document_id: 'doc-old' }],
    });
  });

  test('applies top_k locally instead of sending an unsupported field to Tianwen', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      success: true,
      data: [
        { id: 'chunk-1', content: 'one' },
        { id: 'chunk-2', content: 'two' },
        { id: 'chunk-3', content: 'three' },
      ],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await searchKnowledge(
      { ...config, kbId: 'kb-nextwork' },
      { query: 'compare documents', top_k: 2 },
    );

    expect(response.data).toHaveLength(2);
    const request = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(request[1].body))).toEqual({
      query: 'compare documents',
      knowledge_base_id: 'kb-nextwork',
    });
  });
});

describe('ensureNextWorkKb', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('reuses the existing NextWork knowledge base', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: [
          { id: 'kb-other', name: '其他知识库' },
          { id: 'kb-nextwork', name: 'NextWork知识库' },
        ],
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: { id: 'kb-nextwork', vlm_config: { enabled: true, model_id: 'vllm-default' } },
      }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureNextWorkKb(config)).resolves.toBe('kb-nextwork');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('enables the default VLLM for an existing NextWork knowledge base', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: [{ id: 'kb-nextwork', name: 'NextWork知识库' }],
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: { id: 'kb-nextwork', vlm_config: { enabled: false, model_id: '' } },
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: [
          { id: 'vllm-old', type: 'VLLM', status: 'active' },
          { id: 'vllm-default', type: 'VLLM', status: 'active', is_default: true },
        ],
      }))
      .mockResolvedValueOnce(jsonResponse({ success: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureNextWorkKb(config)).resolves.toBe('kb-nextwork');

    const updateRequest = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(updateRequest[0]).toBe(
      'https://tianwen.example/api/v1/initialization/config/kb-nextwork/vlm',
    );
    expect(updateRequest[1].method).toBe('PUT');
    expect(JSON.parse(String(updateRequest[1].body))).toEqual({ model_id: 'vllm-default' });
  });

  test('migrates a saved legacy knowledge base id to the named NextWork knowledge base', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: { id: 'kb-legacy', name: '我的知识库' },
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: [
          { id: 'kb-legacy', name: '我的知识库' },
          { id: 'kb-nextwork', name: 'NextWork知识库' },
        ],
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'kb-nextwork',
          name: 'NextWork知识库',
          vlm_config: { enabled: true, model_id: 'vllm-default' },
        },
      }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureNextWorkKb({ ...config, kbId: 'kb-legacy' })).resolves.toBe('kb-nextwork');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      'https://tianwen.example/api/v1/knowledge-bases/kb-legacy',
      'https://tianwen.example/api/v1/knowledge-bases',
      'https://tianwen.example/api/v1/knowledge-bases/kb-nextwork',
    ]);
  });

  test('creates a fully configured knowledge base from tenant defaults', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: [] }))
      .mockResolvedValueOnce(jsonResponse({
        data: [
          { id: 'embedding-old', type: 'Embedding', status: 'active' },
          { id: 'embedding-default', type: 'Embedding', status: 'active', is_default: true },
          { id: 'qa-default', type: 'KnowledgeQA', status: 'active' },
          { id: 'vllm-default', type: 'VLLM', status: 'active', is_default: true },
        ],
      }))
      .mockResolvedValueOnce(jsonResponse({ data: { default_provider: 'minio' } }))
      .mockResolvedValueOnce(jsonResponse({ data: { id: 'kb-created', name: 'NextWork知识库' } }, 201));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureNextWorkKb(config)).resolves.toBe('kb-created');

    const createRequest = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(createRequest[0]).toBe('https://tianwen.example/api/v1/knowledge-bases');
    const body = JSON.parse(String(createRequest[1].body));
    expect(body).toMatchObject({
      name: 'NextWork知识库',
      embedding_model_id: 'embedding-default',
      summary_model_id: 'qa-default',
      vlm_config: { enabled: true, model_id: 'vllm-default' },
      storage_provider_config: { provider: 'minio' },
      indexing_strategy: {
        vector_enabled: true,
        keyword_enabled: true,
        wiki_enabled: true,
      },
      wiki_config: { synthesis_model_id: 'qa-default' },
    });
  });

  test('creates a document knowledge base when the tenant has no VLLM model', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: [] }))
      .mockResolvedValueOnce(jsonResponse({
        data: [
          { id: 'embedding-default', type: 'Embedding', status: 'active', is_default: true },
          { id: 'qa-default', type: 'KnowledgeQA', status: 'active', is_default: true },
        ],
      }))
      .mockResolvedValueOnce(jsonResponse({ data: { default_provider: 'minio' } }))
      .mockResolvedValueOnce(jsonResponse({ data: { id: 'kb-created', name: 'NextWork知识库' } }, 201));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureNextWorkKb(config)).resolves.toBe('kb-created');

    const createRequest = fetchMock.mock.calls[3] as [string, RequestInit];
    const body = JSON.parse(String(createRequest[1].body));
    expect(body.vlm_config).toEqual({ enabled: false, model_id: '' });
    expect(body.embedding_model_id).toBe('embedding-default');
    expect(body.summary_model_id).toBe('qa-default');
  });

  test('reuses an existing knowledge base when the tenant has no VLLM model', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: [{ id: 'kb-nextwork', name: 'NextWork知识库' }],
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: { id: 'kb-nextwork', vlm_config: { enabled: false, model_id: '' } },
      }))
      .mockResolvedValueOnce(jsonResponse({ data: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureNextWorkKb(config)).resolves.toBe('kb-nextwork');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('reports a clear error when the tenant has no active embedding model', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: [] }))
      .mockResolvedValueOnce(jsonResponse({
        data: [{ id: 'qa-default', type: 'KnowledgeQA', status: 'active' }],
      }))
      .mockResolvedValueOnce(jsonResponse({ data: { default_provider: 'minio' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureNextWorkKb(config)).rejects.toThrow('Embedding 模型');
  });
});

describe('downloadKbDocument target directory', () => {
  const tempDirs: string[] = [];

  const makeDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tianwen-download-test-'));
    tempDirs.push(dir);
    return dir;
  };

  const binaryResponse = (body: string, fileName: string): Response => (
    new Response(Buffer.from(body), {
      status: 200,
      headers: { 'content-disposition': `attachment; filename="${fileName}"` },
    })
  );

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('keeps the legacy temp directory when no target directory is provided', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(binaryResponse('payload', 'kb-download-test.txt')));

    const result = await downloadKbDocument(config, 'doc-1', 'kb-download-test.txt');

    expect(result.success).toBe(true);
    expect(result.filePath).toBe(path.join(os.tmpdir(), 'nextwork-tianwen-downloads', 'kb-download-test.txt'));
    expect(fs.readFileSync(result.filePath as string, 'utf-8')).toBe('payload');
  });

  test('writes into the provided NextWork download directory', async () => {
    const dir = makeDir();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(binaryResponse('payload', 'report.md')));

    const result = await downloadKbDocument(config, 'doc-1', 'report.md', { targetDir: dir });

    expect(result.success).toBe(true);
    expect(result.filePath).toBe(path.join(dir, 'report.md'));
    expect(fs.readFileSync(result.filePath as string, 'utf-8')).toBe('payload');
  });

  test('de-duplicates instead of overwriting an existing file in the target directory', async () => {
    const dir = makeDir();
    fs.writeFileSync(path.join(dir, 'report.md'), 'existing');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(binaryResponse('payload', 'report.md')));

    const result = await downloadKbDocument(config, 'doc-1', 'report.md', { targetDir: dir });

    expect(result.success).toBe(true);
    expect(result.filePath).toBe(path.join(dir, 'report (1).md'));
    expect(fs.readFileSync(path.join(dir, 'report.md'), 'utf-8')).toBe('existing');
    expect(fs.readFileSync(result.filePath as string, 'utf-8')).toBe('payload');
  });

  test('falls back to the temp directory when the target directory is unusable', async () => {
    const blocked = path.join(makeDir(), 'not-a-directory');
    fs.writeFileSync(blocked, 'file');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(binaryResponse('payload', 'blocked.txt')));

    const result = await downloadKbDocument(config, 'doc-1', 'blocked.txt', { targetDir: blocked });

    expect(result.success).toBe(true);
    expect(result.filePath).toBe(path.join(os.tmpdir(), 'nextwork-tianwen-downloads', 'blocked.txt'));
  });
});
