/**
 * Skill decryption master key management (app side).
 *
 * The local master key is a random 32-byte key + 8-byte kid, stored under
 * userData sealed with Electron safeStorage (DPAPI on Windows / Keychain on
 * macOS). On platforms where safeStorage is unavailable (headless Linux) the
 * key falls back to a plaintext JSON file with 0600 permissions plus a loud
 * warning — a documented degradation, never a silent one.
 *
 * The key is deliberately NOT derived from the marketplace distribution key:
 * leaking the distribution key must not break machine binding of deployed
 * copies (design doc §14.1).
 */
import { app, safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';

import { generateSkillSealKey, readSkillMarkdownWithKeys, unsealSkillMarkdown, type SkillSealErrorKind } from './skillSeal';

const KEY_FILE_ENCRYPTED = 'skill-decrypt-key.enc';
const KEY_FILE_PLAIN = 'skill-decrypt-key';

export type SkillMasterKey = { kid: string; key: Buffer };

export type MasterKeyMode = 'safe-storage' | 'plaintext-fallback';

let cachedMasterKey: SkillMasterKey | null = null;
let cachedMode: MasterKeyMode | null = null;

function encryptedKeyFilePath(): string {
  return path.join(app.getPath('userData'), KEY_FILE_ENCRYPTED);
}

function plainKeyFilePath(): string {
  return path.join(app.getPath('userData'), KEY_FILE_PLAIN);
}

function parseKeyPayload(raw: string): SkillMasterKey | null {
  try {
    const parsed = JSON.parse(raw) as { kid?: unknown; key?: unknown };
    if (typeof parsed.kid !== 'string' || typeof parsed.key !== 'string') {
      return null;
    }
    const key = Buffer.from(parsed.key, 'base64');
    if (parsed.kid.length !== 16 || key.length !== 32) {
      return null;
    }
    return { kid: parsed.kid.toLowerCase(), key };
  } catch {
    return null;
  }
}

/** True when safeStorage can seal the key on this platform. */
export function isSkillKeySealingAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

/** Loads the persisted master key without creating one; null when absent/corrupt. */
export function loadSkillMasterKey(): SkillMasterKey | null {
  if (isSkillKeySealingAvailable()) {
    try {
      const sealed = fs.readFileSync(encryptedKeyFilePath());
      const json = safeStorage.decryptString(sealed);
      return parseKeyPayload(json);
    } catch {
      // fall through to the plaintext fallback for pre-degradation installs
    }
  }
  try {
    const raw = fs.readFileSync(plainKeyFilePath(), 'utf8');
    return parseKeyPayload(raw);
  } catch {
    return null;
  }
}

function persistMasterKey(masterKey: SkillMasterKey, mode: MasterKeyMode): void {
  const payload = JSON.stringify({ kid: masterKey.kid, key: masterKey.key.toString('base64') });
  if (mode === 'safe-storage') {
    fs.writeFileSync(encryptedKeyFilePath(), safeStorage.encryptString(payload), { mode: 0o600 });
    return;
  }
  console.warn(
    '[skillCrypto] safeStorage unavailable — storing the skill decryption key in plaintext at ' +
      plainKeyFilePath() +
      ' (0600). Copying the whole userData directory off this machine would expose encrypted skills; ' +
      'this is the documented Linux degraded mode.',
  );
  fs.writeFileSync(plainKeyFilePath(), payload, { mode: 0o600 });
}

/**
 * Load-or-create the machine's skill master key. Creating happens at most
 * once per install; the key survives app updates because it lives in userData.
 */
export function ensureSkillMasterKey(): SkillMasterKey | null {
  if (cachedMasterKey) {
    return cachedMasterKey;
  }
  const existing = loadSkillMasterKey();
  if (existing) {
    cachedMasterKey = existing;
    cachedMode = isSkillKeySealingAvailable() ? 'safe-storage' : 'plaintext-fallback';
    return cachedMasterKey;
  }
  // Create: prefer safeStorage; degrade to plaintext only when unavailable.
  const mode: MasterKeyMode = isSkillKeySealingAvailable() ? 'safe-storage' : 'plaintext-fallback';
  const created = generateSkillSealKey();
  try {
    persistMasterKey(created, mode);
  } catch (error) {
    console.error('[skillCrypto] failed to persist the skill master key:', error);
    return null;
  }
  cachedMasterKey = created;
  cachedMode = mode;
  return cachedMasterKey;
}

/** Test-only: clears the in-memory cache (disk state is untouched). */
export function resetSkillMasterKeyCacheForTests(): void {
  cachedMasterKey = null;
  cachedMode = null;
}

/**
 * 11-12 §4.5 重置密钥:生成全新主钥并覆盖封存(旧钥作废)。返回新钥或 null。
 * 调用方随后的编排(逐技能恢复)由 SkillManager.resetEncryptedSkillsWithNewMasterKey 承担。
 */
export function resetSkillMasterKey(): SkillMasterKey | null {
  const mode: MasterKeyMode = isSkillKeySealingAvailable() ? 'safe-storage' : 'plaintext-fallback';
  const created = generateSkillSealKey();
  try {
    persistMasterKey(created, mode);
  } catch (error) {
    console.error('[skillCrypto] failed to persist the reset master key:', error);
    return null;
  }
  cachedMasterKey = created;
  cachedMode = mode;
  // 旧密文全部不可解 → 旧内存注册表同步作废(引擎侧 keyfile 会在下次 spawn 前被
  // 新钥 keyfile 覆盖;加密技能恢复由 migrate/reset 编排逐个重装/重物化)。
  console.log('[skillCrypto] master key reset: new kid=' + created.kid + ' (old seals are now unreadable)');
  return created;
}

/** Keyring view of the master key for seal/unseal helpers. */
export function masterKeyAsKeyring(): Map<string, Buffer> {
  const masterKey = ensureSkillMasterKey();
  const map = new Map<string, Buffer>();
  if (masterKey) {
    map.set(masterKey.kid, masterKey.key);
  }
  return map;
}

/** Unseals with the local master key; surfaced as a lock-state reason on failure. */
export function decryptSkillMarkdownWithMasterKey(params: {
  bytes: Buffer;
  dirName: string;
}): { ok: true; plain: string } | { ok: false; kind: SkillSealErrorKind | 'no-master-key'; message: string } {
  const keyring = masterKeyAsKeyring();
  if (keyring.size === 0) {
    return { ok: false, kind: 'no-master-key', message: 'skill master key unavailable on this machine' };
  }
  const result = unsealSkillMarkdown({ bytes: params.bytes, dirName: params.dirName, keys: keyring });
  if (result.ok) {
    return { ok: true, plain: result.plain };
  }
  return { ok: false, kind: result.kind, message: result.message };
}

/**
 * One-shot keyfile payload for the engine (§4.3): the engine consumes and
 * deletes the file at its first skill load; the writer must be the gateway
 * spawn path so crash respawns also get keys.
 */
export function buildSkillDecryptKeyfilePayload(): { keys: Array<{ kid: string; key: string }> } | null {
  const masterKey = ensureSkillMasterKey();
  if (!masterKey) {
    return null;
  }
  return { keys: [{ kid: masterKey.kid, key: masterKey.key.toString('base64') }] };
}

/**
 * Writes the one-shot engine keyfile into the engine state dir (§4.3).
 * Idempotent: every gateway spawn rewrites it, so stale files from engines
 * that died before consuming are simply replaced. Rotation later widens the
 * payload to a key union — the engine merges whatever it reads.
 */
export function writeSkillDecryptKeyfile(stateDir: string): boolean {
  const payload = buildSkillDecryptKeyfilePayload();
  if (!payload) {
    return false;
  }
  const keyfilePath = path.join(stateDir, 'skill-decrypt.keyfile');
  try {
    fs.writeFileSync(keyfilePath, JSON.stringify(payload), { mode: 0o600 });
    return true;
  } catch (error) {
    console.error('[skillCrypto] failed to write the engine decrypt keyfile:', error);
    return false;
  }
}

/**
 * Unified app-side skill markdown read (design §6 Commit B): plaintext passes
 * through, sealed files decrypt with the local master key, and unreadable or
 * missing files return null so callers fall back exactly like they did for
 * plain read failures. Callers that need the failure reason for lock-state UI
 * use readSkillMarkdownWithKeys directly.
 */
export function readSkillMarkdownForApp(skillDir: string): string | null {
  const status = readSkillMarkdownWithKeys({ skillDir, keys: masterKeyAsKeyring() });
  if (status.status === 'plain' || status.status === 'sealed') {
    return status.content;
  }
  return null;
}
