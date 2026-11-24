import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { readCanvasDocumentHtmlFromDisk } from './canvasDocumentFetcher';

describe('readCanvasDocumentHtmlFromDisk', () => {
  let stateDir: string;

  beforeAll(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-doc-'));
    const docDir = path.join(stateDir, 'canvas', 'documents', 'cv_abc');
    fs.mkdirSync(docDir, { recursive: true });
    fs.writeFileSync(path.join(docDir, 'index.html'), '<html>ok</html>');
    fs.writeFileSync(path.join(docDir, 'manifest.json'), '{}');
    fs.writeFileSync(path.join(stateDir, 'secret.html'), 'secret');
  });

  afterAll(() => {
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  test('reads a document without the gateway', async () => {
    await expect(
      readCanvasDocumentHtmlFromDisk(stateDir, '/__openclaw__/canvas/documents/cv_abc/index.html'),
    ).resolves.toBe('<html>ok</html>');
  });

  test('returns null for missing, non-html, or escaping paths', async () => {
    const read = (p: string) => readCanvasDocumentHtmlFromDisk(stateDir, p);
    await expect(read('/__openclaw__/canvas/documents/cv_missing/index.html')).resolves.toBeNull();
    await expect(read('/__openclaw__/canvas/documents/cv_abc/manifest.json')).resolves.toBeNull();
    await expect(read('/__openclaw__/canvas/documents/%2E%2E/%2E%2E/secret.html')).resolves.toBeNull();
    await expect(read('/__openclaw__/canvas/documents/cv_abc%2F..%2F..%2F..%2Fsecret.html')).resolves.toBeNull();
    await expect(read('/etc/passwd')).resolves.toBeNull();
    await expect(readCanvasDocumentHtmlFromDisk('', '/__openclaw__/canvas/documents/cv_abc/index.html'))
      .resolves.toBeNull();
  });
});
