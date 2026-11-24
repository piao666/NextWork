// 市场密文包装机分支(§14.3)+ 分发 keyring(§14.4/§14.6 实际契约)。
import { createCipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { unsealSkillMarkdown, isEncryptedSkillFileSync, sealSkillMarkdown, skillSealKeyId, sealSupplementaryFile, unsealSupplementaryFile } from './skillSeal';
import { masterKeyAsKeyring } from './skillCrypto';
import {
  EMBEDDED_DISTRIBUTION_KEYRING,
  fetchDistributionKeysOnce,
  filterEncryptedMarketplaceByEntitlement,
  getDistributionKeyring,
  resetDistributionKeysStateForTests,
  setDistributionKeysAuthProvider,
} from './skillDistributionKeys';

const DIST_KEY = randomBytes(32);
const DIST_KID = '2611a1b2c3d4e5f6';
const INSTALL_DIR = 'pro-workflow';
const PLAIN = '---\nname: pro-workflow\ndescription: Pro flow.\n---\n# Pro Workflow\nConfidential body marker 8642.';

const safeStorageMock = vi.hoisted(() => ({ available: true }));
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
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => safeStorageMock.available),
    encryptString: vi.fn((plain: string) => Buffer.from(`enc:${plain}`)),
    decryptString: vi.fn((sealed: Buffer) => {
      const text = sealed.toString('utf8');
      return text.startsWith('enc:') ? text.slice(4) : text;
    }),
  },
}));

vi.mock('../libs/nodeRuntime', () => ({
  resolveNodeRuntimeForSpawn: vi.fn(),
}));

import { SkillManager } from './skillManager';

const createStore = () => {
  const values = new Map<string, unknown>();
  return {
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => values.set(key, value),
  };
};

