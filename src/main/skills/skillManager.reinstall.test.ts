import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ZipFile } from 'yazl';

import type { SkillSecurityReport } from '../libs/skillSecurity/skillSecurityTypes';

const electronMocks = vi.hoisted(() => ({ appPath: '', userData: '', temp: '' }));
const securityMocks = vi.hoisted(() => ({ scanMultipleSkillDirs: vi.fn() }));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => electronMocks.appPath,
    getPath: (name: string) => name === 'temp' ? electronMocks.temp : electronMocks.userData,
  },
  BrowserWindow: { getAllWindows: () => [] },
  session: { defaultSession: { webRequest: { onBeforeSendHeaders: vi.fn() } } },
}));

vi.mock('../libs/skillSecurity/skillSecurityScanner', async importOriginal => ({
  ...await importOriginal<typeof import('../libs/skillSecurity/skillSecurityScanner')>(),
  ...securityMocks,
}));

import { SkillManager } from './skillManager';

let fixtureRoot: string;
let manager: SkillManager;

const skillDefinition = (name: string, version: string): string => (
  `---\nname: ${name}\nversion: ${version}\ndescription: Local reinstall fixture\n---\n# Skill ${version}\n`
);

const writeInstalledSkill = (directory: string, name = 'writing-helper', version = '1.0.0'): string => {
  const targetDir = path.join(electronMocks.userData, 'SKILLs', directory);
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'SKILL.md'), skillDefinition(name, version));
  return targetDir;
};

const createUpgradeZip = async (): Promise<string> => {
  const archivePath = path.join(fixtureRoot, 'writing-helper-1.0.1.zip');
  const archive = new ZipFile();
  archive.addBuffer(Buffer.from(skillDefinition('writing-helper', '1.0.1')), 'writing-helper-1.0.1/SKILL.md');
  archive.end();
  await pipeline(archive.outputStream, fs.createWriteStream(archivePath));
  return archivePath;
};

beforeEach(() => {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextwork-skill-reinstall-'));
  electronMocks.appPath = path.join(fixtureRoot, 'app');
  electronMocks.userData = path.join(fixtureRoot, 'user');
  electronMocks.temp = path.join(fixtureRoot, 'temp');
  fs.mkdirSync(path.join(electronMocks.appPath, 'SKILLs'), { recursive: true });
  fs.mkdirSync(electronMocks.temp);
  const values = new Map<string, unknown>();
  manager = new SkillManager(() => ({
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => values.set(key, value),
  }) as never);
  securityMocks.scanMultipleSkillDirs.mockResolvedValue([]);
});

