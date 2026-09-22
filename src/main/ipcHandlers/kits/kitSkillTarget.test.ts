import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  createKitSkillTargetDirectory,
  normalizeKitSkillFolderName,
} from './kitSkillTarget';

const tempDirectories: string[] = [];

const createTempDirectory = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-skill-target-'));
  tempDirectories.push(directory);
  return directory;
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of tempDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('createKitSkillTargetDirectory', () => {
  test('creates a normalized directory for a new skill', () => {
    const root = createTempDirectory();

    const target = createKitSkillTargetDirectory(root, 'product brainstorm');

    expect(target).toBe(path.join(root, 'product-brainstorm'));
    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  test('uses a suffix instead of overwriting an existing skill', () => {
    const root = createTempDirectory();
    fs.mkdirSync(path.join(root, 'write-spec'));

    const target = createKitSkillTargetDirectory(root, 'write-spec');

    expect(target).toBe(path.join(root, 'write-spec-1'));
  });

  test('uses a suffix when Windows still locks a recently deleted name', () => {
    const root = createTempDirectory();
    const mkdirSync = fs.mkdirSync.bind(fs);
    const recreateError = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    const mkdirSpy = vi.spyOn(fs, 'mkdirSync')
      .mockImplementationOnce(() => { throw recreateError; })
      .mockImplementation((target, options) => mkdirSync(target, options));

    const target = createKitSkillTargetDirectory(root, 'architecture', 'win32');

    expect(target).toBe(path.join(root, 'architecture-1'));
    expect(mkdirSpy).toHaveBeenCalledTimes(2);
  });
});

describe('normalizeKitSkillFolderName', () => {
  test('provides a safe fallback for an empty folder name', () => {
    expect(normalizeKitSkillFolderName('***')).toBe('skill');
  });
});
