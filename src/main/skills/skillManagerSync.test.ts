/**
 * skillManager 技能同步 EPERM 加固测试（HANDOFF §十六）。
 *
 * 缺陷机理：syncBundledSkillsToUserData / syncOpenClawBundledSkillsToUserData
 * 阶段 2 的目录 rename 裸奔——目标目录内任一文件被持句柄（引擎/杀毒/索引器）
 * 即 EPERM，catch 后仅 console.warn 且把旧目录指纹写进 state，旧技能永久滞留。
 *
 * 这里用 vi.spyOn(fs.promises, 'rename'/'copyFile') 抛 {code:'EPERM'} 模拟
 * Windows 句柄占用，不依赖真实句柄。覆盖：
 *  a) rename 首次 EPERM 重试成功；
 *  b) rename 穷尽失败 → 逐文件覆盖降级成功（两处 rename 位置各一）；
 *  c) 降级也失败 → 失败标记 + 结构化 console.error + state 无假指纹 + 不误删，
 *     且下次成功同步清除标记；
 *  d) 降级路径保留 .env / accounts.json；
 *  e) 正常路径零回归。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

const nodeRuntimeMocks = vi.hoisted(() => ({
  resolveNodeRuntimeForSpawn: vi.fn(),
}));
const electronMocks = vi.hoisted(() => ({
  appPath: process.cwd(),
  userData: '/tmp',
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => electronMocks.appPath,
    getPath: () => electronMocks.userData,
  },
  BrowserWindow: { getAllWindows: () => [] },
  session: { defaultSession: { webRequest: { onBeforeSendHeaders: vi.fn() } } },
}));

vi.mock('../libs/nodeRuntime', () => nodeRuntimeMocks);

import { SkillManager } from './skillManager';

afterEach(() => {
  nodeRuntimeMocks.resolveNodeRuntimeForSpawn.mockReset();
  vi.restoreAllMocks();
  electronMocks.appPath = process.cwd();
  electronMocks.userData = '/tmp';
});

const createStore = () => {
  const values = new Map<string, unknown>();
  return {
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => values.set(key, value),
  };
};

const createManager = () => new SkillManager(() => createStore() as never);

const epermError = (syscall: string, target: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`EPERM: operation not permitted, ${syscall} '${target}'`), {
    code: 'EPERM',
    errno: -4048,
    syscall,
  });

type TempLayout = {
  tempRoot: string;
  bundledSkill: string;
  userSkill: string;
  userRoot: string;
  statePath: string;
  markerPath: string;
};

/** repository 通道布局：app/SKILLs 为内置源，user/SKILLs 为落位根。 */
const setupRepository = (prefix: string, bundledContent: string, userContent?: string): TempLayout => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledSkill = path.join(electronMocks.appPath, 'SKILLs', 'weather');
  const userRoot = path.join(electronMocks.userData, 'SKILLs');
  const userSkill = path.join(userRoot, 'weather');
  fs.mkdirSync(bundledSkill, { recursive: true });
  fs.writeFileSync(path.join(bundledSkill, 'SKILL.md'), bundledContent);
  fs.writeFileSync(
    path.join(electronMocks.appPath, 'SKILLs', 'skills.config.json'),
    JSON.stringify({ defaults: { weather: {} } }),
  );
  if (userContent !== undefined) {
    fs.mkdirSync(userSkill, { recursive: true });
    fs.writeFileSync(path.join(userSkill, 'SKILL.md'), userContent);
  }
  return {
    tempRoot,
    bundledSkill,
    userSkill,
    userRoot,
    statePath: path.join(electronMocks.userData, 'openclaw', 'generated', 'repository-bundled-skill-state.json'),
    markerPath: path.join(userRoot, '.sync-failures.json'),
  };
};

const readState = (statePath: string): Record<string, { fingerprint: string }> =>
  fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};

const readMarker = (markerPath: string): { updatedAt: string; failures: Array<Record<string, unknown>> } | null =>
  fs.existsSync(markerPath) ? JSON.parse(fs.readFileSync(markerPath, 'utf8')) : null;

const OLD_MD = '---\nname: weather\nversion: 1.0.0\n---\nold version\n';
const NEW_MD = '---\nname: weather\nversion: 2.0.0\n---\nnew version\n';

