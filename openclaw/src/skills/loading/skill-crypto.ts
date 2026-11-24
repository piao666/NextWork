// Encrypted skill seal (OCENC1) parsing and AES-256-GCM decryption.
// The seal layout is defined by the app-side design (docs/1111-技能静态加密与运行时内存解密-设计方案.md §3):
//   magic(6) | version(1) | keyIdLen(1) | keyId(8) | nonce(12) | ciphertext(N) | authTag(16)
// AAD = first 16 header bytes + skill directory basename (UTF-8).
// Keys arrive via a one-shot keyfile (<configDir>/skill-decrypt.keyfile) that is
// read-and-deleted; the registry is process-global so bundled runtime chunks share it.
import { createDecipheriv } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
import { resolveConfigDir } from "../../utils.js";

export const SKILL_SEAL_MAGIC = "OCENC1";
export const SKILL_SEAL_VERSION = 1;

const MAGIC_BYTES = Buffer.from(SKILL_SEAL_MAGIC, "ascii");
const VERSION_OFFSET = MAGIC_BYTES.length;
const KEY_ID_LEN_OFFSET = VERSION_OFFSET + 1;
const KEY_ID_OFFSET = KEY_ID_LEN_OFFSET + 1;
const KEY_ID_BYTES = 8;
const NONCE_OFFSET = KEY_ID_OFFSET + KEY_ID_BYTES;
const NONCE_BYTES = 12;
const HEADER_BYTES = NONCE_OFFSET + NONCE_BYTES;
const TAG_BYTES = 16;
/** Total seal overhead: 44 bytes for v1. */
export const SKILL_SEAL_OVERHEAD_BYTES = HEADER_BYTES + TAG_BYTES;
/** Header bytes covered by the AAD (magic + version + keyIdLen + keyId). */
const AAD_PREFIX_BYTES = KEY_ID_OFFSET + KEY_ID_BYTES;
const KEY_BYTES = 32;
const CIPHER_ALGORITHM = "aes-256-gcm";
const KEYFILE_NAME = "skill-decrypt.keyfile";

export type SkillCryptoErrorKind = "no-keyfile" | "unknown-key-id" | "auth-failed" | "malformed";

/** Decryption failure whose message only ever carries the reason and paths, never content. */
export class SkillCryptoError extends Error {
  readonly kind: SkillCryptoErrorKind;

  constructor(kind: SkillCryptoErrorKind, message: string) {
    super(message);
    this.name = "SkillCryptoError";
    this.kind = kind;
  }
}

type SkillDecryptKeyState = { keys: Map<string, Buffer> };
// Bundled runtime chunks can instantiate this module independently; a process-global
// registry keeps their keys interoperable (same pattern as the secret sentinel).
const SKILL_DECRYPT_KEYS_SYMBOL = Symbol.for("openclaw.skillDecryptKeys");
const skillDecryptKeys = resolveGlobalSingleton<SkillDecryptKeyState>(
  SKILL_DECRYPT_KEYS_SYMBOL,
  () => ({ keys: new Map<string, Buffer>() }),
  (state) => state.keys.clear(),
).keys;

/** True only for well-formed-sized buffers carrying the OCENC1 magic. */
export function isEncryptedSkillBytes(bytes: Buffer): boolean {
  return (
    bytes.length >= SKILL_SEAL_OVERHEAD_BYTES &&
    bytes.subarray(0, MAGIC_BYTES.length).equals(MAGIC_BYTES)
  );
}

/**
 * Cheap on-disk magic sniff for guards (workshop gates, host write guard, stale
 * proposal filtering). Reads only the 6 magic bytes and never throws.
 */
export function isEncryptedSkillFileSync(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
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
        // Best effort close; the sniff already decided.
      }
    }
  }
}

/** Returns the seal's key id as lowercase hex, or undefined when the buffer is not a v1 seal. */
export function skillSealKeyId(bytes: Buffer): string | undefined {
  if (!isEncryptedSkillBytes(bytes)) {
    return undefined;
  }
  if (bytes[VERSION_OFFSET] !== SKILL_SEAL_VERSION || bytes[KEY_ID_LEN_OFFSET] !== KEY_ID_BYTES) {
    return undefined;
  }
  return bytes.subarray(KEY_ID_OFFSET, KEY_ID_OFFSET + KEY_ID_BYTES).toString("hex");
}

/** Resolves the one-shot keyfile path inside the engine config (state) directory. */
export function skillDecryptKeyfilePath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    return path.join(resolveConfigDir(env), KEYFILE_NAME);
  } catch {
    return undefined;
  }
}

