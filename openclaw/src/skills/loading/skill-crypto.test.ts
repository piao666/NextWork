// Round-trip and failure-mode coverage for the OCENC1 skill seal decryptor.
import { createCipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SKILL_SEAL_MAGIC,
  SkillCryptoError,
  consumeSkillDecryptKeyfile,
  decryptSkillFile,
  isEncryptedSkillBytes,
  resetSkillDecryptKeysForTests,
  skillDecryptKeyfilePath,
  skillSealKeyId,
} from "./skill-crypto.js";

const KEY = randomBytes(32);
const KID = "2611a1b2c3d4e5f6";
const DIR_NAME = "weather";

function sealForTest(params: {
  plain: string;
  dirName: string;
  key: Buffer;
  kid: string;
}): Buffer {
  const keyId = Buffer.from(params.kid, "hex");
  expect(keyId.length).toBe(8);
  const header = Buffer.concat([
    Buffer.from(SKILL_SEAL_MAGIC, "ascii"),
    Buffer.from([1, keyId.length]),
    keyId,
  ]);
  const nonce = randomBytes(12);
  const cipher = createCipherForTest(params.key, nonce, header, params.dirName);
  const ciphertext = Buffer.concat([cipher.update(params.plain, "utf8"), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

function createCipherForTest(key: Buffer, nonce: Buffer, header: Buffer, dirName: string) {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(dirName, "utf8")]));
  return cipher;
}

function writeKeyfile(dir: string, entries: Array<{ kid: string; key: Buffer }>) {
  fs.writeFileSync(
    path.join(dir, "skill-decrypt.keyfile"),
    JSON.stringify({
      keys: entries.map((entry) => ({ kid: entry.kid, key: entry.key.toString("base64") })),
    }),
    "utf8",
  );
}

let stateDir: string;
let savedEnv: string | undefined;

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-crypto-"));
  savedEnv = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = stateDir;
  resetSkillDecryptKeysForTests();
});

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env.OPENCLAW_STATE_DIR;
  } else {
    process.env.OPENCLAW_STATE_DIR = savedEnv;
  }
  fs.rmSync(stateDir, { recursive: true, force: true });
  resetSkillDecryptKeysForTests();
});

describe("isEncryptedSkillBytes", () => {
  it("recognizes a well-formed seal", () => {
    expect(isEncryptedSkillBytes(sealForTest({ plain: "# hi", dirName: DIR_NAME, key: KEY, kid: KID }))).toBe(true);
  });

  it("rejects short buffers, plaintext, and magic without overhead", () => {
    expect(isEncryptedSkillBytes(Buffer.from("# plain markdown"))).toBe(false);
    expect(isEncryptedSkillBytes(Buffer.from(SKILL_SEAL_MAGIC, "ascii"))).toBe(false);
    expect(isEncryptedSkillBytes(Buffer.alloc(0))).toBe(false);
  });
});

