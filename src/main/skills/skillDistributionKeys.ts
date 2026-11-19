/**
 * 11-12 技能静态加密 §14.4/§14.6:分发密钥族(市场密文包的解钥匙)。
 *
 * 合并 keyring = 内嵌基线(构建时注入) ∪ 本地缓存(userData JSON,含 version 供
 * since 增量) ∪ 服务端 `GET /api/skill-dist-keys` 懒刷新(装机 kid miss 时拉一次,
 * 无常态轮询)。接口未上线/未配置/失败 → 静默退化只用前两源,**永不抛错阻塞明文技能**。
 *
 * 密钥混淆级(可从二进制提取),服务端下发提升的是控制力(轮换免发版/吊销/按用户
 * 授权),不是提取抗性——设计文档已诚实声明。密钥材料不进任何日志。
 */
import { app } from 'electron';
import fs from 'fs';
import path from 'path';

import { getAppBackendBaseUrl } from '../libs/endpoints';

/**
 * 内嵌基线 keyring:kid → base64(32B)。构建脚本在发版前注入首批 kid(P2 与构建期
 * 加密同族);空对象 = P1.5 服务端未上线,合并逻辑把它当普通来源处理。
 */
export const EMBEDDED_DISTRIBUTION_KEYRING: Record<string, string> = {};

export type DistributionKeysPayload = {
  version?: number;
  keys?: Array<{ kid: string; key: string }>;
  retired?: string[];
};

/** 服务端鉴权请求注入(main.ts 启动时调用;未配置=跳过懒刷新)。 */
let fetchWithAuthProvider: ((url: string) => Promise<Response>) | null = null;

export function setDistributionKeysAuthProvider(
  provider: ((url: string) => Promise<Response>) | null,
): void {
  fetchWithAuthProvider = provider;
}

const CACHE_FILE_NAME = 'skill-dist-keys-cache.json';

function cacheFilePath(): string {
  return path.join(app.getPath('userData'), CACHE_FILE_NAME);
}

type CachedKeyring = { version?: number; keys: Record<string, string> };

let cachedKeyring: CachedKeyring | null = null;

function readCachedKeyring(): CachedKeyring {
  if (cachedKeyring) return cachedKeyring;
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFilePath(), 'utf8')) as CachedKeyring;
    cachedKeyring = {
      version: typeof raw.version === 'number' ? raw.version : undefined,
      keys: (raw.keys && typeof raw.keys === 'object') ? raw.keys : {},
    };
  } catch {
    cachedKeyring = { keys: {} };
  }
  return cachedKeyring;
}

function writeCachedKeyring(keyring: CachedKeyring): void {
  cachedKeyring = keyring;
  try {
    fs.writeFileSync(cacheFilePath(), JSON.stringify(keyring, null, 2), { mode: 0o600 });
  } catch (error) {
    // 缓存写失败不影响内存态;下次 miss 再拉。
    console.warn('[skillDistributionKeys] failed to persist the keyring cache:', error);
  }
}

function parseServerKeyEntry(entry: unknown): { kid: string; key: string } | null {
  if (!entry || typeof entry !== 'object') return null;
  const kid = (entry as { kid?: unknown }).kid;
  const key = (entry as { key?: unknown }).key;
  if (typeof kid !== 'string' || typeof key !== 'string') return null;
  const keyBuffer = Buffer.from(key, 'base64');
  if (kid.length !== 16 || keyBuffer.length !== 32) return null;
  return { kid: kid.toLowerCase(), key };
}

/** 合并 keyring:内嵌 ∪ 缓存(内嵌优先——发版钥不可被缓存里的旧值覆盖;retired 剔除)。 */
export function getDistributionKeyring(): Map<string, Buffer> {
  const merged = new Map<string, Buffer>();
  const cached = readCachedKeyring();
  for (const [kid, key] of Object.entries(cached.keys)) {
    if (typeof key === 'string') {
      const buffer = Buffer.from(key, 'base64');
      if (buffer.length === 32) merged.set(kid.toLowerCase(), buffer);
    }
  }
  for (const [kid, key] of Object.entries(EMBEDDED_DISTRIBUTION_KEYRING)) {
    if (retiredEmbeddedKids.has(kid.toLowerCase())) continue;
    const buffer = Buffer.from(key, 'base64');
    if (buffer.length === 32) merged.set(kid.toLowerCase(), buffer);
  }
  return merged;
}