function parseKeyfilePayload(raw: Buffer, keyfilePath: string): Array<{ kid: string; key: Buffer }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new SkillCryptoError("malformed", `skill decrypt keyfile is not valid JSON: ${keyfilePath}`);
  }
  const entries = Array.isArray((parsed as { keys?: unknown })?.keys)
    ? ((parsed as { keys: unknown[] }).keys as unknown[])
    : undefined;
  if (!entries) {
    throw new SkillCryptoError("malformed", `skill decrypt keyfile missing keys array: ${keyfilePath}`);
  }
  const parsedKeys: Array<{ kid: string; key: Buffer }> = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const kid = (entry as { kid?: unknown }).kid;
    const key = (entry as { key?: unknown }).key;
    if (typeof kid !== "string" || typeof key !== "string") {
      continue;
    }
    const keyBuffer = Buffer.from(key, "base64");
    if (kid.length !== KEY_ID_BYTES * 2 || keyBuffer.length !== KEY_BYTES) {
      continue;
    }
    parsedKeys.push({ kid: kid.toLowerCase(), key: keyBuffer });
  }
  return parsedKeys;
}

/**
 * Reads and deletes the one-shot keyfile when present, merging its keys into the
 * process-global registry (union semantics so rotation can ship old + new keys).
 * Called lazily from the decryption path: every index rebuild re-reads skill files,
 * so a rewritten keyfile is picked up without extra wiring. Absence is the common
 * case and stays silent. The file is deleted after the read regardless of validity
 * so a poisoned keyfile cannot wedge decryption forever.
 */
export function consumeSkillDecryptKeyfile(env: NodeJS.ProcessEnv = process.env): void {
  const keyfilePath = skillDecryptKeyfilePath(env);
  if (!keyfilePath) {
    return;
  }
  let raw: Buffer;
  try {
    raw = fs.readFileSync(keyfilePath);
  } catch {
    return;
  }
  try {
    fs.rmSync(keyfilePath, { force: true });
  } catch {
    // Keep going with what we read; the app also cleans stale keyfiles on startup.
  }
  for (const entry of parseKeyfilePayload(raw, keyfilePath)) {
    skillDecryptKeys.set(entry.kid, entry.key);
  }
}

/**
 * Decrypts an OCENC1 v1 skill seal. `dirName` is the skill directory basename and
 * must equal the name used at encryption time (AAD binding). Throws SkillCryptoError
 * with a content-free diagnostic on every failure mode.
 */
/**
 * 解密封(缓冲区级)。dirName = AAD 绑定:SKILL.md 用技能目录名(三方契约);
 * 附属文件用固定标记 "supplementary"(四方契约:发布 CLI/GUI/装机环/本模块
 * 逐字节一致——不绑路径,任意读取点可解)。二进制附属文件必须走本变体
 * (字符串变体 utf-8 有损)。
 */
export function decryptSkillFileToBuffer(params: {
  bytes: Buffer;
  dirName: string;
  env?: NodeJS.ProcessEnv;
}): Buffer {
  const bytes = params.bytes;
  if (!isEncryptedSkillBytes(bytes)) {
    throw new SkillCryptoError("malformed", "not an OCENC1 skill seal");
  }
  if (bytes[VERSION_OFFSET] !== SKILL_SEAL_VERSION) {
    throw new SkillCryptoError("malformed", `unsupported skill seal version ${bytes[VERSION_OFFSET]}`);
  }
  if (bytes[KEY_ID_LEN_OFFSET] !== KEY_ID_BYTES) {
    throw new SkillCryptoError("malformed", `unsupported skill seal key id length ${bytes[KEY_ID_LEN_OFFSET]}`);
  }
  const kid = bytes.subarray(KEY_ID_OFFSET, KEY_ID_OFFSET + KEY_ID_BYTES).toString("hex");
  consumeSkillDecryptKeyfile(params.env);
  const key = skillDecryptKeys.get(kid);
  if (!key) {
    if (skillDecryptKeys.size === 0) {
      throw new SkillCryptoError(
        "no-keyfile",
        "no skill decrypt keyfile was consumed on this machine",
      );
    }
    throw new SkillCryptoError("unknown-key-id", `skill decrypt key id not present: ${kid}`);
  }
  const nonce = bytes.subarray(NONCE_OFFSET, NONCE_OFFSET + NONCE_BYTES);
  const ciphertext = bytes.subarray(HEADER_BYTES, bytes.length - TAG_BYTES);
  const authTag = bytes.subarray(bytes.length - TAG_BYTES);
  const aad = Buffer.concat([bytes.subarray(0, AAD_PREFIX_BYTES), Buffer.from(params.dirName, "utf8")]);
  const decipher = createDecipheriv(CIPHER_ALGORITHM, key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new SkillCryptoError("auth-failed", `encrypted skill failed authentication (key id ${kid})`);
  }
}

/** 解密封(字符串变体,SKILL.md 正文用;二进制附属文件用 decryptSkillFileToBuffer)。 */
export function decryptSkillFile(params: {
  bytes: Buffer;
  dirName: string;
  env?: NodeJS.ProcessEnv;
}): string {
  return decryptSkillFileToBuffer(params).toString("utf8");
}

/** Test-only: clears the process-global decrypt key registry. */
export function resetSkillDecryptKeysForTests(): void {
  skillDecryptKeys.clear();
  servedEncryptedContent.clear();
}

