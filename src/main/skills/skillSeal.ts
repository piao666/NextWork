/**
 * OCENC1 v1 skill seal primitives (app side).
 *
 * Byte-for-byte compatible with the engine implementation in
 * openclaw/src/skills/loading/skill-crypto.ts (per the design doc
 * docs/1111-技能静态加密与运行时内存解密-设计方案.md §3: the two sides each
 * implement the format independently and never share a module boundary).
 *
 * Layout: magic(6) | version(1) | keyIdLen(1) | keyId(8) | nonce(12) | ciphertext(N) | authTag(16)
 * AAD = first 16 header bytes + skill directory basename (UTF-8).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SKILL_SEAL_MAGIC = 'OCENC1';
export const SKILL_SEAL_VERSION = 1;

const MAGIC_BYTES = Buffer.from(SKILL_SEAL_MAGIC, 'ascii');
const VERSION_OFFSET = MAGIC_BYTES.length;
const KEY_ID_LEN_OFFSET = VERSION_OFFSET + 1;
const KEY_ID_OFFSET = KEY_ID_LEN_OFFSET + 1;
const KEY_ID_BYTES = 8;
const NONCE_OFFSET = KEY_ID_OFFSET + KEY_ID_BYTES;
const NONCE_BYTES = 12;
const HEADER_BYTES = NONCE_OFFSET + NONCE_BYTES;
const TAG_BYTES = 16;
/** Fixed seal overhead: 44 bytes. */
export const SKILL_SEAL_OVERHEAD_BYTES = HEADER_BYTES + TAG_BYTES;
const AAD_PREFIX_BYTES = KEY_ID_OFFSET + KEY_ID_BYTES;
const KEY_BYTES = 32;
const CIPHER_ALGORITHM = 'aes-256-gcm';

export type SkillSealErrorKind = 'no-key' | 'unknown-key-id' | 'auth-failed' | 'malformed';

export class SkillSealError extends Error {
  readonly kind: SkillSealErrorKind;

  constructor(kind: SkillSealErrorKind, message: string) {
    super(message);
    this.name = 'SkillSealError';
    this.kind = kind;
  }
}

/** Well-formed-sized buffer carrying the OCENC1 magic. */
export function isEncryptedSkillBytes(bytes: Buffer): boolean {
  return (
    bytes.length >= SKILL_SEAL_OVERHEAD_BYTES &&
    bytes.subarray(0, MAGIC_BYTES.length).equals(MAGIC_BYTES)
  );
}

/** Seal key id as lowercase hex, or undefined when the buffer is not a v1 seal. */
export function skillSealKeyId(bytes: Buffer): string | undefined {
  if (!isEncryptedSkillBytes(bytes)) {
    return undefined;
  }
  if (bytes[VERSION_OFFSET] !== SKILL_SEAL_VERSION || bytes[KEY_ID_LEN_OFFSET] !== KEY_ID_BYTES) {
    return undefined;
  }
  return bytes.subarray(KEY_ID_OFFSET, KEY_ID_OFFSET + KEY_ID_BYTES).toString('hex');
}

/** Generates a fresh distribution/master key pair: 16-char hex kid + 32-byte key. */
export function generateSkillSealKey(): { kid: string; key: Buffer } {
  return { kid: randomBytes(KEY_ID_BYTES).toString('hex'), key: randomBytes(KEY_BYTES) };
}