export function peekDistributionKeyringVersion(): number | undefined {
  return readCachedKeyring().version;
}

/**
 * 懒刷新(§14.4):装机 kid miss 时调用一次。best-effort——任何失败都只返回
 * fetched:false(静默退化),调用方随后用 miss 报"缺少分发密钥 kid=xxx"。
 *
 * 实际契约(服务端对接文档 2026-11-13,与设计稿的偏离):路径无 /api/v1 前缀;
 * **host = getAppBackendBaseUrl()(nextclaw-server,与 /api/skills/list 同一服务)**,
 * 不是 zs-admin——2026-11-16 实测 zs-admin 上该路径 404(此前误判为 Electron
 * net 栈怪癖,换 Node https/加 UA 都没治到病根;见 main.ts provider 处头注);
 * StandardResponse 信封,成功 = HTTP 200 且 code === 200(勿沿用技能列表的
 * code=0);无授权 = 200 + 空 keys(静默);未登录 = 401(静默)。retired 为
 * 全集(不限本人授权),收到即从缓存剔除。
 *
 * 2026-11-17 增补:返回本次拉取看到的**已退役 kid 集**——懒刷新只在 kid miss
 * 时触发,缓存(内存+磁盘,重启也在)里的已退役钥会一直"可用";装机方据返回值
 * 做"装前强制校验",kid 被退役剔除时报"已退役,无法安装"。
 */
export type DistributionKeysFetchResult = {
  fetched: boolean;
  /** 本次拉取服务端下发的已退役 kid(小写);拉取失败/无退役为空集。 */
  retiredKids: ReadonlySet<string>;
};

const EMPTY_FETCH_RESULT: DistributionKeysFetchResult = { fetched: false, retiredKids: new Set<string>() };

/**
 * 2026-11-17 bug 修复:装前校验必须 **全量拉取**(不带 since 参数)。
 *
 * 根因:增量拉取(?since=<version>)在版本持平时,服务端按契约返回空增量
 * {keys:[], retired:[]}——retired 列表为空。如果退役后已有任何一次拉取
 * (另一技能装机/缓存预热)把 version 拉到服务端当前值,后续装机的预拉
 * 就拿不到 retired 列表,退役判定丢失,用户看到通用"缺少分发密钥"而非
 * "已退役"专用指引。
 *
 * forceFull 跳过 since 参数 → 服务端总是返回全量(含完整 retired 列表)。
 */
