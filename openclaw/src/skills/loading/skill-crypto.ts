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
export function decryptSkillFile(params: {
  bytes: Buffer;
  dirName: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const bytes = params.bytes;
  const dirName = params.dirName;
  if (!isEncryptedSkillBytes(bytes)) {
    throw new SkillCryptoError("malformed", "not an OCENC1 skill seal");
  }
  if (bytes[VERSION_OFFSET] !== SKILL_SEAL_VERSION) {
    throw new SkillCryptoError(
      "malformed",
      `unsupported skill seal version ${bytes[VERSION_OFFSET]}`,
    );
  }
  if (bytes[KEY_ID_LEN_OFFSET] !== KEY_ID_BYTES) {
    throw new SkillCryptoError("malformed", "unsupported skill seal key id length");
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
  const aad = Buffer.concat([bytes.subarray(0, AAD_PREFIX_BYTES), Buffer.from(dirName, "utf8")]);
  const decipher = createDecipheriv(CIPHER_ALGORITHM, key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new SkillCryptoError("auth-failed", `encrypted skill failed authentication (key id ${kid})`);
  }
}

/** Test-only: clears the process-global decrypt key registry. */
export function resetSkillDecryptKeysForTests(): void {
  skillDecryptKeys.clear();
}
