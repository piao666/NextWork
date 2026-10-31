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

import { __skillManagerTestUtils, SkillManager } from './skillManager';

const {
  parseFrontmatter,
  isTruthy,
  extractDescription,
  sanitizeZipEntryPermissions,
  getSkillScriptRuntimeCandidates,
  canonicalSkillKey,
  normalizeSkillIdentity,
  reserveSkillIdentity,
  selectUpgradeCandidate,
  buildOpenClawSkillCatalogEntries,
  fingerprintSkillDirectory,
  isPathInsideRealRoot,
  isSkillPlatformCompatible,
  buildOpenClawSkillVisibilityIndex,
  resolveOpenClawModelVisibility,
  isSkillEligibleForDefaultMaterialization,
  isLegacyOpenClawBundledCopy,
  isPlaceholderSource,
  isNpmPackageSpec,
} = __skillManagerTestUtils;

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

test('repository bundled sync replaces a pre-existing local collision', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-repository-collision-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledSkill = path.join(electronMocks.appPath, 'SKILLs', 'weather');
  const userSkill = path.join(electronMocks.userData, 'SKILLs', 'weather');

  try {
    fs.mkdirSync(bundledSkill, { recursive: true });
    fs.mkdirSync(userSkill, { recursive: true });
    fs.writeFileSync(path.join(bundledSkill, 'SKILL.md'), '---\nname: weather\nversion: 2.0.0\n---\nbundled\n');
    fs.writeFileSync(path.join(userSkill, 'SKILL.md'), '---\nname: weather\nversion: 1.0.0\n---\nuser content\n');
    fs.writeFileSync(path.join(userSkill, '.env'), 'API_KEY=user-secret\n');
    fs.writeFileSync(path.join(electronMocks.appPath, 'SKILLs', 'skills.config.json'), JSON.stringify({ defaults: { weather: {} } }));
    const manager = new SkillManager(() => createStore() as never);

    await manager.syncBundledSkillsToUserData();

    expect(fs.readFileSync(path.join(userSkill, 'SKILL.md'), 'utf8')).toContain('bundled');
    expect(fs.readFileSync(path.join(userSkill, '.env'), 'utf8')).toBe('API_KEY=user-secret\n');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('deleteSkill removes the discovered directory after its frontmatter name changes', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-delete-discovered-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const actualSkillDir = path.join(electronMocks.userData, 'SKILLs', 'legacy-folder');
  const store = createStore();

  try {
    fs.mkdirSync(actualSkillDir, { recursive: true });
    fs.writeFileSync(path.join(actualSkillDir, 'SKILL.md'), '---\nname: renamed-skill\n---\ncontent\n');
    const manager = new SkillManager(() => store as never);

    await manager.deleteSkill('renamed-skill');

    expect(fs.existsSync(actualSkillDir)).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('failed OpenClaw refresh restores the old target and retains its ownership state', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-openclaw-refresh-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  fs.mkdirSync(path.join(electronMocks.appPath, 'SKILLs'), { recursive: true });
  fs.writeFileSync(
    path.join(electronMocks.appPath, 'SKILLs', 'skills.config.json'),
    JSON.stringify({ defaults: {} }),
  );
  electronMocks.userData = path.join(tempRoot, 'user');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'weather');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'weather');

  try {
    fs.mkdirSync(sourceSkill, { recursive: true });
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: weather\n---\nworking version\n');
    const manager = new SkillManager(() => createStore() as never);
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: weather\n---\nnew version\n');

    const originalRename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation((from, to) => {
      if (String(from).endsWith('.openclaw-staging')) {
        return Promise.reject(new Error('simulated refresh failure'));
      }
      return originalRename(from, to);
    });
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);

    expect(fs.readFileSync(path.join(targetSkill, 'SKILL.md'), 'utf8')).toContain('working version');
    const statePath = path.join(electronMocks.userData, 'openclaw', 'generated', 'bundled-skill-state.json');
    expect(Object.keys(JSON.parse(fs.readFileSync(statePath, 'utf8')))).toEqual(['weather']);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('OpenClaw bundled sync skips skills already owned by the repository', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-openclaw-repository-overlap-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const repositorySkill = path.join(electronMocks.appPath, 'SKILLs', 'weather');
  const runtimeSkill = path.join(tempRoot, 'runtime', 'skills', 'weather');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'weather');

  try {
    fs.mkdirSync(repositorySkill, { recursive: true });
    fs.mkdirSync(runtimeSkill, { recursive: true });
    fs.writeFileSync(path.join(repositorySkill, 'SKILL.md'), '---\nname: weather\n---\nrepository\n');
    fs.writeFileSync(path.join(runtimeSkill, 'SKILL.md'), '---\nname: weather\n---\nruntime\n');
    fs.writeFileSync(
      path.join(electronMocks.appPath, 'SKILLs', 'skills.config.json'),
      JSON.stringify({ defaults: { weather: {} } }),
    );
    const manager = new SkillManager(() => createStore() as never);

    await manager.syncBundledSkillsToUserData();
    await manager.syncOpenClawBundledSkillsToUserData(path.join(tempRoot, 'runtime'));

    expect(fs.readFileSync(path.join(targetSkill, 'SKILL.md'), 'utf8')).toContain('repository');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('repository bundled sync does not install a skill disabled by default', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-disabled-bundled-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledRoot = path.join(electronMocks.appPath, 'SKILLs');
  const sourceSkill = path.join(bundledRoot, 'disabled-skill');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'disabled-skill');

  try {
    fs.mkdirSync(sourceSkill, { recursive: true });
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: disabled-skill\n---\n');
    fs.writeFileSync(
      path.join(bundledRoot, 'skills.config.json'),
      JSON.stringify({ defaults: { 'disabled-skill': { enabled: false } } }),
    );

    const manager = new SkillManager(() => createStore() as never);
    await manager.syncBundledSkillsToUserData();

    expect(fs.existsSync(targetSkill)).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('OpenClaw bundled sync does not install a skill with a missing binary', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-missing-bin-bundled-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledRoot = path.join(electronMocks.appPath, 'SKILLs');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'missing-bin-skill');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'missing-bin-skill');

  try {
    fs.mkdirSync(bundledRoot, { recursive: true });
    fs.writeFileSync(path.join(bundledRoot, 'skills.config.json'), JSON.stringify({ defaults: {} }));
    fs.mkdirSync(sourceSkill, { recursive: true });
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: missing-bin-skill\n---\n');
    fs.writeFileSync(
      path.join(sourceSkill, 'openclaw.skill.json'),
      JSON.stringify({ requires: { bins: ['definitely-not-installed-nextwork-test-bin'] } }),
    );

    const manager = new SkillManager(() => createStore() as never);
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);

    expect(fs.existsSync(targetSkill)).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('OpenClaw bundled sync removes an unchanged managed skill that becomes platform-incompatible', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-openclaw-platform-cleanup-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledRoot = path.join(electronMocks.appPath, 'SKILLs');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'platform-only');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'platform-only');

  try {
    fs.mkdirSync(bundledRoot, { recursive: true });
    fs.writeFileSync(path.join(bundledRoot, 'skills.config.json'), JSON.stringify({ defaults: {} }));
    fs.mkdirSync(sourceSkill, { recursive: true });
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: platform-only\n---\ncontent\n');
    const manager = new SkillManager(() => createStore() as never);
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);
    expect(fs.existsSync(targetSkill)).toBe(true);

    const incompatiblePlatform: NodeJS.Platform = process.platform === 'darwin' ? 'win32' : 'darwin';
    fs.writeFileSync(
      path.join(sourceSkill, 'openclaw.skill.json'),
      JSON.stringify({ os: [incompatiblePlatform] }),
    );
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);

    expect(fs.existsSync(targetSkill)).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});