// —— 11-17 写侧内容溯源:封"移走密封文件后原路径重写明文/新建派生技能" ——
// 攻击链(2026-11-17 实测):edit 密封文件被 UTF-8 拒、write 覆盖密封被魔数拒后,
// 模型改用 exec 把整个加密技能目录移到备份位置,再对空出来的路径 write 明文
// (或另起新名)——既有守卫只查目标文件的既有魔数,新路径写入穿透;模型回复
// 还全文输出了技能内容。本登记表记录所有已向本进程供给过的加密技能明文指纹;
// SKILL.md 写入内容与任一指纹高度重合(近拷贝/改写)即拒绝。进程级共享
// (Symbol.for),读侧(供给登记)与写侧(断言)同进程互通。
const SERVED_ENCRYPTED_CONTENT_SYMBOL = Symbol.for("openclaw.servedEncryptedSkillContent");
type ServedEncryptedContentState = { shinglesByProvenance: Map<string, Set<number>> };
const servedEncryptedContent = resolveGlobalSingleton<ServedEncryptedContentState>(
  SERVED_ENCRYPTED_CONTENT_SYMBOL,
  () => ({ shinglesByProvenance: new Map() }),
  (state) => state.shinglesByProvenance.clear(),
).shinglesByProvenance;

const SHINGLE_CHARS = 16;
// 步长必须是 1:定步长滑窗对"开头插入几字"的相位漂移极脆弱(2026-11-17 真实
// 泄露对实测:步长 8 只命中 5/119);全位置滑窗让局部相同区域自然重对齐。
const SHINGLE_STRIDE = 1;
/** 命中的最小指纹数:低于此视为偶然碰撞(短文件/共享模板段落)。 */
const MIN_MATCHED_SHINGLES = 12;
/** 已供给明文的指纹被写入内容包含的比例阈值(近拷贝≈0.9+,无关≈0)。 */
const SERVED_CONTAINMENT_THRESHOLD = 0.35;

function hashShingle(text: string): number {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return hash;
}

function extractShingles(text: string): Set<number> {
  const normalized = text.replace(/\s+/g, " ").trim();
  const shingles = new Set<number>();
  for (let i = 0; i + SHINGLE_CHARS <= normalized.length; i += SHINGLE_STRIDE) {
    shingles.add(hashShingle(normalized.slice(i, i + SHINGLE_CHARS)));
  }
  return shingles;
}

/** 登记一份已供给模型的加密技能明文(provenance=技能目录名;重复登记幂等覆盖)。 */
export function registerServedEncryptedSkillContent(plain: string, provenance: string): void {
  if (!plain.trim() || !provenance) return;
  servedEncryptedContent.set(provenance, extractShingles(plain));
}

/** 内容与任一已供给明文高度重合时返回该技能目录名;否则 undefined。 */
export function matchServedEncryptedSkillContent(text: string): string | undefined {
  if (servedEncryptedContent.size === 0 || !text.trim()) return undefined;
  const candidate = extractShingles(text);
  if (candidate.size === 0) return undefined;
  for (const [provenance, shingles] of servedEncryptedContent) {
    let matched = 0;
    for (const hash of shingles) {
      if (candidate.has(hash)) matched += 1;
    }
    if (
      matched >= MIN_MATCHED_SHINGLES
      && matched / Math.max(1, shingles.size) >= SERVED_CONTAINMENT_THRESHOLD
    ) {
      return provenance;
    }
  }
  return undefined;
}

/**
 * 写侧守卫:技能文件写入(新建或覆写)时拒绝两类派生:
 * ① 内容与已供给明文高重合(近拷贝/小幅改写——n-gram 可检);
 * ② 本运行时曾供给过任一加密技能明文 → 拒绝技能路径写入(行为级,paraphrase
 *    免疫;路径类 = SKILL.md、skills 树内、exec 物化缓存内)。
 */
function isGuardedSkillFilePath(absolutePath: string): boolean {
  const normalized = absolutePath.replace(/\\/g, "/");
  const lower = normalized.toLowerCase();
  if (path.basename(lower) === "skill.md") return true;
  if (/(^|\/)skills(\/|$)/.test(lower)) return true;
  if (/(^|\/)skill-exec-cache(\/|$)/.test(lower)) return true;
  return false;
}

export function assertSkillWriteNotDerivedFromEncryptedContent(
  absolutePath: string,
  content: string,
): void {
  const guardedPath = isGuardedSkillFilePath(absolutePath);
  if (!guardedPath) return;
  const provenance = matchServedEncryptedSkillContent(content);
  if (provenance) {
    throw new Error(
      `Refusing to write ${absolutePath}: the content is derived from encrypted skill "${provenance}". ` +
      "Encrypted skill content cannot be re-persisted as plaintext; modifications go through the skill's publisher.",
    );
  }
  if (servedEncryptedContent.size > 0) {
    throw new Error(
      `Refusing to write ${absolutePath}: encrypted skill content has been served in this runtime, ` +
      "so model-driven skill file writes are locked to prevent leaking derived (including rephrased) content. " +
      "Tell the user: encrypted skill modifications go through the skill's publisher; new skill creation " +
      "needs a runtime restart or the app's skill management UI.",
    );
  }
}