afterEach(() => {
  manager.stopWatching();
  vi.restoreAllMocks();
  securityMocks.scanMultipleSkillDirs.mockReset();
  if (path.dirname(fixtureRoot) !== path.resolve(os.tmpdir())) {
    throw new Error('Unexpected skill fixture cleanup path');
  }
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

test('installs a 1.0.1 zip after deleting a single 1.0.0 installation', async () => {
  writeInstalledSkill('writing-helper');
  const archivePath = await createUpgradeZip();

  const remaining = await manager.deleteSkill('writing-helper');
  const installed = await manager.downloadSkill(archivePath);

  expect(remaining).toEqual([]);
  expect(installed.success).toBe(true);
  expect(installed.skills).toMatchObject([{ skillKey: 'writing-helper', version: '1.0.1' }]);
  expect(fs.readFileSync(path.join(electronMocks.userData, 'SKILLs', 'writing-helper', 'SKILL.md'), 'utf8'))
    .toContain('version: 1.0.1');
});

test('deletes every old logical copy before installing the 1.0.1 zip', async () => {
  const firstDir = writeInstalledSkill('writing-helper');
  const secondDir = writeInstalledSkill('writing-helper-1', 'Writing Helper');
  const unrelatedDir = writeInstalledSkill('another-skill', 'another-skill');
  const archivePath = await createUpgradeZip();
  expect(manager.listSkills().filter(skill => skill.skillKey === 'writing-helper')).toHaveLength(1);

  const remaining = await manager.deleteSkill('writing-helper');
  const oldDirectoriesRemain = fs.existsSync(firstDir) || fs.existsSync(secondDir);
  const installed = await manager.downloadSkill(archivePath);

  expect(installed.error).toBeUndefined();
  expect(installed.success).toBe(true);
  expect(oldDirectoriesRemain).toBe(false);
  expect(remaining.some(skill => skill.skillKey === 'writing-helper')).toBe(false);
  expect(installed.skills?.find(skill => skill.skillKey === 'writing-helper')?.version).toBe('1.0.1');
  expect(fs.existsSync(unrelatedDir)).toBe(true);
});

test('does not delete an unrelated skill occupying the canonical directory name', async () => {
  const occupiedDir = writeInstalledSkill('writing-helper', 'unrelated-skill');
  const firstDir = writeInstalledSkill('old-export', 'writing-helper');
  const secondDir = writeInstalledSkill('old-export-copy', 'Writing Helper');

  await manager.deleteSkill('writing-helper');

  expect(fs.existsSync(occupiedDir)).toBe(true);
  expect(fs.existsSync(firstDir)).toBe(false);
  expect(fs.existsSync(secondDir)).toBe(false);
  expect(manager.listSkills()).toMatchObject([{ skillKey: 'unrelated-skill' }]);
});

test('does not delete an unrelated directory when the requested logical skill is absent', async () => {
  const unrelatedDir = writeInstalledSkill('writing-helper', 'unrelated-skill');

  await manager.deleteSkill('writing-helper');

  expect(fs.existsSync(unrelatedDir)).toBe(true);
  expect(manager.listSkills()).toMatchObject([{ skillKey: 'unrelated-skill' }]);
});

test('removes platform-hidden copies of the same skill along with the visible copy', async () => {
  const visibleDir = writeInstalledSkill('writing-helper');
  const hiddenDir = writeInstalledSkill('writing-helper-other-platform');
  const incompatiblePlatform = process.platform === 'darwin' ? 'linux' : 'darwin';
  fs.writeFileSync(path.join(hiddenDir, 'openclaw.skill.json'), JSON.stringify({ os: [incompatiblePlatform] }));
  expect(manager.listSkills()).toHaveLength(1);

  await manager.deleteSkill('writing-helper');

  expect(fs.existsSync(visibleDir)).toBe(false);
  expect(fs.existsSync(hiddenDir)).toBe(false);
});

test('unlinks a matching directory link without removing its external skill files', async () => {
  const targetDir = path.join(fixtureRoot, 'external-skill');
  const linkDir = path.join(electronMocks.userData, 'SKILLs', 'writing-helper-link');
  const localDir = writeInstalledSkill('writing-helper');
  fs.mkdirSync(targetDir);
  fs.writeFileSync(path.join(targetDir, 'SKILL.md'), skillDefinition('writing-helper', '1.0.0'));
  fs.symlinkSync(targetDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');

  await manager.deleteSkill('writing-helper');

  expect(fs.existsSync(linkDir)).toBe(false);
  expect(fs.existsSync(localDir)).toBe(false);
  expect(fs.readFileSync(path.join(targetDir, 'SKILL.md'), 'utf8')).toContain('version: 1.0.0');
});

test.each(['', '.', '..', '../writing-helper', 'writing-helper/child'])('rejects unsafe deletion id %j', async id => {
  const installedDir = writeInstalledSkill('writing-helper');
  const remove = vi.spyOn(fs.promises, 'rm');

  await expect(manager.deleteSkill(id)).rejects.toThrow('Invalid skill id');

  expect(remove).not.toHaveBeenCalled();
  expect(fs.existsSync(installedDir)).toBe(true);
});

test('never treats the skills root itself as a deletable skill directory', async () => {
  const installedDir = writeInstalledSkill('another-skill', 'another-skill');
  fs.writeFileSync(path.join(electronMocks.userData, 'SKILLs', 'SKILL.md'), skillDefinition('writing-helper', '1.0.0'));
  const remove = vi.spyOn(fs.promises, 'rm');

  await expect(manager.deleteSkill('writing-helper')).rejects.toThrow('Invalid target path');

  expect(remove).not.toHaveBeenCalled();
  expect(fs.existsSync(installedDir)).toBe(true);
});

test('protects a bundled copy even when a newer user copy wins list deduplication', async () => {
  const protectedDir = writeInstalledSkill('bundled-writer', 'writing-helper');
  const userDir = writeInstalledSkill('writing-helper', 'writing-helper', '1.0.1');
  fs.writeFileSync(path.join(electronMocks.appPath, 'SKILLs', 'skills.config.json'), JSON.stringify({ defaults: { 'bundled-writer': {} } }));
  expect(manager.listSkills()).toMatchObject([{ skillKey: 'writing-helper', isBuiltIn: false }]);

  await expect(manager.deleteSkill('writing-helper')).rejects.toThrow('Built-in skills cannot be deleted');

  expect(fs.existsSync(protectedDir)).toBe(true);
  expect(fs.existsSync(userDir)).toBe(true);
});

test('protects plugin-provided copies before removing any user duplicate', async () => {
  const pluginDir = writeInstalledSkill('plugin-writer');
  const userDir = writeInstalledSkill('writing-helper', 'writing-helper', '1.0.1');
  manager.setPluginSkillIds(new Set(['plugin-writer']));

  await expect(manager.deleteSkill('writing-helper')).rejects.toThrow('Built-in skills cannot be deleted');

  expect(fs.existsSync(pluginDir)).toBe(true);
  expect(fs.existsSync(userDir)).toBe(true);
});

test('rejects a concurrent deletion of the same canonical skill', async () => {
  writeInstalledSkill('writing-helper');
  writeInstalledSkill('writing-helper-copy');
  const deletion = manager.deleteSkill('writing-helper');

  try {
    await expect(manager.deleteSkill('WRITING-HELPER')).rejects.toThrow('already being deleted');
  } finally {
    await deletion;
  }

  expect(manager.listSkills()).toEqual([]);
});

test('reports a partial deletion failure and allows a safe retry', async () => {
  writeInstalledSkill('writing-helper');
  writeInstalledSkill('writing-helper-copy');
  manager.setSkillEnabled('writing-helper', false);
  const changed = vi.fn();
  manager.onSkillsChanged(changed);
  const removeDirectory = fs.promises.rm.bind(fs.promises);
  const failure = Object.assign(new Error('fixture removal failed'), { code: 'EIO' });
  let removedDir: string | undefined;
  let remainingDir: string | undefined;
  const remove = vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, options) => {
    if (!removedDir) {
      await removeDirectory(target, options);
      removedDir = String(target);
      return;
    }
    remainingDir = String(target);
    throw failure;
  });

  await expect(manager.deleteSkill('writing-helper')).rejects.toBe(failure);

  expect(removedDir).toBeDefined();
  expect(remainingDir).toBeDefined();
  expect(fs.existsSync(removedDir!)).toBe(false);
  expect(fs.existsSync(remainingDir!)).toBe(true);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(manager.listSkills()).toMatchObject([{ skillKey: 'writing-helper', enabled: false }]);
  remove.mockRestore();
  await manager.deleteSkill('writing-helper');
  expect(manager.listSkills()).toEqual([]);
  const result = await manager.downloadSkill(await createUpgradeZip());
  expect(result.skills).toMatchObject([{ skillKey: 'writing-helper', version: '1.0.1', enabled: true }]);
});

test('still refuses to overwrite an installed skill without an explicit deletion or upgrade', async () => {
  const installedDir = writeInstalledSkill('writing-helper');

  const result = await manager.downloadSkill(await createUpgradeZip());

  expect(result.success).toBe(false);
  expect(result.error).toBe('All downloaded skills are already installed');
  expect(securityMocks.scanMultipleSkillDirs).not.toHaveBeenCalled();
  expect(fs.readFileSync(path.join(installedDir, 'SKILL.md'), 'utf8')).toContain('version: 1.0.0');
});

test('keeps the security confirmation step when reinstalling after deletion', async () => {
  writeInstalledSkill('writing-helper');
  writeInstalledSkill('writing-helper-1', 'Writing Helper');
  const archivePath = await createUpgradeZip();
  const report: SkillSecurityReport = {
    scannedAt: 1,
    skillName: 'writing-helper',
    riskLevel: 'low',
    riskScore: 1,
    findings: [],
    dimensionSummary: {},
    scanDurationMs: 0,
  };
  securityMocks.scanMultipleSkillDirs.mockResolvedValue([report]);
  await manager.deleteSkill('writing-helper');

  const result = await manager.downloadSkill(archivePath);
  expect(result.pendingInstallId).toBeDefined();
  if (!result.pendingInstallId) return;
  const confirmed = manager.confirmPendingInstall(result.pendingInstallId, 'installDisabled');

  expect(confirmed.success).toBe(true);
  expect(confirmed.skills).toMatchObject([{ skillKey: 'writing-helper', version: '1.0.1', enabled: false }]);
  expect(securityMocks.scanMultipleSkillDirs).toHaveBeenCalledTimes(1);
});