export async function fetchDistributionKeysOnce(
  options?: { forceFull?: boolean },
): Promise<DistributionKeysFetchResult> {
  if (!fetchWithAuthProvider) return EMPTY_FETCH_RESULT;
  const cache = readCachedKeyring();
  // 装前校验传 forceFull → 不带 since → 服务端必返回全量(含完整 retired 集)。
  const since = options?.forceFull ? undefined : cache.version;
  const url = `${getAppBackendBaseUrl()}/api/skill-dist-keys`
    + (since !== undefined ? `?since=${since}` : '');
  try {
    const response = await fetchWithAuthProvider(url);
    if (!response.ok) {
      console.warn(`[skillDistributionKeys] server responded ${response.status} (url=${url}); keeping local keyring.`);
      return EMPTY_FETCH_RESULT;
    }
    const envelope = await response.json().catch((): null => null) as
      | { code?: unknown; message?: string; data?: DistributionKeysPayload }
      | null;
    if (!envelope || envelope.code !== 200 || !envelope.data) {
      // 401 信封也走这里(code:401)——静默退化,不报错。
      console.warn(`[skillDistributionKeys] envelope rejected (code=${String(envelope?.code)}); keeping local keyring.`);
      return EMPTY_FETCH_RESULT;
    }
    const payload = envelope.data;
    // 11-19 修复(企业授权隔离失效):全量响应 = 请求者**当前完整授权集**,
    // 必须 REPLACE 缓存而不是只 merge。此前 merge-only + 仅按 retired 剔除,
    // 存在两类永不过期的缓存钥:① 撤销授权——服务端语义是"下次请求 keys
    // 中对应 kid 消失"(SkillDistKeyService.revokeGrant 注释),该 kid 并不进
    // retired(钥仍全局在役,只是本人没了授权),客户端缓存里却一直"可用";
    // ② 同机换企业登录——缓存文件按 userData 存在,不分租户,A 登录期拉的
    // 钥切到 B 账号后照样可用。两者都让未授权企业继续装机(实测 2026-11-19)。
    // 服务端契约(SkillDistKeyService.getDistKeys):no-since 或版本前进时
    // 返回全量授权集;since>=version 时返回空增量(version 持平)。
    // 故 replace 判定 = 本次没带 since,或版本前进;增量持平响应保持 merge
    // 不动缓存(离线/无变化语义不变)。内嵌基线钥不参与 replace(getDistribution
    // Keyring 合并层仍内嵌优先,发版钥不受服务端授权变化影响)。
    const previousVersion = cache.version;
    const payloadVersion = typeof payload.version === 'number' ? payload.version : undefined;
    const replaceCache = since === undefined
      || (payloadVersion !== undefined
        && (previousVersion === undefined || payloadVersion > previousVersion));
    const nextKeys: Record<string, string> = replaceCache ? {} : { ...cache.keys };
    for (const rawEntry of payload.keys ?? []) {
      const entry = parseServerKeyEntry(rawEntry);
      if (entry) nextKeys[entry.kid] = entry.key;
    }
    const retiredSeen = new Set<string>();
    for (const retiredKid of payload.retired ?? []) {
      if (typeof retiredKid === 'string') {
        const normalized = retiredKid.toLowerCase();
        retiredSeen.add(normalized);
        delete nextKeys[normalized];
        // 内嵌常量不可变:retired 对内嵌钥记运行时退役标记(getDistributionKeyring 剔除)。
        retiredEmbeddedKids.add(normalized);
      }
    }
    writeCachedKeyring({
      version: payloadVersion ?? previousVersion,
      keys: nextKeys,
    });
    return { fetched: true, retiredKids: retiredSeen };
  } catch (error) {
    console.warn('[skillDistributionKeys] lazy fetch failed; keeping local keyring:', error);
    return EMPTY_FETCH_RESULT;
  }
}

// retired 列表也能退役内嵌钥:内嵌常量不可变,用运行时集合记录退役标记。
const retiredEmbeddedKids = new Set<string>();

/**
 * 11-19 企业授权可见性(第二道门):市场列表的加密技能按当前登录授权集过滤。
 * 服务端列表过滤是第一道门(findAuthorizedSkillIds,按 grants 表撤销标记);
 * 这里兜住一切上游缺口——行数据滞后(encrypted 标志手工维护,见下)、缓存、
 * 授权撤销未同步等:加密条目(encrypted===true)的 keyId 不在授权 keyring →
 * 隐藏。明文条目零过滤(兼容硬条款);加密条目缺 keyId → 保守隐藏(无 keyId
 * 的密文条目本来就装不了)。
 * 调用方约定:仅在钥匙全量拉取成功(fetched:true,缓存已 REPLACE 为当前
 * 登录授权集)后调用;拉取失败(离线降级)时不过滤——离线装机沿用缓存是
 * 既定降级语义,可见性跟随同一口径。
 */
export function filterEncryptedMarketplaceByEntitlement(
  entries: ReadonlyArray<unknown>,
  keyring: ReadonlyMap<string, Buffer>,
): Array<unknown> {
  const result: Array<unknown> = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      result.push(entry);
      continue;
    }
    const record = entry as { encrypted?: unknown; keyId?: unknown };
    if (record.encrypted !== true) {
      result.push(entry);
      continue;
    }
    const kid = typeof record.keyId === 'string' ? record.keyId.trim().toLowerCase() : '';
    if (kid !== '' && keyring.has(kid)) {
      result.push(entry);
    }
    // 未授权(或无 keyId)的加密条目:不进结果。
  }
  return result;
}

/** kid miss 时的完整路径:懒刷新一次 → 复查;仍未命中返回 null。 */
export async function getDistributionKeyWithLazyFetch(kid: string): Promise<Buffer | null> {
  const normalized = kid.toLowerCase();
  const current = getDistributionKeyring().get(normalized);
  if (current) return current;
  if ((await fetchDistributionKeysOnce()).fetched) {
    return getDistributionKeyring().get(normalized) ?? null;
  }
  return null;
}

/** Test-only:清空缓存态(磁盘不动)。 */
export function resetDistributionKeysStateForTests(): void {
  cachedKeyring = null;
  retiredEmbeddedKids.clear();
}