// 2026-10-31 现场：runtime 内置技能（healthcheck / meme-maker / node-connect / notion）
// 物化进 userData 之后，列表里仍带垃圾桶，点下去被 deleteSkill 拒掉并弹出英文原文。
// 根因：listSkills 判 isBuiltIn 时漏了 openClawBundledSkillIds，与 deleteSkill 的拦截口径不同源。
test('OpenClaw bundled skills are listed as built-in so the UI hides delete', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-openclaw-builtin-flag-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledRoot = path.join(electronMocks.appPath, 'SKILLs');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'healthcheck');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'healthcheck');

  try {
    fs.mkdirSync(bundledRoot, { recursive: true });
    fs.writeFileSync(path.join(bundledRoot, 'skills.config.json'), JSON.stringify({ defaults: {} }));
    fs.mkdirSync(sourceSkill, { recursive: true });
    fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: healthcheck\n---\ncontent\n');

    const manager = new SkillManager(() => createStore() as never);
    await manager.syncOpenClawBundledSkillsToUserData(runtimeRoot);

    expect(fs.existsSync(targetSkill)).toBe(true);
    expect(manager.listSkills()).toMatchObject([{ skillKey: 'healthcheck', isBuiltIn: true }]);
    await expect(manager.deleteSkill('healthcheck')).rejects.toThrow('Built-in skills cannot be deleted');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('legacy OpenClaw copies are removable only without marketplace provenance', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-legacy-bundled-'));
  const sourceDir = path.join(tempRoot, 'source');
  const targetDir = path.join(tempRoot, 'target');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });

  try {
    fs.writeFileSync(path.join(sourceDir, 'SKILL.md'), '---\nname: legacy\n---\n');
    fs.writeFileSync(path.join(sourceDir, 'openclaw.skill.json'), '{}');
    fs.writeFileSync(
      path.join(targetDir, 'SKILL.md'),
      '---\nname: legacy\nmetadata: { openclaw: { requires: { bins: [missing] } } }\n---\n',
    );
    expect(isLegacyOpenClawBundledCopy(targetDir, sourceDir)).toBe(true);

    fs.writeFileSync(path.join(targetDir, '_meta.json'), '{}');
    expect(isLegacyOpenClawBundledCopy(targetDir, sourceDir)).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// 2026-10-29 现场回归：apple-notes / apple-reminders / github 从技能市场装完之后，
// 下一次启动被 `remove-legacy` 整目录删掉，界面「已安装 119 → 115」。
// 有市场来源绑定的技能一律不许走 legacy 清理。
const prepareMarketplaceInstalledSkill = (): {
  runtimeRoot: string;
  targetSkill: string;
  exists: () => boolean;
  cleanup: () => void;
} => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-marketplace-legacy-keep-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledRoot = path.join(electronMocks.appPath, 'SKILLs');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'apple-notes');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'apple-notes');

  fs.mkdirSync(bundledRoot, { recursive: true });
  fs.writeFileSync(path.join(bundledRoot, 'skills.config.json'), JSON.stringify({ defaults: {} }));
  fs.mkdirSync(sourceSkill, { recursive: true });
  fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: apple-notes\n---\nbundled\n');
  // 源技能不满足运行时依赖 ⇒ 走 ineligible 分支（legacy 清理只在那一支里）
  fs.writeFileSync(
    path.join(sourceSkill, 'openclaw.skill.json'),
    JSON.stringify({ requires: { bins: ['definitely-not-installed-nextwork-test-bin'] } }),
  );
  // 落地目录长得跟「legacy OpenClaw 拷贝」一模一样：没有 openclaw.skill.json / _meta.json，
  // SKILL.md 的 frontmatter 带 metadata.openclaw —— 这正是市场包的形态。
  fs.mkdirSync(targetSkill, { recursive: true });
  fs.writeFileSync(
    path.join(targetSkill, 'SKILL.md'),
    '---\nname: apple-notes\nmetadata: { openclaw: { requires: { bins: [missing] } } }\n---\nmarketplace copy\n',
  );

  return {
    runtimeRoot,
    targetSkill,
    exists: () => fs.existsSync(targetSkill),
    cleanup: () => fs.rmSync(tempRoot, { recursive: true, force: true }),
  };
};

test('OpenClaw sync keeps an ineligible skill that was installed from the marketplace', async () => {
  const scenario = prepareMarketplaceInstalledSkill();
  try {
    const store = createStore();
    store.set('skills_state', {
      'apple-notes': {
        marketplaceId: 'apple-notes',
        sourceUrl: 'https://ydschool-video.nosdn.127.net/1775027171851apple-notes.zip',
      },
    });
    const manager = new SkillManager(() => store as never);
    await manager.syncOpenClawBundledSkillsToUserData(scenario.runtimeRoot);

    expect(scenario.exists()).toBe(true);
  } finally {
    scenario.cleanup();
  }
});

test('OpenClaw sync still reaps a legacy copy with no marketplace provenance', async () => {
  const scenario = prepareMarketplaceInstalledSkill();
  try {
    const store = createStore();
    store.set('skills_state', {});
    const manager = new SkillManager(() => store as never);
    await manager.syncOpenClawBundledSkillsToUserData(scenario.runtimeRoot);

    expect(scenario.exists()).toBe(false);
  } finally {
    scenario.cleanup();
  }
});

