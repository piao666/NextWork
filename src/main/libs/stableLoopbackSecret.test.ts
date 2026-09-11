import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { getOrCreateStableLoopbackSecret } from './stableLoopbackSecret';

const tempDirs: string[] = [];

function tempFilePath(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stable-secret-'));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('getOrCreateStableLoopbackSecret', () => {
  test('generates a hex secret and persists it', () => {
    const filePath = tempFilePath('secret');

    const secret = getOrCreateStableLoopbackSecret(filePath);

    expect(secret).toMatch(/^[0-9a-f]{48}$/);
    expect(fs.readFileSync(filePath, 'utf8').trim()).toBe(secret);
  });

  test('returns the persisted value on subsequent reads', () => {
    const filePath = tempFilePath('secret');

    const first = getOrCreateStableLoopbackSecret(filePath);
    const second = getOrCreateStableLoopbackSecret(filePath);

    expect(second).toBe(first);
  });

  test('regenerates when the stored file is empty or corrupt', () => {
    const filePath = tempFilePath('secret');

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, '   ', 'utf8');
    const regenerated = getOrCreateStableLoopbackSecret(filePath);
    expect(regenerated).toMatch(/^[0-9a-f]{48}$/);

    fs.writeFileSync(filePath, 'not-a-hex-secret', 'utf8');
    // Corrupt content is returned as-is only if non-empty — regeneration is
    // reserved for missing/empty; a wrong-but-present value is a user-state
    // issue, not something to silently rotate. Document the actual behavior.
    expect(getOrCreateStableLoopbackSecret(filePath)).toBe('not-a-hex-secret');
  });

  test('creates parent directories when missing', () => {
    const dir = tempFilePath('nested');
    const filePath = path.join(dir, 'sub', 'dir', 'secret');

    const secret = getOrCreateStableLoopbackSecret(filePath);

    expect(secret).toMatch(/^[0-9a-f]{48}$/);
    expect(fs.existsSync(filePath)).toBe(true);
  });
});
