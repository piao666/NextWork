import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import {
  scanSkillSecurity,
  SkillSourceLinkError,
  validateSkillSourceTree,
} from './skillSecurityScanner';

const tempDirs: string[] = [];

function createSkillDir(): string {
  const skillDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-link-safety-'));
  tempDirs.push(skillDir);
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: link-safety-test\n---\n');
  return skillDir;
}

afterEach(() => {
  for (const tempDir of tempDirs.splice(0)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ordinary skill source files pass linked-entry validation', async () => {
  const skillDir = createSkillDir();
  fs.mkdirSync(path.join(skillDir, 'scripts'));
  fs.writeFileSync(path.join(skillDir, 'scripts', 'run.js'), 'console.log("safe");\n');

  expect(() => validateSkillSourceTree(skillDir)).not.toThrow();
  await expect(scanSkillSecurity(skillDir)).resolves.toMatchObject({ skillName: 'link-safety-test' });
});

test('scan rejects a symbolic link or junction anywhere in the source tree', async () => {
  const skillDir = createSkillDir();
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-link-target-'));
  tempDirs.push(targetDir);
  fs.writeFileSync(path.join(targetDir, 'outside.txt'), 'outside');
  const linkedDir = path.join(skillDir, 'linked-directory');
  fs.symlinkSync(targetDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');

  await expect(scanSkillSecurity(skillDir)).rejects.toMatchObject({
    name: 'SkillSourceLinkError',
    message: expect.stringContaining('linked-directory'),
  });
});

test('scan rejects files with multiple hard links', async () => {
  const skillDir = createSkillDir();
  const original = path.join(skillDir, 'original.txt');
  fs.writeFileSync(original, 'shared inode');
  fs.linkSync(original, path.join(skillDir, 'alias.txt'));

  await expect(scanSkillSecurity(skillDir)).rejects.toBeInstanceOf(SkillSourceLinkError);
  await expect(scanSkillSecurity(skillDir)).rejects.toThrow(/hard link.*(?:alias|original)\.txt/i);
});