test('OpenClaw sync keeps a marketplace skill the user turned off', async () => {
  // 走的是同一个 ineligible 分支的另一半（`!enabled`）：用户手动关掉的、
  // 但确实是从市场装来的技能，同样不许被当成遗留拷贝删掉。
  const scenario = prepareMarketplaceInstalledSkill();
  try {
    const store = createStore();
    store.set('skills_state', {
      'apple-notes': { enabled: false, marketplaceId: 'apple-notes' },
    });
    const manager = new SkillManager(() => store as never);
    await manager.syncOpenClawBundledSkillsToUserData(scenario.runtimeRoot);

    expect(scenario.exists()).toBe(true);
  } finally {
    scenario.cleanup();
  }
});
// 2026-10-30：`remove-legacy` 之外的第二条误删出口 —— 阶段 3 的「上一轮我们管理过、
// 这一轮没接管」的清理循环。它只比对指纹，而市场包与 runtime 技能同源同版本时内容逐字节一致，
// 指纹必然相等，于是「源技能从 runtime 掉了」和「用户从市场装了一份拷贝」被混为一谈。
const prepareManagedCopySkill = (): {
  runtimeRoot: string;
  sourceSkill: string;
  targetSkill: string;
  exists: () => boolean;
  cleanup: () => void;
} => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-stale-managed-keep-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const bundledRoot = path.join(electronMocks.appPath, 'SKILLs');
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const sourceSkill = path.join(runtimeRoot, 'skills', 'blogwatcher');
  const targetSkill = path.join(electronMocks.userData, 'SKILLs', 'blogwatcher');

  fs.mkdirSync(bundledRoot, { recursive: true });
  fs.writeFileSync(path.join(bundledRoot, 'skills.config.json'), JSON.stringify({ defaults: {} }));
  fs.mkdirSync(sourceSkill, { recursive: true });
  fs.writeFileSync(path.join(sourceSkill, 'SKILL.md'), '---\nname: blogwatcher\n---\nruntime\n');
  // requires 为空 ⇒ eligible ⇒ 第一轮会被正常 materialize 到 canonical root
  fs.writeFileSync(path.join(sourceSkill, 'openclaw.skill.json'), JSON.stringify({ requires: {} }));

  return {
    runtimeRoot,
    sourceSkill,
    targetSkill,
    exists: () => fs.existsSync(targetSkill),
    cleanup: () => fs.rmSync(tempRoot, { recursive: true, force: true }),
  };
};

test('OpenClaw sync keeps a stale managed copy that carries marketplace provenance', async () => {
  const scenario = prepareManagedCopySkill();
  try {
    const store = createStore();
    const manager = new SkillManager(() => store as never);
    // 第一轮：runtime 里有 blogwatcher，正常铺到 SKILLs/ 并把指纹记进 bundled-skill-state.json
    await manager.syncOpenClawBundledSkillsToUserData(scenario.runtimeRoot);
    expect(scenario.exists()).toBe(true);

    // 一、重新登录后 runtime 里没了这个技能（源被引擎侧下架）
    fs.rmSync(scenario.sourceSkill, { recursive: true, force: true });
    // 二、用户此前从市场装过同源同版本的它，skills_state 里有来源绑定
    store.set('skills_state', { blogwatcher: { marketplaceId: 'blogwatcher' } });

    await manager.syncOpenClawBundledSkillsToUserData(scenario.runtimeRoot);

    expect(scenario.exists()).toBe(true);
  } finally {
    scenario.cleanup();
  }
});

test('OpenClaw sync still reaps a stale managed copy with no marketplace provenance', async () => {
  // 反证：清理循环本身必须还工作，否则就是靠「一刀切不删」蒙混过关。
  const scenario = prepareManagedCopySkill();
  try {
    const store = createStore();
    const manager = new SkillManager(() => store as never);
    await manager.syncOpenClawBundledSkillsToUserData(scenario.runtimeRoot);
    expect(scenario.exists()).toBe(true);

    fs.rmSync(scenario.sourceSkill, { recursive: true, force: true });
    store.set('skills_state', {});

    await manager.syncOpenClawBundledSkillsToUserData(scenario.runtimeRoot);

    expect(scenario.exists()).toBe(false);
  } finally {
    scenario.cleanup();
  }
});


test('sanitizeZipEntryPermissions makes zip directories writable before extraction', () => {
  const entry = {
    fileName: 'remote-skill/product-optimization/',
    externalFileAttributes: 0o040000 << 16,
    versionMadeBy: 3 << 8,
  };

  sanitizeZipEntryPermissions(entry);

  expect((entry.externalFileAttributes >> 16) & 0o777).toBe(0o755);
});

