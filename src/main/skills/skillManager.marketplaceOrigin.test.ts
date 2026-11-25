import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ZipFile } from 'yazl';

const electronMocks = vi.hoisted(() => ({
  appPath: '',
  userData: '',
  temp: '',
  // upgradeSkill 只认远程 URL / npm / clawhub / git，本地 zip 路径会被当成 git 源，
  // 所以升级用例要先把 zip 内容喂给 session.defaultSession.fetch。
  fetchImpl: undefined as undefined | (() => Promise<Response>),
}));
const securityMocks = vi.hoisted(() => ({ scanMultipleSkillDirs: vi.fn() }));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => electronMocks.appPath,
    getPath: (name: string) => name === 'temp' ? electronMocks.temp : electronMocks.userData,
  },
  BrowserWindow: { getAllWindows: () => [] },
  session: {
    defaultSession: {
      webRequest: { onBeforeSendHeaders: vi.fn() },
      fetch: () => electronMocks.fetchImpl
        ? electronMocks.fetchImpl()
        : Promise.reject(new Error('fetch not stubbed in this test')),
    },
  },
}));

vi.mock('../libs/skillSecurity/skillSecurityScanner', async importOriginal => ({
  ...await importOriginal<typeof import('../libs/skillSecurity/skillSecurityScanner')>(),
  ...securityMocks,
}));

import { __skillManagerTestUtils, SkillManager } from './skillManager';

const { mergeSkillOrigin } = __skillManagerTestUtils;

/**
 * 市场来源绑定（2026-10-28 openpods）
 *
 * 现场：市场条目 `id=openpods-personal-api`，包内 SKILL.md 写的是 `name: YoudaoOpenPods`
 * → 落地 key `youdaoopenpods` → 渲染层拿市场 id 反查不到 → 卡片一直显示「安装」，
 * 点下去才弹「该技能已安装」。
 *
 * 修法是客户端侧兜底：装/升时把市场 id 与下载 url 记进 `skills_state`，匹配不再靠名字猜。
 * 这个文件守的就是这条绑定不会被静默写丢（整条覆盖、漏写、口径不一致）。
 */

let fixtureRoot: string;
let manager: SkillManager;
let storeValues: Map<string, unknown>;

const SKILL_STATE_KEY = 'skills_state';

const skillDefinition = (name: string, version: string): string => (
  `---\nname: ${name}\nversion: ${version}\ndescription: Marketplace origin fixture\n---\n# Skill ${version}\n`
);

const writeInstalledSkill = (directory: string, name: string, version = '1.0.0'): string => {
  const targetDir = path.join(electronMocks.userData, 'SKILLs', directory);
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'SKILL.md'), skillDefinition(name, version));
  return targetDir;
};

const createSkillZip = async (directory: string, name: string, version: string): Promise<string> => {
  const archivePath = path.join(fixtureRoot, `${directory}-${version}.zip`);
  const archive = new ZipFile();
  archive.addBuffer(Buffer.from(skillDefinition(name, version)), `${directory}/SKILL.md`);
  archive.end();
  await pipeline(archive.outputStream, fs.createWriteStream(archivePath));
  return archivePath;
};

const readState = (): Record<string, { enabled?: boolean; marketplaceId?: string; sourceUrl?: string }> => (
  (storeValues.get(SKILL_STATE_KEY) as Record<string, {
    enabled?: boolean;
    marketplaceId?: string;
    sourceUrl?: string;
  }>) ?? {}
);