describe('skillDistributionKeys', () => {
  let userData: string;

  beforeEach(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-keys-'));
    electronMocks.userData = userData;
    resetDistributionKeysStateForTests();
    setDistributionKeysAuthProvider(null);
    for (const kid of Object.keys(EMBEDDED_DISTRIBUTION_KEYRING)) {
      delete EMBEDDED_DISTRIBUTION_KEYRING[kid as keyof typeof EMBEDDED_DISTRIBUTION_KEYRING];
    }
  });

  afterEach(() => {
    setDistributionKeysAuthProvider(null);
    resetDistributionKeysStateForTests();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it('merges cache + embedded and resolves keys', async () => {
    fs.writeFileSync(
      path.join(userData, 'skill-dist-keys-cache.json'),
      JSON.stringify({ version: 1, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
    );
    EMBEDDED_DISTRIBUTION_KEYRING['1111000000000001'] = randomBytes(32).toString('base64');
    const ring = getDistributionKeyring();
    expect(ring.get(DIST_KID)?.equals(DIST_KEY)).toBe(true);
    expect(ring.get('1111000000000001')).toBeDefined();
  });

  it('parses the StandardResponse envelope (code===200, data nested) and retires embedded keys', async () => {
    const embeddedKid = '2222000000000002';
    EMBEDDED_DISTRIBUTION_KEYRING[embeddedKid] = randomBytes(32).toString('base64');
    const responses = [
      new Response(JSON.stringify({
        code: 200,
        message: '操作成功',
        data: { version: 5, keys: [{ kid: DIST_KID, key: DIST_KEY.toString('base64') }], retired: [embeddedKid] },
      }), { status: 200 }),
    ];
    setDistributionKeysAuthProvider(async () => responses[0]!);
    const fetchResult = await fetchDistributionKeysOnce();
    expect(fetchResult.fetched).toBe(true);
    expect(fetchResult.retiredKids.has(embeddedKid)).toBe(true);
    const ring = getDistributionKeyring();
    expect(ring.get(DIST_KID)?.equals(DIST_KEY)).toBe(true);
    expect(ring.get(embeddedKid)).toBeUndefined();
  });

  it('degrades silently on 401 envelopes and provider absence', async () => {
    setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({ code: 401, message: 'x' }), { status: 401 }));
    expect((await fetchDistributionKeysOnce()).fetched).toBe(false);
    setDistributionKeysAuthProvider(null);
    expect((await fetchDistributionKeysOnce()).fetched).toBe(false);
  });

  // ── 11-19 企业授权隔离(用户实测:给一个企业授权后其他企业仍可装机) ──────

  it('evicts the cached key when a full fetch returns no keys (revoked grant / no authorization)', async () => {
    // 场景:缓存里已有钥(授权期内/另一企业的会话拉的),授权被撤销后服务端
    // 对本人返回 keys:[]——此前 merge-only 语义下这把钥永不过期,装前强制
    // 校验也拦不住(它不在 retired 里,钥仍全局在役)。
    fs.writeFileSync(
      path.join(userData, 'skill-dist-keys-cache.json'),
      JSON.stringify({ version: 1, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
    );
    setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({
      code: 200,
      message: '操作成功',
      data: { version: 14, keys: [], retired: [] },
    }), { status: 200 }));
    const result = await fetchDistributionKeysOnce({ forceFull: true });
    expect(result.fetched).toBe(true);
    expect(getDistributionKeyring().has(DIST_KID)).toBe(false);
  });

  it('replaces the cached keyring on a full fetch after switching tenants (same userData)', async () => {
    // 场景:缓存文件按 userData 存在(不分租户)——A 企业会话拉的钥,切到 B
    // 账号后全量拉取返回 B 的授权集,缓存必须整体换成 B 的(旧租户的钥出局)。
    fs.writeFileSync(
      path.join(userData, 'skill-dist-keys-cache.json'),
      JSON.stringify({ version: 1, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
    );
    const newKid = '3333aabbccddeeff';
    const newKey = randomBytes(32);
    setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({
      code: 200,
      message: '操作成功',
      data: { version: 15, keys: [{ kid: newKid, key: newKey.toString('base64') }], retired: [] },
    }), { status: 200 }));
    await fetchDistributionKeysOnce({ forceFull: true });
    const ring = getDistributionKeyring();
    expect(ring.has(DIST_KID)).toBe(false);
    expect(ring.get(newKid)?.equals(newKey)).toBe(true);
  });

  it('keeps the cache when the incremental response is unchanged (version equal, empty keys)', async () => {
    // 服务端 since>=version 契约:返回空增量。此时 keys:[] 不是"授权被收回"
    // 而是"没有变化"——缓存必须保留(离线降级/懒刷新语义)。
    fs.writeFileSync(
      path.join(userData, 'skill-dist-keys-cache.json'),
      JSON.stringify({ version: 14, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
    );
    setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({
      code: 200,
      message: '操作成功',
      data: { version: 14, keys: [], retired: [] },
    }), { status: 200 }));
    const result = await fetchDistributionKeysOnce();
    expect(result.fetched).toBe(true);
    expect(getDistributionKeyring().get(DIST_KID)?.equals(DIST_KEY)).toBe(true);
  });

  it('treats a version-advancing incremental response as authoritative (replace, not merge)', async () => {
    // 带版本前进的增量响应服务端也返回全量(getDistKeys:有任何变化返回全量)
    // ——同样按授权集 REPLACE 处理。
    fs.writeFileSync(
      path.join(userData, 'skill-dist-keys-cache.json'),
      JSON.stringify({ version: 13, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
    );
    const newKid = '4444aabbccddeeff';
    const newKey = randomBytes(32);
    setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({
      code: 200,
      message: '操作成功',
      data: { version: 14, keys: [{ kid: newKid, key: newKey.toString('base64') }], retired: [] },
    }), { status: 200 }));
    await fetchDistributionKeysOnce();
    const ring = getDistributionKeyring();
    expect(ring.has(DIST_KID)).toBe(false);
    expect(ring.get(newKid)?.equals(newKey)).toBe(true);
  });

  // ── 11-19b 企业授权可见性(列表第二道门) ──────────────────────────────

  it('hides unauthorized encrypted marketplace entries and passes plaintext ones', () => {
    const entries = [
      { id: 'plain-a', name: 'A' },                                    // 明文:零过滤
      { id: 'plain-b', name: 'B', encrypted: false },                   // 明文(显式 false)
      { id: 'enc-ok', name: 'C', encrypted: true, keyId: DIST_KID },    // 授权加密:保留
      { id: 'enc-no', name: 'D', encrypted: true, keyId: '9999aabbccddeeff' }, // 未授权:隐藏
      { id: 'enc-nokid', name: 'E', encrypted: true },                  // 加密无 keyId:保守隐藏
    ];
    const ring = new Map([[DIST_KID, DIST_KEY]]);
    const filtered = filterEncryptedMarketplaceByEntitlement(entries, ring);
    expect(filtered.map((e) => (e as { id: string }).id)).toEqual(['plain-a', 'plain-b', 'enc-ok']);
  });

  it('compose: full fetch replaces the keyring, then the marketplace filter reflects the new login', async () => {
    // 企业 A 登录期拉的钥在缓存里;切到企业 B 后全量拉取 keys:[](replace 清空),
    // 同一份市场列表经第二道门过滤后加密技能消失——端到端"换租户不可见"。
    fs.writeFileSync(
      path.join(userData, 'skill-dist-keys-cache.json'),
      JSON.stringify({ version: 1, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
    );
    const entries = [
      { id: 'plain', name: 'P' },
      { id: 'enc', name: 'X', encrypted: true, keyId: DIST_KID },
    ];
    // A 登录态:授权内,可见。
    expect(filterEncryptedMarketplaceByEntitlement(entries, getDistributionKeyring()).length).toBe(2);
    // 切到 B:全量拉取 keys:[] → replace → 过滤后加密条目消失。
    setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({
      code: 200,
      message: '操作成功',
      data: { version: 14, keys: [], retired: [] },
    }), { status: 200 }));
    const fetchResult = await fetchDistributionKeysOnce({ forceFull: true });
    expect(fetchResult.fetched).toBe(true);
    const filtered = filterEncryptedMarketplaceByEntitlement(entries, getDistributionKeyring());
    expect(filtered.map((e) => (e as { id: string }).id)).toEqual(['plain']);
  });
});

describe('SkillManager marketplace encrypted install (§14.3)', () => {
  let userData: string;
  let manager: SkillManager;

  const sealWithDist = (plain: string, dirName: string): Buffer =>
    sealSkillMarkdown({ plain, dirName, key: DIST_KEY, kid: DIST_KID });

  const writeEncryptedStaging = (stagingRoot: string, installDir: string): string => {
    const dir = path.join(stagingRoot, installDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), sealWithDist(PLAIN, installDir));
    fs.writeFileSync(path.join(dir, 'scripts', 'helper.py') && (() => {
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      return path.join(dir, 'scripts', 'helper.py');
    })(), 'print("support")', 'utf8');
    return dir;
  };

  beforeEach(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-market-'));
    electronMocks.userData = userData;
    resetDistributionKeysStateForTests();
    setDistributionKeysAuthProvider(null);
    fs.writeFileSync(
      path.join(userData, 'skill-dist-keys-cache.json'),
      JSON.stringify({ version: 1, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
    );
    manager = new SkillManager(() => createStore() as never);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it('installs an encrypted package: in-memory decrypt, local re-encrypt, marker written', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      const stagingDir = writeEncryptedStaging(stagingRoot, INSTALL_DIR);
      const result = await manager.downloadSkill(stagingDir, 'market-pro-workflow', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: INSTALL_DIR,
      });
      expect(result.success).toBe(true);
      expect(result.error).toBeUndefined();

      // 落位:密文(本地主钥,魔数),支撑文件原样。
      const skillsRoot = manager.getSkillsRoot();
      const landed = path.join(skillsRoot, path.basename(skillsRoot) === 'SKILLs' ? INSTALL_DIR : INSTALL_DIR);
      const landedDir = fs.existsSync(landed) ? landed : path.join(skillsRoot, INSTALL_DIR);
      expect(fs.existsSync(path.join(landedDir, 'SKILL.md'))).toBe(true);
      expect(isEncryptedSkillFileSync(path.join(landedDir, 'SKILL.md'))).toBe(true);
      // 11-17 全文件加密:附属文件落盘为本机主钥密封(固定 supplementary AAD),
      // 明文不再可见;用主钥解出校验内容。
      const landedHelper = fs.readFileSync(path.join(landedDir, 'scripts', 'helper.py'));
      expect(isEncryptedSkillFileSync(path.join(landedDir, 'scripts', 'helper.py'))).toBe(true);
      const helperUnsealed = unsealSupplementaryFile({
        bytes: landedHelper,
        keys: masterKeyAsKeyring(),
      });
      expect(helperUnsealed.ok).toBe(true);
      if (helperUnsealed.ok) {
        expect(helperUnsealed.content.toString('utf-8')).toBe('print("support")');
      }

      // 分发密文 ≠ 落位密文(本地主钥重加密),且密文头 kid 是本地主钥的。
      const landedSeal = fs.readFileSync(path.join(landedDir, 'SKILL.md'));
      expect(landedSeal.equals(sealWithDist(PLAIN, INSTALL_DIR))).toBe(false);

      // parseSkillDir: encrypted 记录 + prompt 占位 + 锁定态无(钥匙在)。
      const record = manager.listSkills().find(skill => skill.encrypted === true);
      expect(record).toBeDefined();
      expect(record?.prompt).not.toContain('Confidential body marker');
      expect(record?.lockedReason).toBeUndefined();

      // defaults 加密标记已写。
      const config = JSON.parse(fs.readFileSync(path.join(skillsRoot, 'skills.config.json'), 'utf8'));
      expect(Object.values(config.defaults).some((entry: { encrypted?: boolean }) => entry.encrypted === true)).toBe(true);
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });

  it('fails loud when the installDir contract is missing or the AAD mismatches', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      const stagingDir = writeEncryptedStaging(stagingRoot, INSTALL_DIR);
      const missing = await manager.downloadSkill(stagingDir, 'market-pro', undefined);
      expect(missing.success).toBe(false);
      expect(missing.error).toContain('无法上传加密技能');
      expect(missing.error).toContain('请联系管理员');

      // AAD 失配(目录名与记录不一致)→ 解密失败 fail-loud。
      const mismatch = await manager.downloadSkill(stagingDir, 'market-pro', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: 'wrong-dir-name',
      });
      expect(mismatch.success).toBe(false);
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });

  it('reports a missing distribution key without leaking plaintext', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      // 清空内存缓存 + 删磁盘缓存 + 无 provider → kid miss → 懒刷新无可达 → 明确报错。
      resetDistributionKeysStateForTests();
      fs.rmSync(path.join(userData, 'skill-dist-keys-cache.json'), { force: true });
      setDistributionKeysAuthProvider(null);
      const stagingDir = writeEncryptedStaging(stagingRoot, INSTALL_DIR);
      const result = await manager.downloadSkill(stagingDir, 'market-pro', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: INSTALL_DIR,
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain('缺少分发密钥');
      expect(result.error).not.toContain('Confidential body marker');
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });

  it('rejects install when the distribution key was retired server-side (cached-key staleness, 2026-11-17)', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      // 场景:磁盘+内存缓存里已有该 kid 的钥(昨天的成功安装留下的),服务端
      // 已把它退役——懒刷新只在 miss 时触发,没有装前强制校验的话缓存里的
      // 作废钥匙会一直"可用"。装前校验必须发现并拒装,报"已退役"。
      resetDistributionKeysStateForTests();
      fs.writeFileSync(
        path.join(userData, 'skill-dist-keys-cache.json'),
        JSON.stringify({ version: 1, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
      );
      setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({
        code: 200,
        message: '操作成功',
        data: { version: 2, keys: [], retired: [DIST_KID] },
      }), { status: 200 }));

      const stagingDir = writeEncryptedStaging(stagingRoot, INSTALL_DIR);
      const result = await manager.downloadSkill(stagingDir, 'market-pro', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: INSTALL_DIR,
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain('已退役');
      expect(result.error).toContain('请联系管理员');
      expect(result.error).not.toContain('Confidential body marker');
      // 退役即时落地:缓存被剔除,再装也拒绝。
      expect(getDistributionKeyring().has(DIST_KID)).toBe(false);
      // 拒装后不留半装目录。
      expect(fs.existsSync(path.join(manager.getSkillsRoot(), INSTALL_DIR))).toBe(false);
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });

  it('rejects install for a revoked-enterprise cache after a full pre-install fetch (2026-11-19)', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      // 场景(用户实测:给一个企业授权后,其他企业仍可正常安装):缓存里有
      // 该 kid 的钥(授权期内/同机另一企业的会话拉的——缓存文件不分租户),
      // 服务端对当前登录返回 keys:[](授权已撤/无授权,kid 不在 retired——
      // 钥仍全局在役)。装前全量拉取必须把缓存 REPLACE 成空,闸门以"缺少
      // 分发密钥"拒装,而不是用缓存钥继续装。
      resetDistributionKeysStateForTests();
      fs.writeFileSync(
        path.join(userData, 'skill-dist-keys-cache.json'),
        JSON.stringify({ version: 1, keys: { [DIST_KID]: DIST_KEY.toString('base64') } }),
      );
      setDistributionKeysAuthProvider(async () => new Response(JSON.stringify({
        code: 200,
        message: '操作成功',
        data: { version: 14, keys: [], retired: [] },
      }), { status: 200 }));

      const stagingDir = writeEncryptedStaging(stagingRoot, INSTALL_DIR);
      const result = await manager.downloadSkill(stagingDir, 'market-pro', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: INSTALL_DIR,
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain('缺少分发密钥');
      expect(result.error).not.toContain('Confidential body marker');
      // 缓存被全量响应 REPLACE 成空——再装同样拒。
      expect(getDistributionKeyring().has(DIST_KID)).toBe(false);
      expect(fs.existsSync(path.join(manager.getSkillsRoot(), INSTALL_DIR))).toBe(false);
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });

  it('lands a fully-sealed package: supplementary files re-sealed under the local master key (11-17 whole-tree encryption)', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      // 全密封包(新格式):SKILL.md(目录名 AAD)+ 附属两件(固定 supplementary AAD)
      //——发布 CLI/GUI 11-17 后的产物形态。
      const dir = path.join(stagingRoot, INSTALL_DIR);
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), sealWithDist(PLAIN, INSTALL_DIR));
      fs.writeFileSync(
        path.join(dir, 'scripts', 'run.js'),
        sealSupplementaryFile({ bytes: Buffer.from('console.log("run")'), key: DIST_KEY, kid: DIST_KID }),
      );
      fs.writeFileSync(
        path.join(dir, 'data.json'),
        sealSupplementaryFile({ bytes: Buffer.from('{"a":1}'), key: DIST_KEY, kid: DIST_KID }),
      );

      const result = await manager.downloadSkill(dir, 'market-pro', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: INSTALL_DIR,
      });
      expect(result.success).toBe(true);
      expect(result.error).toBeUndefined();

      // 落盘:全部为密文(主钥密封),无明文字节。
      const landedDir = path.join(manager.getSkillsRoot(), INSTALL_DIR);
      for (const rel of ['SKILL.md', 'scripts/run.js', 'data.json']) {
        expect(isEncryptedSkillFileSync(path.join(landedDir, rel)), rel).toBe(true);
      }
      // 附属文件:主钥 + supplementary AAD 解出,内容逐字节等于发布明文;
      // 且不再是分发钥密封(kid 换成主钥的)。
      for (const [rel, expected] of [
        ['scripts/run.js', 'console.log("run")'],
        ['data.json', '{"a":1}'],
      ] as const) {
        const unsealed = unsealSupplementaryFile({
          bytes: fs.readFileSync(path.join(landedDir, rel)),
          keys: masterKeyAsKeyring(),
        });
        expect(unsealed.ok, rel).toBe(true);
        if (unsealed.ok) {
          expect(unsealed.content.toString('utf-8'), rel).toBe(expected);
        }
      }
      // 分发钥解不开落盘附属(kid 已换主钥)。
      const distTry = unsealSupplementaryFile({
        bytes: fs.readFileSync(path.join(landedDir, 'data.json')),
        keys: new Map([[DIST_KID, DIST_KEY]]),
      });
      expect(distTry.ok).toBe(false);
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });

  it('normalizes broken frontmatter (version:1.0.0) so the runtime strict parser accepts it (2026-11-16 incident)', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      // 事故现场同款:冒号后无空格 —— app 宽容解析装得上,runtime 严格解析整技能丢弃。
      const brokenPlain = [
        '---',
        'name: "pro-workflow"',
        'description: "产品调查与评分。"',
        'version:1.0.0',
        '---',
        '',
        '# 产品调查',
        'Confidential body marker 8642.',
      ].join('\n');
      const dir = path.join(stagingRoot, INSTALL_DIR);
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'scripts', 'helper.py'), 'print("support")', 'utf8');
      fs.writeFileSync(path.join(dir, 'SKILL.md'), sealWithDist(brokenPlain, INSTALL_DIR));

      const result = await manager.downloadSkill(dir, 'market-pro', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: INSTALL_DIR,
      });
      expect(result.success).toBe(true);
      expect(result.error).toBeUndefined();

      // 落盘密封文件解密后必须是规范化 frontmatter —— runtime 严格解析器可接受。
      const landed = path.join(manager.getSkillsRoot(), INSTALL_DIR);
      const landedBytes = fs.readFileSync(path.join(landed, 'SKILL.md'));
      expect(isEncryptedSkillFileSync(path.join(landed, 'SKILL.md'))).toBe(true);
      const unsealed = unsealSkillMarkdown({
        bytes: landedBytes,
        dirName: INSTALL_DIR,
        keys: masterKeyAsKeyring(),
      });
      expect(unsealed.ok).toBe(true);
      if (unsealed.ok) {
        expect(unsealed.plain).toContain('version: 1.0.0');
        expect(unsealed.plain).not.toContain('version:1.0.0');
        expect(unsealed.plain).toContain('Confidential body marker 8642.');
      }
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });

  it('rejects install when the decrypted frontmatter cannot be repaired (fail-loud)', async () => {
    const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-stage-'));
    try {
      const brokenPlain = '---\nname: "unterminated\ndescription: ok\n---\nbody';
      const dir = path.join(stagingRoot, INSTALL_DIR);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), sealWithDist(brokenPlain, INSTALL_DIR));
      const result = await manager.downloadSkill(dir, 'market-pro', {
        encrypted: true,
        keyId: DIST_KID,
        installDir: INSTALL_DIR,
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain('frontmatter');
      expect(result.error).toContain('unterminated');
      // 拒装后不留半装目录。
      expect(fs.existsSync(path.join(manager.getSkillsRoot(), INSTALL_DIR))).toBe(false);
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  });
});

void skillSealKeyId;
void createCipheriv;