// a) rename 第一次 EPERM、第二次成功 → 重试后正常落位。
test('repository sync: rename EPERM on first attempt succeeds on retry', async () => {
  const layout = setupRepository('nextclaw-sync-retry-', NEW_MD, OLD_MD);
  try {
    const originalRename = fs.promises.rename.bind(fs.promises);
    let stagingAttempts = 0;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith('.repository-staging')) {
        stagingAttempts += 1;
        if (stagingAttempts === 1) throw epermError('rename', String(from));
      }
      return originalRename(from, to);
    });

    await createManager().syncBundledSkillsToUserData();

    expect(stagingAttempts).toBe(2);
    expect(fs.readFileSync(path.join(layout.userSkill, 'SKILL.md'), 'utf8')).toContain('new version');
    expect(readState(layout.statePath).weather?.fingerprint).toBeTruthy();
    expect(readMarker(layout.markerPath)).toBeNull();
    expect(fs.existsSync(`${layout.userSkill}.repository-staging`)).toBe(false);
    expect(fs.existsSync(`${layout.userSkill}.repository-backup`)).toBe(false);
  } finally {
    fs.rmSync(layout.tempRoot, { recursive: true, force: true });
  }
});

// b-1) target→backup rename 穷尽 EPERM → 逐文件覆盖降级成功，指纹更新、无失败标记。
test('repository sync: exhausted backup rename falls back to per-file overwrite', async () => {
  const layout = setupRepository('nextclaw-sync-fallback-backup-', NEW_MD, OLD_MD);
  try {
    const originalRename = fs.promises.rename.bind(fs.promises);
    let blockedRenames = 0;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.repository-backup')) {
        blockedRenames += 1;
        throw epermError('rename', String(from));
      }
      return originalRename(from, to);
    });

    await createManager().syncBundledSkillsToUserData();

    expect(blockedRenames).toBeGreaterThanOrEqual(6); // SKILL_DIR_RENAME_ATTEMPTS on win32
    expect(fs.readFileSync(path.join(layout.userSkill, 'SKILL.md'), 'utf8')).toContain('new version');
    expect(readState(layout.statePath).weather?.fingerprint).toBeTruthy();
    expect(readMarker(layout.markerPath)).toBeNull();
    expect(fs.existsSync(`${layout.userSkill}.repository-staging`)).toBe(false);
  } finally {
    fs.rmSync(layout.tempRoot, { recursive: true, force: true });
  }
});

// b-2) staging→target rename 穷尽 EPERM（backup 已成功挪走）→ 降级落到空目标并清理 backup。
test('repository sync: exhausted landing rename falls back and clears the backup', async () => {
  const layout = setupRepository('nextclaw-sync-fallback-land-', NEW_MD, OLD_MD);
  try {
    const originalRename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith('.repository-staging')) {
        throw epermError('rename', String(from));
      }
      return originalRename(from, to);
    });

    await createManager().syncBundledSkillsToUserData();

    expect(fs.readFileSync(path.join(layout.userSkill, 'SKILL.md'), 'utf8')).toContain('new version');
    expect(readState(layout.statePath).weather?.fingerprint).toBeTruthy();
    expect(readMarker(layout.markerPath)).toBeNull();
    expect(fs.existsSync(`${layout.userSkill}.repository-backup`)).toBe(false);
    expect(fs.existsSync(`${layout.userSkill}.repository-staging`)).toBe(false);
  } finally {
    fs.rmSync(layout.tempRoot, { recursive: true, force: true });
  }
});

