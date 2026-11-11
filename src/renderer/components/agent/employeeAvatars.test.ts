import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';
import { describe, expect, test } from 'vitest';

import { PRESET_AVATAR_NAMES } from '../../utils/agentAvatar';
import { EMPLOYEE_AVATAR_PATHS, getEmployeeCardAvatarScale } from './employeeAvatars';

describe('employee design avatars', () => {
  test.each(['http://localhost:5175/', 'file:///C:/NextWork/resources/dist/'])(
    'zooms only circular bundled avatars under %s', assetBaseUrl => {
      for (const filename of ['default.webp', ...PRESET_AVATAR_NAMES.map(name => `${name}.webp`)]) {
        expect(getEmployeeCardAvatarScale(filename, assetBaseUrl)).toBe(1.15);
        expect(getEmployeeCardAvatarScale(new URL(`${filename}?v=2`, assetBaseUrl).href, assetBaseUrl)).toBe(1.15);
      }
      for (const filename of EMPLOYEE_AVATAR_PATHS) {
        expect(getEmployeeCardAvatarScale(filename, assetBaseUrl)).toBe(1);
      }
      expect(getEmployeeCardAvatarScale('https://example.com/default.webp', assetBaseUrl)).toBe(1);
      expect(getEmployeeCardAvatarScale('uploads/default.webp', assetBaseUrl)).toBe(1);
      expect(getEmployeeCardAvatarScale('data:image/png;base64,AAAA', assetBaseUrl)).toBe(1);
      expect(getEmployeeCardAvatarScale('https://[invalid', assetBaseUrl)).toBe(1);
    },
  );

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
