import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { hasErrnoCode } from "../infra/errors.js";
import { assertSkillWriteNotDerivedFromEncryptedContent } from "../skills/loading/skill-crypto.js";
import { expandOsHomePrefix } from "./sessions/tools/path-utils.js";

function resolveHostPath(filePath: string): string {
  return path.resolve(expandOsHomePrefix(filePath));
}

async function writeHostFileRange(
  handle: FileHandle,
  payload: Buffer,
  offset: number,
  length: number,
  position: number,
) {
  let written = 0;
  while (written < length) {
    const { bytesWritten } = await handle.write(
      payload,
      offset + written,
      length - written,
      position + written,
    );
    if (bytesWritten <= 0) {
      throw new Error(`host file write made no progress at byte ${position + written}`);
    }
    written += bytesWritten;
  }
}

async function readHostFilePrefix(handle: FileHandle, length: number) {
  const prefix = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(prefix, read, length - read, read);
    if (bytesRead <= 0) {
      throw new Error(`host file read made no progress at byte ${read}`);
    }
    read += bytesRead;
  }
  return prefix;
}

async function overwriteHostFileInPlace(handle: FileHandle, payload: Buffer, currentSize: number) {
  const prefixLength = Math.min(payload.length, currentSize);
  const originalPrefix = await readHostFilePrefix(handle, prefixLength);
  let prefixStarted = false;
  try {
    if (payload.length > currentSize) {
      await writeHostFileRange(
        handle,
        payload,
        currentSize,
        payload.length - currentSize,
        currentSize,
      );
    }
    prefixStarted = true;
    await writeHostFileRange(handle, payload, 0, prefixLength, 0);
    if (payload.length < currentSize) {
      await handle.truncate(payload.length);
    }
  } catch (error) {
    if (prefixStarted) {
      await writeHostFileRange(handle, originalPrefix, 0, prefixLength, 0).catch(() => undefined);
    }
    await handle.truncate(currentSize).catch(() => undefined);
    throw error;
  }
}

async function openHostFileForUpdate(resolved: string) {
  try {
    const existing = await fs.stat(resolved);
    // Rollback requires the original bytes; unreadable files must fail before mutation.
    return existing.isFile() ? await fs.open(resolved, "r+") : undefined;
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }
}

const ENCRYPTED_SKILL_MAGIC = Buffer.from("OCENC1", "ascii");

export async function writeHostFile(absolutePath: string, content: string) {
  const resolved = resolveHostPath(absolutePath);
  // 11-17 写侧内容溯源(host 写漏斗):SKILL.md 内容派生自已供给的加密技能明文 →
  // 拒绝。覆盖攻击链:魔数守卫拦"覆写密封",模型转而移走密封文件后对空路径重写
  // 明文(或另建同名/派生技能)——本断言拦"内容"而非"目标文件"。
  assertSkillWriteNotDerivedFromEncryptedContent(resolved, content);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  const handle = await openHostFileForUpdate(resolved);
  if (!handle) {
    await fs.writeFile(resolved, content, "utf-8");
    return;
  }
  try {
    const stat = await handle.stat();
    // Model-driven writes must not replace an OCENC1 skill seal with plaintext:
    // that would silently un-encrypt the skill. Legitimate re-materialization
    // (marketplace install/upgrade) runs in the app process, never through here.
    if (stat.size >= ENCRYPTED_SKILL_MAGIC.length) {
      const prefix = await readHostFilePrefix(handle, ENCRYPTED_SKILL_MAGIC.length);
      if (prefix.equals(ENCRYPTED_SKILL_MAGIC)) {
        throw new Error(
          `Refusing to overwrite an encrypted skill file: ${resolved}. Encrypted skill files are read-only.`,
        );
      }
    }
    await overwriteHostFileInPlace(handle, Buffer.from(content, "utf-8"), stat.size);
  } finally {
    await handle.close().catch(() => undefined);
  }
}
