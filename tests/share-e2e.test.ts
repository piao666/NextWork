/**
 * 分享自研服务端联调测试（手动触发，需要登录 token）：
 *   设 SHARE_TEST_TOKEN 才运行，否则整组 skip，不影响常规 CI。
 *
 * 运行：
 *   SHARE_TEST_TOKEN=<token> npx vitest run tests/share-e2e.spec.ts
 *
 * 覆盖：image(png/jpg/gif/webp) / svg / document(pdf/csv/tsv/docx/xlsx/pptx) /
 *       markdown / mermaid 全类型 打包+上传；无 token 401。
 * token 可从 NextWorkTest profile 的 nextclaw.sqlite 提取（本地已登录测试环境时）。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { describe, expect, it } from 'vitest';

/** @typescript-eslint/no-require-imports */
import { packageArtifactFile } from '../src/main/libs/htmlShare/artifactFileSharePackager';
import { uploadHtmlShare } from '../src/main/libs/htmlShare/htmlShareClient';

const SERVER = 'https://konikoni-server-test.zoellent.com';
const PUBLIC_BASE = 'https://share.maas.com.cn/s';
const TOKEN = process.env.SHARE_TEST_TOKEN;
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/share-e2e');

const fetchWithAuth = (url: string, options: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${TOKEN}`);
  return fetch(url, { ...options, headers });
};

// 与 HtmlShareSourceType 保持一致
type SourceType = 'image_file' | 'svg_file' | 'document_file' | 'markdown_file' | 'mermaid_file';

interface ShareCase {
  name: string;
  sourceType: SourceType;
  fileName: string;
}

const CASES: ShareCase[] = [
  { name: 'png', sourceType: 'image_file', fileName: 'pixel.png' },
  { name: 'jpg', sourceType: 'image_file', fileName: 'photo.jpg' },
  { name: 'gif', sourceType: 'image_file', fileName: 'anim.gif' },
  { name: 'webp', sourceType: 'image_file', fileName: 'pic.webp' },
  { name: 'svg', sourceType: 'svg_file', fileName: 'graph.svg' },
  { name: 'pdf', sourceType: 'document_file', fileName: 'doc.pdf' },
  { name: 'csv', sourceType: 'document_file', fileName: 'data.csv' },
  { name: 'tsv', sourceType: 'document_file', fileName: 'data.tsv' },
  { name: 'docx', sourceType: 'document_file', fileName: 'note.docx' },
  { name: 'xlsx', sourceType: 'document_file', fileName: 'sheet.xlsx' },
  { name: 'pptx', sourceType: 'document_file', fileName: 'deck.pptx' },
  { name: 'markdown', sourceType: 'markdown_file', fileName: 'readme.md' },
  { name: 'mermaid', sourceType: 'mermaid_file', fileName: 'flow.mmd' },
];

describe.skipIf(!TOKEN)('htmlShare 自研服务端联调', () => {
  it.each(CASES)('$name 打包+上传成功,信封 code===200', async (c) => {
    const fixture = path.join(FIXTURES, c.fileName);
    expect(fs.existsSync(fixture), `fixture missing: ${fixture}`).toBe(true);

    const packed = await packageArtifactFile({ sourceType: c.sourceType, fileName: c.fileName, filePath: fixture });
    const key = `e2e-${c.name}-${os.hostname()}-${Date.now().toString(36)}`;
    const result = await uploadHtmlShare(
      SERVER,
      PUBLIC_BASE,
      fetchWithAuth,
      {
        sourceType: c.sourceType,
        clientSourceKey: key,
        sessionId: 'e2e-session',
        artifactId: key,
        title: `e2e ${c.name}`,
        entryFile: packed.entryFile,
        accessMode: 'code',
        sourceSha256: packed.sourceSha256,
        archivePath: packed.archivePath,
      },
    );

    try {
      await fs.promises.rm(path.dirname(packed.archivePath), { recursive: true, force: true });
    } catch {
      // 忽略临时目录清理失败
    }

    expect(result.success, `${c.name}: ${result.error ?? ''}`).toBe(true);
    expect(result.code).toBe(200);
    expect(result.shareId).toBeTruthy();
    expect(result.url).toBeTruthy();
    expect(result.url?.startsWith('https://')).toBe(true);
    expect(result.accessMode).toBe('code');
    expect(result.shareCode).toBeTruthy();
  });

  it('无 token 访问返回 401 信封', async () => {
    const resp = await fetch(`${SERVER}/api/html-shares/my`);
    expect(resp.status).toBe(401);
    const body = (await resp.json()) as { code?: number };
    expect(body.code).toBe(401);
  });
});