describe("decryptSkillFile", () => {
  it("round-trips a seal using the one-shot keyfile", () => {
    const plain = "---\nname: weather\ndescription: Forecast.\n---\n# Weather\nSecret body 12345.";
    const seal = sealForTest({ plain, dirName: DIR_NAME, key: KEY, kid: KID });
    writeKeyfile(stateDir, [{ kid: KID, key: KEY }]);
    expect(decryptSkillFile({ bytes: seal, dirName: DIR_NAME })).toBe(plain);
  });

  it("consumes the keyfile on first use and serves later decrypts from the registry", () => {
    const sealA = sealForTest({ plain: "a", dirName: "skill-a", key: KEY, kid: KID });
    const sealB = sealForTest({ plain: "b", dirName: "skill-b", key: KEY, kid: KID });
    writeKeyfile(stateDir, [{ kid: KID, key: KEY }]);
    decryptSkillFile({ bytes: sealA, dirName: "skill-a" });
    expect(fs.existsSync(path.join(stateDir, "skill-decrypt.keyfile"))).toBe(false);
    expect(decryptSkillFile({ bytes: sealB, dirName: "skill-b" })).toBe("b");
  });

  it("picks up a rewritten (rotated) keyfile with a new kid", () => {
    const oldKey = randomBytes(32);
    const newKey = randomBytes(32);
    const oldKid = "2512000000000001";
    const newKid = "2611000000000002";
    const oldSeal = sealForTest({ plain: "old", dirName: "skill-a", key: oldKey, kid: oldKid });
    const newSeal = sealForTest({ plain: "new", dirName: "skill-b", key: newKey, kid: newKid });
    writeKeyfile(stateDir, [{ kid: oldKid, key: oldKey }]);
    expect(decryptSkillFile({ bytes: oldSeal, dirName: "skill-a" })).toBe("old");
    // Rotation: app rewrites the keyfile with the union; the next decrypt attempt probes it.
    writeKeyfile(stateDir, [
      { kid: oldKid, key: oldKey },
      { kid: newKid, key: newKey },
    ]);
    expect(decryptSkillFile({ bytes: newSeal, dirName: "skill-b" })).toBe("new");
    expect(decryptSkillFile({ bytes: oldSeal, dirName: "skill-a" })).toBe("old");
  });

  it("fails with no-keyfile when no keyfile was ever consumed", () => {
    const seal = sealForTest({ plain: "x", dirName: DIR_NAME, key: KEY, kid: KID });
    expect(() => decryptSkillFile({ bytes: seal, dirName: DIR_NAME })).toThrowError(
      expect.objectContaining({ kind: "no-keyfile" }) as unknown as Error,
    );
  });

  it("fails with unknown-key-id when the registry lacks the seal's kid", () => {
    const seal = sealForTest({ plain: "x", dirName: DIR_NAME, key: KEY, kid: "1111000000000001" });
    writeKeyfile(stateDir, [{ kid: "2222000000000002", key: randomBytes(32) }]);
    consumeSkillDecryptKeyfile();
    expect(() => decryptSkillFile({ bytes: seal, dirName: DIR_NAME })).toThrowError(
      expect.objectContaining({ kind: "unknown-key-id" }) as unknown as Error,
    );
  });

  it("fails with auth-failed on a wrong directory name (AAD binding)", () => {
    const seal = sealForTest({ plain: "x", dirName: DIR_NAME, key: KEY, kid: KID });
    writeKeyfile(stateDir, [{ kid: KID, key: KEY }]);
    expect(() => decryptSkillFile({ bytes: seal, dirName: "renamed" })).toThrowError(
      expect.objectContaining({ kind: "auth-failed" }) as unknown as Error,
    );
  });

  it("fails with auth-failed on a tampered ciphertext and never echoes plaintext", () => {
    const plainMarker = "MARKER-PLAINTEXT-DO-NOT-LEAK";
    const seal = sealForTest({ plain: plainMarker, dirName: DIR_NAME, key: KEY, kid: KID });
    writeKeyfile(stateDir, [{ kid: KID, key: KEY }]);
    seal[seal.length - 20] ^= 0xff;
    let message = "";
    try {
      decryptSkillFile({ bytes: seal, dirName: DIR_NAME });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toContain(plainMarker);
    expect(message).toContain("auth");
  });

  it("rejects malformed seals (bad version, bad key id length, truncation)", () => {
    const seal = sealForTest({ plain: "x", dirName: DIR_NAME, key: KEY, kid: KID });
    const badVersion = Buffer.from(seal);
    badVersion[6] = 2;
    const badKeyIdLen = Buffer.from(seal);
    badKeyIdLen[7] = 9;
    const truncated = seal.subarray(0, seal.length - 1);
    for (const bytes of [badVersion, badKeyIdLen, truncated]) {
      expect(() => decryptSkillFile({ bytes, dirName: DIR_NAME })).toThrowError(SkillCryptoError);
    }
  });

  it("deletes a malformed keyfile instead of wedging future probes", () => {
    fs.writeFileSync(path.join(stateDir, "skill-decrypt.keyfile"), "not-json", "utf8");
    const seal = sealForTest({ plain: "x", dirName: DIR_NAME, key: KEY, kid: KID });
    expect(() => decryptSkillFile({ bytes: seal, dirName: DIR_NAME })).toThrowError(
      expect.objectContaining({ kind: "malformed" }) as unknown as Error,
    );
    expect(fs.existsSync(path.join(stateDir, "skill-decrypt.keyfile"))).toBe(false);
    // With a valid keyfile written afterwards, decryption recovers.
    writeKeyfile(stateDir, [{ kid: KID, key: KEY }]);
    expect(decryptSkillFile({ bytes: seal, dirName: DIR_NAME })).toBe("x");
  });
});

describe("skillSealKeyId / skillDecryptKeyfilePath", () => {
  it("exposes the key id as hex for diagnostics", () => {
    const seal = sealForTest({ plain: "x", dirName: DIR_NAME, key: KEY, kid: KID });
    expect(skillSealKeyId(seal)).toBe(KID);
    expect(skillSealKeyId(Buffer.from("plain"))).toBeUndefined();
  });

  it("resolves the keyfile inside the state dir", () => {
    expect(skillDecryptKeyfilePath()).toBe(path.join(stateDir, "skill-decrypt.keyfile"));
  });
});
