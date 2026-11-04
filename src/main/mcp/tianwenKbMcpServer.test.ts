import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
  userDataPath: '',
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => electronMock.userDataPath,
    isPackaged: false,
  },
}));

import { resolvePackageRoot } from '../computerUse/computerUseMcpServer';
import { ensureTianwenKbMcpServerScript, TianwenKbMcpEnv } from './tianwenKbMcpServer';

const createdDirectories: string[] = [];

function createTempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tianwen-kb-mcp-'));
  createdDirectories.push(directory);
  return directory;
}

function listen(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

function readRequestBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.once('error', reject);
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function jsonResponse(response: http.ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function processEnvironment(overrides: Record<string, string>): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  return { ...environment, ...overrides };
}

afterEach(() => {
  for (const directory of createdDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('Tianwen knowledge MCP server', () => {
  test('enforces trigger policy and returns filtered multi-document evidence', async () => {
    const receivedBodies: Record<string, unknown>[] = [];
    const server = http.createServer(async (request, response) => {
      if (request.method === 'POST' && request.url === '/api/v1/knowledge-search') {
        const body = JSON.parse(await readRequestBody(request)) as Record<string, unknown>;
        receivedBodies.push(body);
        const query = String(body.query || '');
        if (query === 'visual') {
          jsonResponse(response, {
            success: true,
            data: [
              {
                id: 'image-1',
                content: '',
                knowledge_id: 'doc-image',
                knowledge_title: '扫描合同.pdf',
                score: 0.01,
                chunk_type: 'image',
                route: 'pdf_drawing',
                image_info: JSON.stringify([{ ocr_text: '合同金额为 100 万元' }]),
              },
              {
                id: 'text-1',
                content: '普通文本不应替代图片证据',
                knowledge_id: 'doc-text',
                knowledge_title: '说明.txt',
                score: 0.9,
                chunk_type: 'text',
              },
            ],
          });
          return;
        }

        jsonResponse(response, {
          success: true,
          data: [
            { id: 'a1', content: 'A1', knowledge_id: 'doc-a', knowledge_title: '方案A', score: 0.9, metadata: { base_score: '0.8' } },
            { id: 'a2', content: 'A2', knowledge_id: 'doc-a', knowledge_title: '方案A', score: 0.86, metadata: { base_score: '0.7' } },
            { id: 'a3', content: 'A3', knowledge_id: 'doc-a', knowledge_title: '方案A', score: 0.83, metadata: { base_score: '0.6' } },
            { id: 'b1', content: 'B1', knowledge_id: 'doc-b', knowledge_title: '方案B', score: 0.88, metadata: { base_score: '0.8' } },
            { id: 'b2', content: 'B2', knowledge_id: 'doc-b', knowledge_title: '方案B', score: 0.82, metadata: { base_score: '0.7' } },
            { id: 'c1', content: '低相关内容', knowledge_id: 'doc-c', knowledge_title: '方案C', score: 0.3, metadata: { base_score: '0.2' } },
          ],
        });
        return;
      }
      if (request.method === 'GET' && request.url?.startsWith('/api/v1/knowledge/batch?')) {
        jsonResponse(response, {
          success: true,
          data: [
            {
              id: 'doc-a',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-02-01T00:00:00Z',
              file_hash: 'hash-a',
              metadata: { version: 2 },
            },
            {
              id: 'doc-b',
              created_at: '2026-01-02T00:00:00Z',
              updated_at: '2026-02-02T00:00:00Z',
              file_hash: 'hash-b',
            },
          ],
        });
        return;
      }
      response.writeHead(404).end();
    });
    await listen(server);

    electronMock.userDataPath = createTempDirectory();
    const sdkRoot = resolvePackageRoot('@modelcontextprotocol/sdk');
    const zodRoot = resolvePackageRoot('zod');
    expect(sdkRoot).toBeTruthy();
    expect(zodRoot).toBeTruthy();
    const address = server.address() as AddressInfo;
    const scriptPath = ensureTianwenKbMcpServerScript();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [scriptPath],
      env: processEnvironment({
        [TianwenKbMcpEnv.ApiKey]: 'sk-test',
        [TianwenKbMcpEnv.BaseUrl]: `http://127.0.0.1:${address.port}/api/v1`,
        [TianwenKbMcpEnv.KbId]: 'kb-nextwork',
        [TianwenKbMcpEnv.SdkRoot]: sdkRoot!,
        [TianwenKbMcpEnv.ZodRoot]: zodRoot!,
      }),
      stderr: 'pipe',
    });
    const client = new Client({ name: 'tianwen-kb-test', version: '1.0.0' }, {});

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      const searchTool = tools.tools.find(tool => tool.name === 'search_knowledge');
      expect(searchTool?.inputSchema.required).toEqual([
        'query',
        'trigger_reason',
        'question_scope',
      ]);
      expect(searchTool?.inputSchema.properties?.trigger_reason).toMatchObject({
        enum: [
          'visual_fact',
          'cross_document_synthesis',
          'cross_document_relation',
          'conflict_resolution',
        ],
      });

      const result = await client.callTool({
        name: 'search_knowledge',
        arguments: {
          query: '对比方案A和方案B',
          trigger_reason: 'cross_document_synthesis',
          question_scope: 'unknown',
        },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        scoring_mode: 'normalized',
        returned_count: 4,
        document_count: 2,
        returned_characters: 8,
        warnings: [],
      });
      const structured = result.structuredContent as {
        chunks: { knowledge_id: string }[];
      };
      expect(structured.chunks.map(chunk => chunk.knowledge_id)).toEqual([
        'doc-a',
        'doc-b',
        'doc-a',
        'doc-b',
      ]);
      expect(receivedBodies[0]).toEqual({
        query: '对比方案A和方案B',
        knowledge_base_id: 'kb-nextwork',
      });

      const repeated = await client.callTool({
        name: 'search_knowledge',
        arguments: {
          query: '对比方案A和方案B',
          trigger_reason: 'cross_document_synthesis',
          question_scope: 'unknown',
        },
      });
      expect(repeated.structuredContent).toMatchObject({ returned_count: 4 });

      const visual = await client.callTool({
        name: 'search_knowledge',
        arguments: {
          query: 'visual',
          trigger_reason: 'visual_fact',
          question_scope: 'current',
        },
      });
      expect(visual.structuredContent).toMatchObject({
        scoring_mode: 'raw_relative',
        total_candidates: 2,
        eligible_candidates: 1,
        returned_count: 1,
        document_count: 1,
        chunks: [{
          knowledge_id: 'doc-image',
          evidence_type: 'visual',
          content: '图片OCR: 合同金额为 100 万元',
        }],
      });

      const conflict = await client.callTool({
        name: 'search_knowledge',
        arguments: {
          query: '本地和知识库版本不一致',
          trigger_reason: 'conflict_resolution',
          question_scope: 'history',
        },
      });
      expect(conflict.structuredContent).toMatchObject({
        question_scope: 'history',
        conflict_policy: expect.stringContaining('知识库中带时间/版本的记录为准'),
      });
      const conflictChunks = (conflict.structuredContent as {
        chunks: {
          knowledge_id: string;
          updated_at: string | null;
          file_hash: string | null;
          version: string | number | null;
        }[];
      }).chunks;
      expect(conflictChunks.find(chunk => chunk.knowledge_id === 'doc-a')).toMatchObject({
        updated_at: '2026-02-01T00:00:00Z',
        file_hash: 'hash-a',
        version: 2,
      });
      expect(conflictChunks.find(chunk => chunk.knowledge_id === 'doc-b')).toMatchObject({
        updated_at: '2026-02-02T00:00:00Z',
        file_hash: 'hash-b',
        version: null,
      });
    } finally {
      await client.close().catch(() => {});
      await close(server);
    }
  }, 20_000);
});
