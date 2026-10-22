import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';
import { describe, expect, test } from 'vitest';

import { EMPLOYEE_AVATAR_PATHS } from './employeeAvatars';

describe('employee design avatars', () => {
  test('ships all eleven unique cropped avatars as small high-resolution WebP files', async () => {
    expect(EMPLOYEE_AVATAR_PATHS).toHaveLength(11);
    expect(new Set(EMPLOYEE_AVATAR_PATHS).size).toBe(11);
    let totalSize = 0;
    for (const avatarPath of EMPLOYEE_AVATAR_PATHS) {
      const filePath = path.resolve('public', avatarPath);
      totalSize += statSync(filePath).size;
      const metadata = await sharp(readFileSync(filePath)).metadata();
      expect(metadata).toMatchObject({ format: 'webp', width: 192, height: 192 });
    }
    expect(totalSize).toBeLessThan(80 * 1024);
  });
});