beforeEach(() => {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextwork-skill-origin-'));
  electronMocks.appPath = path.join(fixtureRoot, 'app');
  electronMocks.userData = path.join(fixtureRoot, 'user');
  electronMocks.temp = path.join(fixtureRoot, 'temp');
  fs.mkdirSync(path.join(electronMocks.appPath, 'SKILLs'), { recursive: true });
  fs.mkdirSync(electronMocks.temp);
  storeValues = new Map<string, unknown>();
  manager = new SkillManager(() => ({
    get: (key: string) => storeValues.get(key),
    set: (key: string, value: unknown) => storeValues.set(key, value),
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

// ---------------------------------------------------------------------------
// mergeSkillOrigin：写入语义。整条覆盖会静默抹掉 enabled 与另一路绑定。
// ---------------------------------------------------------------------------

test('mergeSkillOrigin 只补字段，不覆盖已有的 enabled 与另一路绑定', () => {
  const state = {
    'youdaoopenpods': { enabled: false, sourceUrl: 'https://cdn.example.com/old.zip' },
  };

  expect(mergeSkillOrigin(state, 'youdaoopenpods', { marketplaceId: 'openpods-personal-api' })).toBe(true);
  expect(state['youdaoopenpods']).toEqual({
    enabled: false,
    sourceUrl: 'https://cdn.example.com/old.zip',
    marketplaceId: 'openpods-personal-api',
  });
});

test('mergeSkillOrigin 无变化时返回 false，不产生无谓落盘', () => {
  const state = { 'youdaoopenpods': { enabled: true, marketplaceId: 'openpods-personal-api' } };

  expect(mergeSkillOrigin(state, 'youdaoopenpods', { marketplaceId: ' openpods-personal-api ' })).toBe(false);
  expect(mergeSkillOrigin(state, 'youdaoopenpods', {})).toBe(false);
});

test('mergeSkillOrigin 的 key 走 canonicalSkillKey，与 parseSkillDir 读的键一致', () => {
  // 写绑定用的键如果不是 canonical 化的，读侧（parseSkillDir）永远读不到。
  const state: Record<string, { enabled?: boolean }> = {};

  expect(mergeSkillOrigin(state, 'YoudaoOpenPods', { marketplaceId: 'openpods-personal-api' })).toBe(true);
  expect(state['youdaoopenpods']).toBeDefined();
});

// ---------------------------------------------------------------------------
// 落地路径：开关、直装、历史自愈
// ---------------------------------------------------------------------------

test('setSkillEnabled 不抹掉来源绑定', () => {
  writeInstalledSkill('youdaoopenpods', 'YoudaoOpenPods');
  // 先造一条带绑定的状态，再切开关 —— 整条覆盖会把它清掉，正是 openpods 翻车的方式。
  storeValues.set(SKILL_STATE_KEY, {
    youdaoopenpods: { enabled: true, marketplaceId: 'openpods-personal-api', sourceUrl: 'https://cdn.example.com/x.zip' },
  });

  manager.setSkillEnabled('youdaoopenpods', false);

  expect(readState()['youdaoopenpods']).toEqual({
    enabled: false,
    marketplaceId: 'openpods-personal-api',
    sourceUrl: 'https://cdn.example.com/x.zip',
  });
});

test('downloadSkill 带 marketplaceId 直装后，listSkills 立即带出来源绑定', async () => {
  const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.2.5');

  const result = await manager.downloadSkill(archivePath, 'openpods-personal-api');

  expect(result.success).toBe(true);
  expect(result.skills).toMatchObject([{
    skillKey: 'youdaoopenpods',
    marketplaceId: 'openpods-personal-api',
    sourceUrl: archivePath,
  }]);
  // 渲染层拿到这轮返回值就会把卡片翻成「已安装」——它必须和落盘一致。
  expect(manager.listSkills()).toMatchObject([{
    skillKey: 'youdaoopenpods',
    marketplaceId: 'openpods-personal-api',
  }]);
});

test('未带 marketplaceId 的本地导入不写任何来源绑定', async () => {
  const archivePath = await createSkillZip('writing-helper', 'writing-helper', '1.0.0');

  await manager.downloadSkill(archivePath);

  expect(readState()).toEqual({});
  expect(manager.listSkills()).toMatchObject([{ skillKey: 'writing-helper', marketplaceId: undefined }]);
});

test('历史自愈：已装技能再次从市场安装时补上来源绑定', async () => {
  // 现场状态：技能早就装好了（那时没有绑定字段），前端反查不到。
  writeInstalledSkill('youdaoopenpods', 'YoudaoOpenPods', '1.2.5');
  storeValues.set(SKILL_STATE_KEY, { youdaoopenpods: { enabled: true } });
  const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.2.5');

  const result = await manager.downloadSkill(archivePath, 'openpods-personal-api');

  // 仍然照旧拒绝重复安装 —— 用户看到的那句提示不变，但绑定已经补上，
  // 下一次列表刷新卡片就会翻成「已安装」。
  expect(result.success).toBe(false);
  expect(result.error).toBe('All downloaded skills are already installed');
  expect(readState()['youdaoopenpods']).toEqual({
    enabled: true,
    marketplaceId: 'openpods-personal-api',
    sourceUrl: archivePath,
  });
  expect(manager.listSkills()).toMatchObject([{
    skillKey: 'youdaoopenpods',
    marketplaceId: 'openpods-personal-api',
  }]);
});

test('走安全确认（pendingInstalls）的安装同样带上来源绑定', async () => {
  // 带脚本的第三方技能最容易命中风险确认这条路，而那正是 openpods 这类「包内 name
  // 与市场 id 完全不同」的技能最常走的落地方式 —— 绑定必须跟着 pending 走。
  securityMocks.scanMultipleSkillDirs.mockResolvedValue([{
    scannedAt: 1,
    skillName: 'YoudaoOpenPods',
    riskLevel: 'low',
    riskScore: 1,
    findings: [],
    dimensionSummary: {},
    scanDurationMs: 0,
  }]);
  const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.2.5');

  const staged = await manager.downloadSkill(archivePath, 'openpods-personal-api');
  expect(staged.pendingInstallId).toBeDefined();
  if (!staged.pendingInstallId) return;
  const confirmed = manager.confirmPendingInstall(staged.pendingInstallId, 'installEnabled');

  expect(confirmed.success).toBe(true);
  expect(confirmed.skills).toMatchObject([{
    skillKey: 'youdaoopenpods',
    marketplaceId: 'openpods-personal-api',
  }]);
  expect(readState()['youdaoopenpods']?.marketplaceId).toBe('openpods-personal-api');
});

test('upgradeSkill 成功后把来源绑定补到「落地 key」上，而不是市场 id 上', async () => {
  // 老技能第一次走市场升级，就是绑定被补上的时机（历史数据的第二条自愈入口）。
  // 写绑定的 key 必须是 parseSkillDir 算出来的落地 key，写市场 id 读侧永远读不到。
  writeInstalledSkill('youdaoopenpods', 'YoudaoOpenPods', '1.2.4');
  const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.2.5');
  // upgradeSkill 只走远程 zip / npm / clawhub / git 四条路，本地文件路径会被当成 git 源，
  // 所以把 zip 内容直接喂给 session.fetch，模拟一次真实的市场下载。
  const archiveBuffer = fs.readFileSync(archivePath);
  electronMocks.fetchImpl = async () => new Response(archiveBuffer, { status: 200 });
  const marketUrl = 'https://cdn.example.com/1791964084163openpods-personal-api.zip';

  const result = await manager.upgradeSkill('youdaoopenpods', marketUrl, 'openpods-personal-api');

  expect(result.success).toBe(true);
  expect(result.skills).toMatchObject([{
    skillKey: 'youdaoopenpods',
    version: '1.2.5',
    marketplaceId: 'openpods-personal-api',
  }]);
  // 下载地址也要记：市场包的 url 带唯一时间戳前缀，是最可靠的一路反查依据。
  expect(readState()['youdaoopenpods']?.sourceUrl).toBe(marketUrl);
  // 不能写成 state['openpods-personal-api'] —— 那个键没有任何目录会读到。
  expect(readState()['openpods-personal-api']).toBeUndefined();
});

test('本地没有该技能时走正常直装，绑定同样写上', async () => {
  // 「已安装」自愈分支只在本地确实有这个 key 时才会走到（所以那个分支天然不会凭空造
  // 绑定）。这里守的是另一半：本地没有 → 走直装 → 绑定同样必须落盘。
  storeValues.set(SKILL_STATE_KEY, {});
  const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.2.5');

  const result = await manager.downloadSkill(archivePath, 'openpods-personal-api');

  expect(result.success).toBe(true);
  expect(readState()['youdaoopenpods']?.marketplaceId).toBe('openpods-personal-api');
});

// ---------------------------------------------------------------------------
// 1118 自进化 S5：市场更新融合
//
// 用户口述流程：「在上游的技能更新时，用户点击更新，会先有一个弹窗，提示更新的
// 内容会和现有磁盘的进行融合，如果有提案，等上游更新的和本地磁盘的融合之后，
// 再将本地新的版本（也就是融合之后的）和提案进行结合，出一个新版本的提案」
// +「如果融合失败，提示用户融合失败，让用户再次操作」。
//
// 这个文件守的是主进程侧的三条硬约束：
//  ① 融合结果必须真正写进**暂存包**里（否则下游原子交换装的还是市场原版）；
//  ② 融合失败必须**中止升级**（不兜底覆盖——覆盖就丢了本地自进化改进）；
//  ③ 没注入融合回调（老调用方/单测）时保持原行为，不能把升级打坏。
// ---------------------------------------------------------------------------
describe('S5 市场更新融合', () => {
  test('融合成功：暂存包里的 SKILL.md 换成融合结果，升级正常完成', async () => {
    writeInstalledSkill('youdaoopenpods', 'YoudaoOpenPods', '1.0.0');
    const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.1.0');
    electronMocks.fetchImpl = async () => new Response(fs.readFileSync(archivePath), { status: 200 });

    const calls: Array<{ skillKey: string; marketContent: string }> = [];
    const mergedManager = new SkillManager(
      () => ({
        get: (key: string) => storeValues.get(key),
        set: (key: string, value: unknown) => storeValues.set(key, value),
      }) as never,
      async (skillKey, marketContent) => {
        calls.push({ skillKey, marketContent });
        return { mergedContent: skillDefinition('YoudaoOpenPods', '1.1.0-merged') };
      },
    );
    try {
      const result = await mergedManager.upgradeSkill(
        'youdaoopenpods',
        'https://cdn.example.com/youdaoopenpods.zip',
      );
      expect(result.success).toBe(true);
      // 回调收到了市场包原文（含市场版本号），说明读的是暂存包而不是磁盘。
      expect(calls).toHaveLength(1);
      expect(calls[0]?.skillKey).toBe('youdaoopenpods');
      expect(calls[0]?.marketContent).toContain('version: 1.1.0');
      // 落盘的是融合结果。
      const installed = fs.readFileSync(
        path.join(electronMocks.userData, 'SKILLs', 'youdaoopenpods', 'SKILL.md'),
        'utf8',
      );
      expect(installed).toContain('1.1.0-merged');
    } finally {
      mergedManager.stopWatching();
    }
  });

  test('融合失败：升级中止、错误透传、磁盘保持原版本（不兜底覆盖）', async () => {
    writeInstalledSkill('youdaoopenpods', 'YoudaoOpenPods', '1.0.0');
    const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.1.0');
    electronMocks.fetchImpl = async () => new Response(fs.readFileSync(archivePath), { status: 200 });

    const failingManager = new SkillManager(
      () => ({
        get: (key: string) => storeValues.get(key),
        set: (key: string, value: unknown) => storeValues.set(key, value),
      }) as never,
      async () => ({ error: '融合失败：模型输出不是合法的 SKILL.md' }),
    );
    try {
      const result = await failingManager.upgradeSkill(
        'youdaoopenpods',
        'https://cdn.example.com/youdaoopenpods.zip',
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain('融合失败');
      // 磁盘上还是 1.0.0 —— 「提示用户融合失败，让用户再次操作」的前提是没动盘。
      const installed = fs.readFileSync(
        path.join(electronMocks.userData, 'SKILLs', 'youdaoopenpods', 'SKILL.md'),
        'utf8',
      );
      expect(installed).toContain('version: 1.0.0');
    } finally {
      failingManager.stopWatching();
    }
  });

  test('未注入融合回调时保持原升级行为（兼容存量调用方）', async () => {
    writeInstalledSkill('youdaoopenpods', 'YoudaoOpenPods', '1.0.0');
    const archivePath = await createSkillZip('youdaoopenpods', 'YoudaoOpenPods', '1.1.0');
    electronMocks.fetchImpl = async () => new Response(fs.readFileSync(archivePath), { status: 200 });

    const result = await manager.upgradeSkill('youdaoopenpods', 'https://cdn.example.com/youdaoopenpods.zip');
    expect(result.success).toBe(true);
    const installed = fs.readFileSync(
      path.join(electronMocks.userData, 'SKILLs', 'youdaoopenpods', 'SKILL.md'),
      'utf8',
    );
    expect(installed).toContain('version: 1.1.0');
  });
});