// c) 降级逐文件也失败 → 失败标记写入、结构化 console.error、state 不含假指纹、
//    旧目录不被过期清理误删；恢复后再次同步成功 → 标记清除、指纹补写。
test('repository sync: total failure records marker, keeps state honest, clears on later success', async () => {
  const layout = setupRepository('nextclaw-sync-total-failure-', NEW_MD, OLD_MD);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const originalRename = fs.promises.rename.bind(fs.promises);
    const originalCopyFile = fs.promises.copyFile.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.repository-backup') || String(from).endsWith('.repository-staging')) {
        throw epermError('rename', String(from));
      }
      return originalRename(from, to);
    });
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (from, to, mode) => {
      if (String(to).endsWith(path.join('weather', 'SKILL.md'))) {
        throw epermError('copyfile', String(to));
      }
      return originalCopyFile(from, to, mode as never);
    });

    await createManager().syncBundledSkillsToUserData();

    // 旧副本原样保留（既未被覆盖，也未被「过期受管技能」清理误删）。
    expect(fs.readFileSync(path.join(layout.userSkill, 'SKILL.md'), 'utf8')).toContain('old version');
    // state 不含 weather 的任何指纹——下一轮必然重试，不会 unchanged 误判。
    expect(readState(layout.statePath).weather).toBeUndefined();
    // 持久失败标记：技能 id / 阶段 / 错误码 / 失败文件清单 / 时间戳。
    const marker = readMarker(layout.markerPath);
    expect(marker).not.toBeNull();
    expect(marker!.failures).toHaveLength(1);
    expect(marker!.failures[0]).toMatchObject({ skillId: 'weather', channel: 'repository', stage: 'file-fallback', code: 'EPERM' });
    expect((marker!.failures[0].failedFiles as Array<{ file: string }>).map(f => f.file)).toContain('SKILL.md');
    expect(typeof marker!.updatedAt).toBe('string');
    // 结构化 console.error 摘要。
    const summaryCall = errorSpy.mock.calls.find(call => String(call[0]).includes('bundled skill sync FAILED'));
    expect(summaryCall).toBeTruthy();
    const summary = JSON.parse(String(summaryCall![1]));
    expect(summary).toMatchObject({ skillId: 'weather', channel: 'repository', stage: 'file-fallback', code: 'EPERM', failedFileCount: 1 });

    // 句柄释放后（去掉 mock）再次同步：成功、补写指纹、清除失败标记。
    vi.restoreAllMocks();
    errorSpy.mockClear();
    await createManager().syncBundledSkillsToUserData();

    expect(fs.readFileSync(path.join(layout.userSkill, 'SKILL.md'), 'utf8')).toContain('new version');
    expect(readState(layout.statePath).weather?.fingerprint).toBeTruthy();
    expect(readMarker(layout.markerPath)).toBeNull();
  } finally {
    fs.rmSync(layout.tempRoot, { recursive: true, force: true });
  }
});

// d) 降级路径保留用户凭据 .env / accounts.json，并删除 staging 没有的受管文件。
test('repository sync: file-level fallback preserves .env and accounts.json and prunes stale managed files', async () => {
  const layout = setupRepository('nextclaw-sync-credentials-', NEW_MD, OLD_MD);
  try {
    fs.writeFileSync(path.join(layout.userSkill, '.env'), 'API_KEY=user-secret\n');
    fs.writeFileSync(path.join(layout.userSkill, 'accounts.json'), '{"token":"user-token"}');
    fs.writeFileSync(path.join(layout.userSkill, 'stale-managed.md'), 'obsolete managed content');
    fs.mkdirSync(path.join(layout.userSkill, 'stale-dir'), { recursive: true });
    fs.writeFileSync(path.join(layout.userSkill, 'stale-dir', 'leftover.txt'), 'obsolete');
    // 内置源也带一份 .env（产品默认值）——降级必须以用户备份为准。
    fs.writeFileSync(path.join(layout.bundledSkill, '.env'), 'API_KEY=bundled-default\n');

    const originalRename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.repository-backup')) {
        throw epermError('rename', String(from));
      }
      return originalRename(from, to);
    });

    await createManager().syncBundledSkillsToUserData();

    expect(fs.readFileSync(path.join(layout.userSkill, 'SKILL.md'), 'utf8')).toContain('new version');
    expect(fs.readFileSync(path.join(layout.userSkill, '.env'), 'utf8')).toBe('API_KEY=user-secret\n');
    expect(fs.readFileSync(path.join(layout.userSkill, 'accounts.json'), 'utf8')).toBe('{"token":"user-token"}');
    expect(fs.existsSync(path.join(layout.userSkill, 'stale-managed.md'))).toBe(false);
    expect(fs.existsSync(path.join(layout.userSkill, 'stale-dir'))).toBe(false);
    expect(readMarker(layout.markerPath)).toBeNull();
  } finally {
    fs.rmSync(layout.tempRoot, { recursive: true, force: true });
  }
});

// e) 正常路径零回归：全新安装、二次启动 unchanged、凭据保留、config 落位、无标记。
test('repository sync: happy path is unchanged (fresh install, second run no-op, credentials kept)', async () => {
  const layout = setupRepository('nextclaw-sync-happy-', NEW_MD);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const manager = createManager();
    await manager.syncBundledSkillsToUserData();

    expect(fs.readFileSync(path.join(layout.userSkill, 'SKILL.md'), 'utf8')).toContain('new version');
    expect(fs.existsSync(path.join(layout.userRoot, 'skills.config.json'))).toBe(true);
    const firstState = readState(layout.statePath);
    expect(firstState.weather?.fingerprint).toBeTruthy();

    // 用户凭据 + 二次启动：unchanged，不重物化，state 指纹不变。
    fs.writeFileSync(path.join(layout.userSkill, '.env'), 'API_KEY=user-secret\n');
    const renameSpy = vi.spyOn(fs.promises, 'rename');
    await manager.syncBundledSkillsToUserData();
    const skillRenames = renameSpy.mock.calls.filter(([from]) => String(from).includes('weather'));
    expect(skillRenames).toHaveLength(0);
    expect(readState(layout.statePath)).toEqual(firstState);
    expect(fs.readFileSync(path.join(layout.userSkill, '.env'), 'utf8')).toBe('API_KEY=user-secret\n');
    expect(readMarker(layout.markerPath)).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
  } finally {
    fs.rmSync(layout.tempRoot, { recursive: true, force: true });
  }
});