/** Seals plaintext markdown; dirName is the AAD binding (final install directory name). */
export function sealSkillMarkdown(params: {
  plain: string;
  dirName: string;
  key: Buffer;
  kid: string;
}): Buffer {
  if (params.key.length !== KEY_BYTES) {
    throw new SkillSealError('malformed', `seal key must be ${KEY_BYTES} bytes`);
  }
  const keyId = Buffer.from(params.kid, 'hex');
  if (keyId.length !== KEY_ID_BYTES) {
    throw new SkillSealError('malformed', 'seal kid must be 16 hex characters');
  }
  const header = Buffer.concat([MAGIC_BYTES, Buffer.from([SKILL_SEAL_VERSION, keyId.length]), keyId]);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER_ALGORITHM, params.key, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(params.dirName, 'utf8')]));
  const ciphertext = Buffer.concat([cipher.update(params.plain, 'utf8'), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

// 形状说明:本项目 tsc 非 strict,布尔字面量判别会被拓宽成 boolean(判别联合
// 窄化失效),因此两分支用互补可选字段,消费方按 result.ok 真值分流后各取所需。
export type UnsealResult =
  | { ok: true; plain: string; kind?: undefined; message?: undefined }
  | { ok: false; kind: SkillSealErrorKind; message: string; plain?: undefined };

// ── 11-17 附属文件密封(全文件加密契约)──────────────────────────────────────
// SKILL.md 之外的包内文件(scripts/references/数据)同走 OCENC1,但 AAD 用**固定
// 标记**而非目录名:模型/脚本读文件的路径形态千变万化(workspace 形态/SKILLs
// junction 形态/相对路径),路径派生 AAD 会炸;固定 AAD 只牺牲"防目录内挪动"
// 这个无关紧要属性,换来任意读取点可解。本常量是四方契约:发布 CLI
//(scripts/skill-encrypt/encrypt-skill.mjs)、发布 GUI(batch_dept/skill_encrypt_gui.py)、
// 装机环(这里)、runtime(skill-crypto 补丁)必须逐字节一致。
export const SUPPLEMENTARY_AAD_NAME = 'supplementary';

/** 密封一个附属文件(字节级,固定 AAD)。 */
export function sealSupplementaryFile(params: {
  bytes: Buffer;
  key: Buffer;
  kid: string;
}): Buffer {
  if (params.key.length !== KEY_BYTES) {
    throw new SkillSealError('malformed', `seal key must be ${KEY_BYTES} bytes`);
  }
  const keyId = Buffer.from(params.kid, 'hex');
  if (keyId.length !== KEY_ID_BYTES) {
    throw new SkillSealError('malformed', 'seal kid must be 16 hex characters');
  }
  const header = Buffer.concat([MAGIC_BYTES, Buffer.from([SKILL_SEAL_VERSION, keyId.length]), keyId]);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER_ALGORITHM, params.key, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(SUPPLEMENTARY_AAD_NAME, 'utf8')]));
  const ciphertext = Buffer.concat([cipher.update(params.bytes), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

export type SupplementaryUnsealResult =
  | { ok: true; content: Buffer; kind?: undefined; message?: undefined }
  | { ok: false; kind: SkillSealErrorKind; message: string; content?: undefined };

/** 解封附属文件(字节级,固定 AAD);非密封输入返回 malformed。 */
export function unsealSupplementaryFile(params: {
  bytes: Buffer;
  keys: ReadonlyMap<string, Buffer>;
}): SupplementaryUnsealResult {
  const bytes = params.bytes;
  if (!isEncryptedSkillBytes(bytes)) {
    return { ok: false, kind: 'malformed', message: 'not an OCENC1 skill seal' };
  }
  if (bytes[VERSION_OFFSET] !== SKILL_SEAL_VERSION) {
    return { ok: false, kind: 'malformed', message: `unsupported skill seal version ${bytes[VERSION_OFFSET]}` };
  }
  if (bytes[KEY_ID_LEN_OFFSET] !== KEY_ID_BYTES) {
    return { ok: false, kind: 'malformed', message: 'unsupported skill seal key id length' };
  }
  const kid = bytes.subarray(KEY_ID_OFFSET, KEY_ID_OFFSET + KEY_ID_BYTES).toString('hex');
  const key = params.keys.get(kid);
  if (!key) {
    if (params.keys.size === 0) {
      return { ok: false, kind: 'no-key', message: 'no skill decrypt key is available on this machine' };
    }
    return { ok: false, kind: 'unknown-key-id', message: `skill decrypt key id not present: ${kid}` };
  }
  const nonce = bytes.subarray(NONCE_OFFSET, NONCE_OFFSET + NONCE_BYTES);
  const ciphertext = bytes.subarray(HEADER_BYTES, bytes.length - TAG_BYTES);
  const authTag = bytes.subarray(bytes.length - TAG_BYTES);
  const aad = Buffer.concat([bytes.subarray(0, AAD_PREFIX_BYTES), Buffer.from(SUPPLEMENTARY_AAD_NAME, 'utf8')]);
  const decipher = createDecipheriv(CIPHER_ALGORITHM, key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  try {
    const content = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { ok: true, content };
  } catch {
    return { ok: false, kind: 'auth-failed', message: `encrypted skill file failed authentication (key id ${kid})` };
  }
}

/** Non-throwing unseal for call sites that surface lock states instead of exceptions. */
export function unsealSkillMarkdown(params: {
  bytes: Buffer;
  dirName: string;
  keys: ReadonlyMap<string, Buffer>;
}): UnsealResult {
  const bytes = params.bytes;
  if (!isEncryptedSkillBytes(bytes)) {
    return { ok: false, kind: 'malformed', message: 'not an OCENC1 skill seal' };
  }
  if (bytes[VERSION_OFFSET] !== SKILL_SEAL_VERSION) {
    return { ok: false, kind: 'malformed', message: `unsupported skill seal version ${bytes[VERSION_OFFSET]}` };
  }
  if (bytes[KEY_ID_LEN_OFFSET] !== KEY_ID_BYTES) {
    return { ok: false, kind: 'malformed', message: 'unsupported skill seal key id length' };
  }
  const kid = bytes.subarray(KEY_ID_OFFSET, KEY_ID_OFFSET + KEY_ID_BYTES).toString('hex');
  const key = params.keys.get(kid);
  if (!key) {
    if (params.keys.size === 0) {
      return { ok: false, kind: 'no-key', message: 'no skill decrypt key is available on this machine' };
    }
    return { ok: false, kind: 'unknown-key-id', message: `skill decrypt key id not present: ${kid}` };
  }
  const nonce = bytes.subarray(NONCE_OFFSET, NONCE_OFFSET + NONCE_BYTES);
  const ciphertext = bytes.subarray(HEADER_BYTES, bytes.length - TAG_BYTES);
  const authTag = bytes.subarray(bytes.length - TAG_BYTES);
  const aad = Buffer.concat([bytes.subarray(0, AAD_PREFIX_BYTES), Buffer.from(params.dirName, 'utf8')]);
  const decipher = createDecipheriv(CIPHER_ALGORITHM, key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  try {
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return { ok: true, plain };
  } catch {
    return { ok: false, kind: 'auth-failed', message: `encrypted skill failed authentication (key id ${kid})` };
  }
}

/**
 * Encrypts SKILL.md in place with an atomic temp+rename swap.
 * AAD binds finalDirName (the post-materialization directory name), NOT the
 * staging directory name — every encryption happens on staging copies whose
 * basename differs from the final install directory.
 * Returns true when the file was sealed, false when there was nothing to do
 * (missing file or already sealed).
 */
export function encryptSkillFileInPlace(params: {
  skillFile: string;
  finalDirName: string;
  key: Buffer;
  kid: string;
}): boolean {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(params.skillFile);
  } catch {
    return false;
  }
  if (isEncryptedSkillBytes(bytes)) {
    return false;
  }
  const sealed = sealSkillMarkdown({
    plain: bytes.toString('utf8'),
    dirName: params.finalDirName,
    key: params.key,
    kid: params.kid,
  });
  const tempFile = `${params.skillFile}.ocenc-tmp`;
  fs.writeFileSync(tempFile, sealed);
  fs.renameSync(tempFile, params.skillFile);
  return true;
}

/** Convenience wrapper sealing <skillDir>/SKILL.md. */
export function encryptSkillDirInPlace(params: {
  skillDir: string;
  finalDirName: string;
  key: Buffer;
  kid: string;
}): boolean {
  return encryptSkillFileInPlace({
    skillFile: path.join(params.skillDir, 'SKILL.md'),
    finalDirName: params.finalDirName,
    key: params.key,
    kid: params.kid,
  });
}

export type ReadSkillMarkdownStatus =
  | { status: 'plain'; content: string }
  | { status: 'sealed'; content: string }
  | { status: 'sealed-unreadable'; kind: SkillSealErrorKind; message: string }
  | { status: 'missing' };

/**
 * Unified app-side read of a skill directory's SKILL.md: plaintext passes
 * through, sealed files decrypt with the provided keys, missing files report
 * 'missing', and unreadable seals surface their reason so callers can drive
 * lock states instead of silently treating the skill as absent.
 */
export function readSkillMarkdownWithKeys(params: {
  skillDir: string;
  keys: ReadonlyMap<string, Buffer>;
}): ReadSkillMarkdownStatus {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(params.skillDir, 'SKILL.md'));
  } catch {
    return { status: 'missing' };
  }
  if (!isEncryptedSkillBytes(bytes)) {
    return { status: 'plain', content: bytes.toString('utf8') };
  }
  const dirName = path.basename(path.resolve(params.skillDir));
  const result = unsealSkillMarkdown({ bytes, dirName, keys: params.keys });
  if (result.ok) {
    return { status: 'sealed', content: result.plain };
  }
  return { status: 'sealed-unreadable', kind: result.kind, message: result.message };
}

/** Cheap on-disk magic sniff; never throws. */
export function isEncryptedSkillFileSync(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const prefix = Buffer.alloc(MAGIC_BYTES.length);
    // fs.readSync returns the byte count (a number) in this overload.
    const bytesRead = fs.readSync(fd, prefix, 0, prefix.length, 0);
    return bytesRead === prefix.length && prefix.equals(MAGIC_BYTES);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best effort close.
      }
    }
  }
}