test('default materialization excludes disabled and unmet runtime requirements', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-materialization-eligibility-'));
  const skillDir = path.join(tempRoot, 'skill');
  fs.mkdirSync(skillDir, { recursive: true });

  try {
    fs.writeFileSync(
      path.join(skillDir, 'openclaw.skill.json'),
      JSON.stringify({ requires: { bins: ['required-bin'], anyBins: ['one', 'two'], env: ['TOKEN'] } }),
    );
    const available = new Set(['required-bin', 'two']);
    expect(isSkillEligibleForDefaultMaterialization(
      skillDir,
      { TOKEN: 'configured' },
      command => available.has(command),
    )).toBe(true);
    expect(isSkillEligibleForDefaultMaterialization(
      skillDir,
      {},
      command => available.has(command),
    )).toBe(false);
    expect(isSkillEligibleForDefaultMaterialization(
      skillDir,
      { TOKEN: 'configured' },
      command => command === 'required-bin',
    )).toBe(false);

    fs.writeFileSync(
      path.join(skillDir, 'openclaw.skill.json'),
      JSON.stringify({ always: true, requires: { bins: ['missing'] } }),
    );
    expect(isSkillEligibleForDefaultMaterialization(skillDir, {}, () => false)).toBe(true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('platform-incompatible skills are not listed on the current platform', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-platform-skill-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const incompatiblePlatform: NodeJS.Platform = process.platform === 'darwin' ? 'win32' : 'darwin';
  const bundledRoot = path.join(electronMocks.appPath, 'SKILLs');
  const skillDir = path.join(electronMocks.userData, 'SKILLs', 'platform-only');

  try {
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(bundledRoot, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: platform-only\n---\n');
    fs.writeFileSync(
      path.join(skillDir, 'openclaw.skill.json'),
      JSON.stringify({ os: [incompatiblePlatform] }),
    );
    const manager = new SkillManager(() => createStore() as never);

    expect(isSkillPlatformCompatible(skillDir)).toBe(false);
    expect(manager.listSkills()).toEqual([]);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('sanitizeZipEntryPermissions keeps executable script files executable', () => {
  const entry = {
    fileName: 'remote-skill/product-optimization/scripts/run.sh',
    externalFileAttributes: (0o100000 | 0o700) << 16,
    versionMadeBy: 3 << 8,
  };

  sanitizeZipEntryPermissions(entry);

  expect((entry.externalFileAttributes >> 16) & 0o777).toBe(0o755);
});

test('canonicalSkillKey normalizes the frontmatter name and falls back to directory basename', () => {
  expect(canonicalSkillKey('  My Skill / V2  ', 'ignored')).toBe('my-skill-v2');
  expect(canonicalSkillKey(' ', 'Archive Folder')).toBe('archive-folder');
  expect(canonicalSkillKey('公文写作', 'official-doc-formatter')).toBe('official-doc-formatter');
});

test('canonicalSkillKey preserves distinct Unicode identities when no ASCII id exists', () => {
  expect(canonicalSkillKey('公文写作', '公文写作')).toBe('公文写作');
  expect(canonicalSkillKey('数据分析', '数据分析')).toBe('数据分析');
  expect(canonicalSkillKey('ＡＩ  助手', 'ＡＩ  助手')).toBe('ai-助手');
  expect(canonicalSkillKey('公文 AI', '公文 AI')).toBe('公文-ai');
  expect(canonicalSkillKey('公文 AI', 'official-ai')).toBe('official-ai');
  expect(canonicalSkillKey('公文写作', 'skill')).toBe('公文写作');
  expect(canonicalSkillKey('✨', '✨')).toMatch(/^skill-[a-f0-9]{24}$/);
  expect(canonicalSkillKey('✨', 'skill')).toBe(canonicalSkillKey('✨', '✨'));
  expect(canonicalSkillKey('✨', 'skill')).not.toBe(canonicalSkillKey('🔥', 'skill'));
  expect(canonicalSkillKey('AI ✨', 'skill')).not.toBe(canonicalSkillKey('AI 🔥', 'skill'));
  expect(canonicalSkillKey('公文写作', '公文写作')).not.toBe(
    canonicalSkillKey('数据分析', '数据分析'),
  );
  expect(canonicalSkillKey('公文 AI', '公文 AI')).not.toBe(
    canonicalSkillKey('数据 AI', '数据 AI'),
  );
});

test('normalizeSkillIdentity uses the skill key instead of the install directory', () => {
  expect(normalizeSkillIdentity('Web Search', 'repo-main')).toBe('web-search');
});

test('reserveSkillIdentity rejects the same logical skill under a suffixed directory', () => {
  const identities = new Set<string>();
  expect(reserveSkillIdentity(identities, 'Web Search', 'web-search')).toBe(true);
  expect(reserveSkillIdentity(identities, 'web-search', 'web-search-1')).toBe(false);
});

test('repository skill identity wins a collision with an OpenClaw bundled skill', () => {
  const identities = new Set<string>();

  expect(reserveSkillIdentity(identities, 'Weather', 'weather')).toBe(true);
  expect(reserveSkillIdentity(identities, 'weather', 'openclaw-weather')).toBe(false);
});

test('canonical migration deletes redundant directories and keeps the newest skill', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-canonical-duplicate-'));
  electronMocks.userData = path.join(tempRoot, 'user');
  const skillsRoot = path.join(electronMocks.userData, 'SKILLs');
  const olderDir = path.join(skillsRoot, 'weather-old');
  const newerDir = path.join(skillsRoot, 'weather-copy');

  try {
    fs.mkdirSync(olderDir, { recursive: true });
    fs.mkdirSync(newerDir, { recursive: true });
    fs.writeFileSync(path.join(olderDir, 'SKILL.md'), '---\nname: weather\nversion: 1.0.0\n---\nold\n');
    fs.writeFileSync(path.join(newerDir, 'SKILL.md'), '---\nname: Weather\nversion: 2.0.0\n---\nnew\n');
    const manager = new SkillManager(() => createStore() as never);

    manager.migrateToCanonicalDirectoryLayout();

    const canonicalDir = path.join(skillsRoot, 'weather');
    expect(fs.readFileSync(path.join(canonicalDir, 'SKILL.md'), 'utf8')).toContain('new');
    expect(fs.existsSync(olderDir)).toBe(false);
    expect(fs.existsSync(newerDir)).toBe(false);
    expect(fs.existsSync(path.join(electronMocks.userData, 'skill-migration-backups'))).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('canonical migration keeps distinct Chinese skills and deduplicates matching names', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-canonical-unicode-'));
  electronMocks.userData = path.join(tempRoot, 'user');
  const skillsRoot = path.join(electronMocks.userData, 'SKILLs');
  const olderDocumentDir = path.join(skillsRoot, '公文写作-旧');
  const newerDocumentDir = path.join(skillsRoot, '公文写作-新');
  const analysisDir = path.join(skillsRoot, '数据分析');

  try {
    fs.mkdirSync(olderDocumentDir, { recursive: true });
    fs.mkdirSync(newerDocumentDir, { recursive: true });
    fs.mkdirSync(analysisDir, { recursive: true });
    fs.writeFileSync(
      path.join(olderDocumentDir, 'SKILL.md'),
      '---\nname: 公文写作\nversion: 1.0.0\n---\nold document\n',
    );
    fs.writeFileSync(
      path.join(newerDocumentDir, 'SKILL.md'),
      '---\nname: 公文写作\nversion: 2.0.0\n---\nnew document\n',
    );
    fs.writeFileSync(
      path.join(analysisDir, 'SKILL.md'),
      '---\nname: 数据分析\nversion: 1.0.0\n---\nanalysis\n',
    );
    const manager = new SkillManager(() => createStore() as never);

    manager.migrateToCanonicalDirectoryLayout();

    expect(fs.readFileSync(path.join(skillsRoot, '公文写作', 'SKILL.md'), 'utf8')).toContain(
      'new document',
    );
    expect(fs.readFileSync(path.join(skillsRoot, '数据分析', 'SKILL.md'), 'utf8')).toContain(
      'analysis',
    );
    expect(fs.existsSync(olderDocumentDir)).toBe(false);
    expect(fs.existsSync(newerDocumentDir)).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('canonical migration recovers a Chinese skill from the legacy generic directory', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-canonical-legacy-unicode-'));
  electronMocks.userData = path.join(tempRoot, 'user');
  const skillsRoot = path.join(electronMocks.userData, 'SKILLs');
  const legacyDir = path.join(skillsRoot, 'skill');

  try {
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'SKILL.md'),
      '---\nname: 公文写作\nversion: 1.0.0\n---\nlegacy document\n',
    );
    const manager = new SkillManager(() => createStore() as never);

    manager.migrateToCanonicalDirectoryLayout();

    expect(fs.existsSync(legacyDir)).toBe(false);
    expect(fs.readFileSync(path.join(skillsRoot, '公文写作', 'SKILL.md'), 'utf8')).toContain(
      'legacy document',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('canonical migration swaps occupied skill directories without deleting either skill', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-canonical-swap-'));
  electronMocks.userData = path.join(tempRoot, 'user');
  const skillsRoot = path.join(electronMocks.userData, 'SKILLs');
  const documentDir = path.join(skillsRoot, '公文写作');
  const analysisDir = path.join(skillsRoot, '数据分析');

  try {
    fs.mkdirSync(documentDir, { recursive: true });
    fs.mkdirSync(analysisDir, { recursive: true });
    fs.writeFileSync(
      path.join(documentDir, 'SKILL.md'),
      '---\nname: 数据分析\n---\nanalysis content\n',
    );
    fs.writeFileSync(
      path.join(analysisDir, 'SKILL.md'),
      '---\nname: 公文写作\n---\ndocument content\n',
    );
    const manager = new SkillManager(() => createStore() as never);

    manager.migrateToCanonicalDirectoryLayout();

    expect(fs.readFileSync(path.join(documentDir, 'SKILL.md'), 'utf8')).toContain(
      'document content',
    );
    expect(fs.readFileSync(path.join(analysisDir, 'SKILL.md'), 'utf8')).toContain(
      'analysis content',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('canonical migration refuses to overwrite a non-skill target directory', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-canonical-target-'));
  electronMocks.userData = path.join(tempRoot, 'user');
  const skillsRoot = path.join(electronMocks.userData, 'SKILLs');
  const sourceDir = path.join(skillsRoot, '旧目录');
  const occupiedTarget = path.join(skillsRoot, '公文写作');

  try {
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.mkdirSync(occupiedTarget, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'SKILL.md'), '---\nname: 公文写作\n---\ndocument\n');
    fs.writeFileSync(path.join(occupiedTarget, 'user-data.txt'), 'keep me');
    const manager = new SkillManager(() => createStore() as never);

    expect(() => manager.migrateToCanonicalDirectoryLayout()).toThrow(
      'Cannot migrate skill "旧目录"',
    );
    expect(fs.readFileSync(path.join(occupiedTarget, 'user-data.txt'), 'utf8')).toBe('keep me');
    expect(fs.existsSync(path.join(sourceDir, 'SKILL.md'))).toBe(true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('listSkills returns one logical skill before duplicate cleanup runs', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-list-duplicate-'));
  electronMocks.userData = path.join(tempRoot, 'user');
  const skillsRoot = path.join(electronMocks.userData, 'SKILLs');
  const firstDir = path.join(skillsRoot, 'weather');
  const secondDir = path.join(skillsRoot, 'weather-copy');

  try {
    fs.mkdirSync(firstDir, { recursive: true });
    fs.mkdirSync(secondDir, { recursive: true });
    fs.writeFileSync(path.join(firstDir, 'SKILL.md'), '---\nname: weather\nversion: 1.0.0\n---\nold\n');
    fs.writeFileSync(path.join(secondDir, 'SKILL.md'), '---\nname: Weather\nversion: 2.0.0\n---\nnew\n');
    const manager = new SkillManager(() => createStore() as never);

    const skills = manager.listSkills();

    expect(skills).toHaveLength(1);
    expect(skills[0].skillKey).toBe('weather');
    expect(skills[0].version).toBe('2.0.0');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('fingerprintSkillDirectory is stable for identical runtime skill trees', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-skill-fingerprint-'));
  const first = path.join(tempRoot, 'first');
  const second = path.join(tempRoot, 'second');

  try {
    fs.mkdirSync(path.join(first, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(first, 'SKILL.md'), '---\nname: weather\n---\n');
    fs.writeFileSync(path.join(first, 'scripts', 'forecast.js'), 'export const version = 1;\n');

    fs.mkdirSync(path.join(second, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(second, 'scripts', 'forecast.js'), 'export const version = 1;\n');
    fs.writeFileSync(path.join(second, 'SKILL.md'), '---\nname: weather\n---\n');

    expect(fingerprintSkillDirectory(second)).toBe(fingerprintSkillDirectory(first));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('fingerprintSkillDirectory detects a runtime-source update', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-skill-update-'));
  const skillRoot = path.join(tempRoot, 'weather');

  try {
    fs.mkdirSync(skillRoot);
    fs.writeFileSync(path.join(skillRoot, 'SKILL.md'), '---\nname: weather\nversion: 1.0.0\n---\n');
    const installedFingerprint = fingerprintSkillDirectory(skillRoot);

    fs.writeFileSync(path.join(skillRoot, 'SKILL.md'), '---\nname: weather\nversion: 1.1.0\n---\n');

    expect(fingerprintSkillDirectory(skillRoot)).not.toBe(installedFingerprint);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('selectUpgradeCandidate requires exactly one canonical key match', () => {
  const dirs = ['C:/tmp/unrelated', 'C:/tmp/target-package'];
  const readFile = vi.spyOn(fs, 'readFileSync').mockImplementation((filePath: fs.PathOrFileDescriptor) => {
    const value = String(filePath);
    return value.includes('target-package') ? '---\nname: Target Skill\n---\n' : '---\nname: Other\n---\n';
  });
  expect(selectUpgradeCandidate(dirs, 'target-skill')).toBe(dirs[1]);
  expect(selectUpgradeCandidate(['C:/tmp/unrelated'], 'target-skill')).toBeNull();
  readFile.mockRestore();
});

test('buildOpenClawSkillCatalogEntries keeps visible bundled and extra skills', () => {
  const entries = buildOpenClawSkillCatalogEntries([
    {
      name: 'Bundled skill',
      description: 'Built into OpenClaw',
      source: 'openclaw-bundled',
      bundled: true,
      filePath: 'C:\\OpenClaw\\skills\\bundled\\SKILL.md',
      baseDir: 'C:\\OpenClaw\\skills\\bundled',
      skillKey: 'bundled-skill',
      modelVisible: true,
    },

    {
      name: 'Extra skill',
      description: 'Installed extension',
      source: 'openclaw-extra',
      bundled: false,
      filePath: 'C:\\OpenClaw\\extra\\extra\\SKILL.md',
      baseDir: 'C:\\OpenClaw\\extra\\extra',
      skillKey: 'extra-skill',
      modelVisible: true,
    },
    {
      name: 'Hidden skill',
      description: 'Not exposed to model',
      source: 'openclaw-bundled',
      bundled: true,
      filePath: 'C:\\OpenClaw\\skills\\hidden\\SKILL.md',
      baseDir: 'C:\\OpenClaw\\skills\\hidden',
      skillKey: 'hidden-skill',
      modelVisible: false,
    },
  ]);

  expect(entries.map(entry => entry.skillKey)).toEqual(['bundled-skill', 'extra-skill']);
  expect(entries.map(entry => entry.source)).toEqual(['openclaw-bundled', 'openclaw-extra']);
});

test('OpenClaw visibility matches a local skill by path before a differing sidecar key', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-skill-visibility-'));
  const skillDir = path.join(tempRoot, 'local-folder');
  const skillPath = path.join(skillDir, 'SKILL.md');

  try {
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(skillPath, '---\nname: local-name\n---\n');
    const visibility = buildOpenClawSkillVisibilityIndex([{
      name: 'Runtime name',
      description: 'Unavailable runtime skill',
      source: 'openclaw-extra',
      bundled: false,
      filePath: skillPath,
      baseDir: skillDir,
      skillKey: 'sidecar-key',
      modelVisible: false,
    }]);

    expect(resolveOpenClawModelVisibility({
      id: 'local-name',
      skillKey: 'local-name',
      name: 'local-name',
      description: 'Local skill',
      enabled: true,
      isOfficial: false,
      isBuiltIn: false,
      updatedAt: 0,
      prompt: '',
      skillPath,
    }, visibility)).toBe(false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('isPathInsideRealRoot recognizes a workspace skill link as the canonical root', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-skill-realpath-'));
  const canonicalRoot = path.join(tempRoot, 'SKILLs');
  const workspaceRoot = path.join(tempRoot, 'workspace');
  const linkedRoot = path.join(workspaceRoot, 'skills');

  try {
    fs.mkdirSync(path.join(canonicalRoot, '88'), { recursive: true });
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.symlinkSync(canonicalRoot, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');

    expect(isPathInsideRealRoot(path.join(linkedRoot, '88'), canonicalRoot)).toBe(true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// ==================== parseFrontmatter ====================

test('parseFrontmatter: simple key-value pairs', () => {
  const raw = '---\nname: demo\ndescription: A simple skill\nofficial: true\n---\n# Content here\n';
  const { frontmatter, content } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('demo');
  expect(frontmatter.description).toBe('A simple skill');
  expect(frontmatter.official).toBe(true); // YAML parses 'true' as boolean
  expect(content.trim()).toBe('# Content here');
});

test('parseFrontmatter: block scalar with pipe (|)', () => {
  const raw = '---\nname: demo\ndescription: |\n  A multi-line description.\n  Second line.\n---\n# Content\n';
  const { frontmatter, content } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('demo');
  expect(frontmatter.description).toBe('A multi-line description.\nSecond line.\n');
  expect(content.trim()).toBe('# Content');
});

test('parseFrontmatter: folded scalar with greater-than (>)', () => {
  const raw = '---\nname: demo\ndescription: >\n  A folded\n  description.\n---\n# Content\n';
  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('demo');
  expect(frontmatter.description).toBe('A folded description.\n');
});

test('parseFrontmatter: quoted strings', () => {
  const raw = '---\nname: "quoted name"\ndescription: \'single quoted\'\n---\n# Content\n';
  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('quoted name');
  expect(frontmatter.description).toBe('single quoted');
});

test('parseFrontmatter: nested objects', () => {
  const raw = '---\nname: demo\nmetadata:\n  short-description: A short desc\n  version: 2\n---\n# Content\n';
  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('demo');
  expect(frontmatter.metadata).toEqual({ 'short-description': 'A short desc', version: 2 });
});

test('parseFrontmatter: arrays', () => {
  const raw = '---\nname: demo\ntags:\n  - tool\n  - search\n  - web\n---\n# Content\n';
  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.tags).toEqual(['tool', 'search', 'web']);
});

test('parseFrontmatter: boolean values as native YAML booleans', () => {
  const raw = '---\nname: demo\nofficial: true\nisOfficial: false\n---\n# Content\n';
  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.official).toBe(true);
  expect(frontmatter.isOfficial).toBe(false);
});

test('parseFrontmatter: no frontmatter returns empty object and full content', () => {
  const raw = '# Just a heading\nSome content\n';
  const { frontmatter, content } = parseFrontmatter(raw);
  expect(frontmatter).toEqual({});
  expect(content).toBe(raw);
});

test('parseFrontmatter: empty frontmatter returns empty object', () => {
  const raw = '---\n\n---\n# Content\n';
  const { frontmatter, content } = parseFrontmatter(raw);
  expect(frontmatter).toEqual({});
  expect(content.trim()).toBe('# Content');
});

test('parseFrontmatter: BOM is stripped', () => {
  const raw = '\uFEFF---\nname: bom-test\n---\n# Content\n';
  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('bom-test');
});

test('parseFrontmatter: Windows line endings (CRLF)', () => {
  const raw = '---\r\nname: win\r\ndescription: windows\r\n---\r\n# Content\r\n';
  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('win');
  expect(frontmatter.description).toBe('windows');
});

test('parseFrontmatter: invalid YAML returns empty frontmatter gracefully', () => {
  const raw = '---\n: invalid\n  bad:\n    - [\n---\n# Content\n';
  const { frontmatter, content } = parseFrontmatter(raw);
  expect(frontmatter).toEqual({});
  expect(content).toMatch(/# Content/);
});

// ==================== isTruthy ====================

test('isTruthy: native boolean true', () => {
  expect(isTruthy(true)).toBe(true);
});

test('isTruthy: native boolean false', () => {
  expect(isTruthy(false)).toBe(false);
});

test('isTruthy: string "true"', () => {
  expect(isTruthy('true')).toBe(true);
  expect(isTruthy('True')).toBe(true);
  expect(isTruthy('TRUE')).toBe(true);
});

test('isTruthy: string "yes" and "1"', () => {
  expect(isTruthy('yes')).toBe(true);
  expect(isTruthy('1')).toBe(true);
});

test('isTruthy: string "false" and others', () => {
  expect(isTruthy('false')).toBe(false);
  expect(isTruthy('no')).toBe(false);
  expect(isTruthy('0')).toBe(false);
  expect(isTruthy('random')).toBe(false);
});

test('isTruthy: undefined and null', () => {
  expect(isTruthy(undefined)).toBe(false);
  expect(isTruthy(null)).toBe(false);
});

test('isTruthy: number and object', () => {
  expect(isTruthy(1)).toBe(false);
  expect(isTruthy({})).toBe(false);
});

// ==================== extractDescription ====================

test('extractDescription: extracts first non-empty line', () => {
  expect(extractDescription('\n\nFirst line\nSecond line\n')).toBe('First line');
});

test('extractDescription: strips markdown heading markers', () => {
  expect(extractDescription('## Heading\nContent')).toBe('Heading');
  expect(extractDescription('### Sub heading')).toBe('Sub heading');
});

test('extractDescription: returns empty string for empty content', () => {
  expect(extractDescription('')).toBe('');
  expect(extractDescription('\n\n\n')).toBe('');
});

test('getSkillScriptRuntimeCandidates delegates to shared node runtime resolution', () => {
  nodeRuntimeMocks.resolveNodeRuntimeForSpawn.mockReturnValue({
    command: 'C:\\Program Files\\nodejs\\node.exe',
    args: [],
    env: {},
  });

  expect(getSkillScriptRuntimeCandidates({ PATH: 'ignored' })).toEqual([{
    command: 'C:\\Program Files\\nodejs\\node.exe',
    args: [],
    extraEnv: undefined,
  }]);
});

test('getSkillScriptRuntimeCandidates preserves Electron-as-node fallback env', () => {
  nodeRuntimeMocks.resolveNodeRuntimeForSpawn.mockReturnValue({
    command: 'C:\\LobsterAI\\LobsterAI.exe',
    args: [],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });

  expect(getSkillScriptRuntimeCandidates({ PATH: 'ignored' })).toEqual([{
    command: 'C:\\LobsterAI\\LobsterAI.exe',
    args: [],
    extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
  }]);
});

// ==================== Integration: real-world SKILL.md patterns ====================

test('integration: typical official skill frontmatter', () => {
  const raw = [
    '---',
    'name: docx',
    'description: "Comprehensive document creation, editing, and analysis"',
    'license: Proprietary. LICENSE.txt has complete terms',
    'official: true',
    '---',
    '',
    '# DOCX creation, editing, and analysis',
    'Detailed instructions here.',
  ].join('\n');

  const { frontmatter, content } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('docx');
  expect(frontmatter.description).toBe('Comprehensive document creation, editing, and analysis');
  expect(frontmatter.license).toBe('Proprietary. LICENSE.txt has complete terms');
  expect(isTruthy(frontmatter.official)).toBe(true);
  expect(content).toMatch(/# DOCX creation/);
});

test('integration: skill with metadata nested object', () => {
  const raw = [
    '---',
    'name: create-plan',
    'description: Create a concise plan',
    'official: true',
    'metadata:',
    '  short-description: Create a plan',
    '---',
    '',
    '# Create Plan',
  ].join('\n');

  const { frontmatter } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('create-plan');
  expect(frontmatter.metadata).toEqual({ 'short-description': 'Create a plan' });
});

test('integration: skill with block scalar description', () => {
  const raw = [
    '---',
    'name: demo',
    'description: |',
    '  A multi-line description.',
    '  Second line.',
    '---',
    '',
    '# Demo Skill',
  ].join('\n');

  const { frontmatter, content } = parseFrontmatter(raw);
  expect(frontmatter.name).toBe('demo');
  expect(String(frontmatter.description || '').trim()).toBe('A multi-line description.\nSecond line.');
  expect(content).toMatch(/# Demo Skill/);
});

// ==================== parseClawhubUrl ====================

/**
 * Unit tests for parseClawhubUrl in skillManager.ts.
 *
 * Logic is mirrored inline because skillManager.ts imports Electron APIs
 * which cannot be loaded outside the Electron main process.
 */

// ---------------------------------------------------------------------------
// Mirror of parseClawhubUrl from skillManager.ts
// ---------------------------------------------------------------------------

const parseClawhubUrl = (source: string): { name: string } | null => {
  try {
    const url = new URL(source);
    if (url.hostname !== 'clawhub.ai' && url.hostname !== 'www.clawhub.ai') return null;
    const segments = url.pathname.split('/').filter(Boolean);
    // Format: /skills/{owner}/{name}
    if (segments.length >= 3 && segments[0] === 'skills') {
      return { name: segments[2] };
    }
    // Format: /skills/{name}
    if (segments.length >= 2 && segments[0] === 'skills') {
      return { name: segments[1] };
    }
    // Format: /{owner}/{name} (no /skills/ prefix)
    if (segments.length >= 2) {
      return { name: segments[1] };
    }
    return null;
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// /{owner}/{name} format
// ---------------------------------------------------------------------------

test('clawhub: /{owner}/{name} extracts skill name', () => {
  expect(parseClawhubUrl('https://clawhub.ai/steipete/slack')).toEqual({ name: 'slack' });
});

test('clawhub: /{owner}/{name} with www prefix', () => {
  expect(parseClawhubUrl('https://www.clawhub.ai/steipete/slack')).toEqual({ name: 'slack' });
});

test('clawhub: /{owner}/{name} with trailing slash', () => {
  expect(parseClawhubUrl('https://clawhub.ai/anthropic/web-search/')).toEqual({ name: 'web-search' });
});

// ---------------------------------------------------------------------------
// /skills/{owner}/{name} format
// ---------------------------------------------------------------------------

test('clawhub: /skills/{owner}/{name} extracts skill name', () => {
  expect(parseClawhubUrl('https://clawhub.ai/skills/steipete/slack')).toEqual({ name: 'slack' });
});

test('clawhub: /skills/{owner}/{name} with trailing slash', () => {
  expect(parseClawhubUrl('https://clawhub.ai/skills/anthropic/web-search/')).toEqual({ name: 'web-search' });
});

// ---------------------------------------------------------------------------
// /skills/{name} format
// ---------------------------------------------------------------------------

test('clawhub: /skills/{name} extracts skill name', () => {
  expect(parseClawhubUrl('https://clawhub.ai/skills/slack')).toEqual({ name: 'slack' });
});

// ---------------------------------------------------------------------------
// Rejected inputs
// ---------------------------------------------------------------------------

test('clawhub: non-clawhub hostname returns null', () => {
  expect(parseClawhubUrl('https://github.com/steipete/slack')).toBeNull();
});

test('clawhub: root path returns null', () => {
  expect(parseClawhubUrl('https://clawhub.ai/')).toBeNull();
});

test('clawhub: single segment path returns null', () => {
  expect(parseClawhubUrl('https://clawhub.ai/about')).toBeNull();
});

test('clawhub: invalid URL returns null', () => {
  expect(parseClawhubUrl('not-a-url')).toBeNull();
});

test('clawhub: empty string returns null', () => {
  expect(parseClawhubUrl('')).toBeNull();
});

// ---------------------------------------------------------------------------
// 占位来源（服务端对内置技能下发 url="0"）
//
// 2026-10-28 现场：市场里内置技能 content-planner 带 url="0"，渲染层只判非空就
// 放行 → 卡片长出「更新」→ "0" 通过 isNpmPackageSpec 被当成 npm 包名 → npm pack
// 拉下 registry 上真实存在的 0@0.0.0 空壳包 → 无 SKILL.md → 报「来源中未找到 SKILL.md」。
// ---------------------------------------------------------------------------

test('placeholder source: 服务端占位值全部识别为空', () => {
  for (const value of ['0', '-', 'none', 'NONE', 'null', 'undefined', ' 0 ']) {
    expect(isPlaceholderSource(value)).toBe(true);
  }
});

test('placeholder source: 真实来源不被误判', () => {
  for (const value of [
    'https://example.com/skill.zip',
    'owner/repo',
    '@scope/pkg',
    'npm-package',
    '',
    '10',
  ]) {
    expect(isPlaceholderSource(value)).toBe(false);
  }
});

test('npm spec: 纯数字占位值不再被当成包名', () => {
  expect(isNpmPackageSpec('0')).toBe(false);
  expect(isNpmPackageSpec('1')).toBe(false);
  expect(isNpmPackageSpec('0.0.1')).toBe(false);
});

test('npm spec: 合法包名仍然识别', () => {
  expect(isNpmPackageSpec('lodash')).toBe(true);
  expect(isNpmPackageSpec('lodash@4.17.21')).toBe(true);
  expect(isNpmPackageSpec('@scope/pkg')).toBe(true);
  expect(isNpmPackageSpec('@scope/pkg@1.0.0')).toBe(true);
  expect(isNpmPackageSpec('owner/repo')).toBe(false);
});

test('upgradeSkill 拒绝占位 url，不触发任何下载', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-placeholder-upgrade-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  try {
    const manager = new SkillManager(() => createStore() as never);
    const result = await manager.upgradeSkill('content-planner', '0');
    expect(result.success).toBe(false);
    expect(result.error).toBe('No update package is available for this skill');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('downloadSkill 拒绝占位 source，不触发任何下载', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-placeholder-download-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  try {
    const manager = new SkillManager(() => createStore() as never);
    const result = await manager.downloadSkill('0');
    expect(result.success).toBe(false);
    expect(result.error).toBe('No download source is available for this skill');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// 2026-10-28 openpods 现场回归（端到端）：市场 id 与包内 SKILL.md 的 name 零交集，
// 只有安装时记下的「市场 id → 落地 key」绑定能让两边对上。这条链路横跨
// downloadSkill → skills_state → listSkills → 渲染层匹配，所以断言要一路走到
// `listSkills()` 的返回值，而不是只测谓词。
const prepareOpenpodsInstallSource = (tempRoot: string): string => {
  // 包内写的是 YoudaoOpenPods，落地 key 变成 youdaoopenpods；市场 id 却是
  // openpods-personal-api。这正是那个「已装却显示安装」的场景。
  const sourceDir = path.join(tempRoot, 'src', 'YoudaoOpenPods');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(
    path.join(sourceDir, 'SKILL.md'),
    '---\nname: YoudaoOpenPods\nversion: 1.2.5\ndescription: openpods\n---\nbody\n',
  );
  return sourceDir;
};

test('downloadSkill 带市场 id 时把来源绑定写进 skills_state，并随 listSkills 透出', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-marketplace-origin-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const store = createStore();
  const manager = new SkillManager(() => store as never);
  try {
    const sourceDir = prepareOpenpodsInstallSource(tempRoot);
    const result = await manager.downloadSkill(sourceDir, 'openpods-personal-api');
    expect(result.success).toBe(true);

    const landed = (store.get('skills_state') as Record<string, { marketplaceId?: string; sourceUrl?: string }>)
      ?.['youdaoopenpods'];
    expect(landed?.marketplaceId).toBe('openpods-personal-api');
    expect(landed?.sourceUrl).toBe(sourceDir);

    const installed = result.skills?.find(skill => skill.skillKey === 'youdaoopenpods');
    expect(installed?.marketplaceId).toBe('openpods-personal-api');
  } finally {
    manager.stopWatching();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('downloadSkill 命中「已安装」时自愈补写市场来源绑定', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextclaw-marketplace-origin-heal-'));
  electronMocks.appPath = path.join(tempRoot, 'app');
  electronMocks.userData = path.join(tempRoot, 'user');
  const store = createStore();
  const manager = new SkillManager(() => store as never);
  try {
    // 先按「老版本装过、当时没有绑定」的形态把技能放到位。
    const installedDir = path.join(electronMocks.userData, 'SKILLs', 'youdaoopenpods');
    fs.mkdirSync(installedDir, { recursive: true });
    fs.writeFileSync(
      path.join(installedDir, 'SKILL.md'),
      '---\nname: YoudaoOpenPods\nversion: 1.2.5\ndescription: openpods\n---\nbody\n',
    );
    expect(store.get('skills_state')).toBeUndefined();

    const sourceDir = prepareOpenpodsInstallSource(tempRoot);
    const result = await manager.downloadSkill(sourceDir, 'openpods-personal-api');
    // 包里的技能本地已有 ⇒ 安装本身返回失败，但绑定必须被补上。
    expect(result.success).toBe(false);
    expect(result.error).toBe('All downloaded skills are already installed');

    const state = store.get('skills_state') as Record<string, { marketplaceId?: string }> | undefined;
    expect(state?.['youdaoopenpods']?.marketplaceId).toBe('openpods-personal-api');
  } finally {
    manager.stopWatching();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