// 同族缺陷：OpenClaw 通道 rename 穷尽 EPERM → 逐文件降级成功。
test('openclaw sync: exhausted rename falls back to per-file overwrite', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-sync-openclaw-fallback-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'weather');
  const userRoot = path.join(electronMocks.userData, 'SKILLs');
  const targetSkill = path.join(userRoot, 'weather');
  const statePath = path.join(electronMocks.userData, 'openclaw', 'generated', 'bundled-skill-state.json');
  const markerPath = path.join(userRoot, '.sync-failures.json');
  try {
    fs.mkdirSync(path.join(electronMocks.appPath, 'SKILLs'), { recursive: true });
    fs.writeFileSync(path.join(electronMocks.appPath, 'SKILLs', 'skills.config.json'), JSON.stringify({ defaults: {} }));
    fs.mkdirSync(sourceSkill, { recursive: true });
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: weather\n---\nworking version\n');
    const manager = createManager();
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: weather\n---\nnew version\n');

    const originalRename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.openclaw-backup') || String(from).endsWith('.openclaw-staging')) {
        throw epermError('rename', String(from));
      }
      return originalRename(from, to);
    });
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);

    expect(fs.readFileSync(path.join(targetSkill, 'SKILL.md'), 'utf8')).toContain('new version');
    expect(readState(statePath).weather?.fingerprint).toBeTruthy();
    expect(readMarker(markerPath)).toBeNull();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// 同族缺陷：OpenClaw 通道降级也失败 → 标记 + 旧副本保留 + 旧所有权状态保留（既有语义）。
test('openclaw sync: total failure records marker and retains the old managed copy', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-sync-openclaw-failure-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'weather');
  const userRoot = path.join(electronMocks.userData, 'SKILLs');
  const targetSkill = path.join(userRoot, 'weather');
  const statePath = path.join(electronMocks.userData, 'openclaw', 'generated', 'bundled-skill-state.json');
  const markerPath = path.join(userRoot, '.sync-failures.json');
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    fs.mkdirSync(path.join(electronMocks.appPath, 'SKILLs'), { recursive: true });
    fs.writeFileSync(path.join(electronMocks.appPath, 'SKILLs', 'skills.config.json'), JSON.stringify({ defaults: {} }));
    fs.mkdirSync(sourceSkill, { recursive: true });
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: weather\n---\nworking version\n');
    const manager = createManager();
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: weather\n---\nnew version\n');

    const originalRename = fs.promises.rename.bind(fs.promises);
    const originalCopyFile = fs.promises.copyFile.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.openclaw-backup') || String(from).endsWith('.openclaw-staging')) {
        throw epermError('rename', String(from));
      }
      return originalRename(from, to);
    });
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (from, to, mode) => {
      if (String(to).endsWith(path.join('weather', 'SKILL.md'))) {
        throw epermError('copyfile', String(to));
      }
      return originalCopyFile(from, to, mode as never);
    });
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);

    expect(fs.readFileSync(path.join(targetSkill, 'SKILL.md'), 'utf8')).toContain('working version');
    // 旧副本原样在位 → 既有 retain 语义保留旧所有权指纹（不是把新源指纹当已同步）。
    expect(Object.keys(readState(statePath))).toEqual(['weather']);
    const marker = readMarker(markerPath);
    expect(marker).not.toBeNull();
    expect(marker!.failures[0]).toMatchObject({ skillId: 'weather', channel: 'openclaw', stage: 'file-fallback', code: 'EPERM' });
    const summaryCall = errorSpy.mock.calls.find(call => String(call[0]).includes('bundled skill sync FAILED'));
    expect(summaryCall).toBeTruthy();
    expect(JSON.parse(String(summaryCall![1]))).toMatchObject({ skillId: 'weather', channel: 'openclaw', failedFileCount: 1 });
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
