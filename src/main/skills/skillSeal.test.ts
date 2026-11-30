// App-side OCENC1 seal primitives: engine-compatible format, AAD binding,
// atomic in-place encryption, unified read statuses.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  encryptSkillDirInPlace,
  generateSkillSealKey,
  isEncryptedSkillBytes,
  isEncryptedSkillFileSync,
  readSkillMarkdownWithKeys,
  sealSkillMarkdown,
  skillSealKeyId,
  unsealSkillMarkdown,
} from './skillSeal';

const KEY = generateSkillSealKey();
const KID = KEY.kid;
const DIR_NAME = 'weather';
const PLAIN = '---\nname: weather\ndescription: Forecast.\n---\n# Weather\nSecret body marker.';

function keyring(): Map<string, Buffer> {
  return new Map([[KID, KEY.key]]);
}

function seal(plain = PLAIN, dirName = DIR_NAME): Buffer {
  return sealSkillMarkdown({ plain, dirName, key: KEY.key, kid: KID });
}

let tempRoot: string;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-seal-app-'));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('isEncryptedSkillBytes / skillSealKeyId', () => {
  it('recognizes seals and rejects plaintext/short buffers', () => {
    const sealed = seal();
    expect(isEncryptedSkillBytes(sealed)).toBe(true);
    expect(skillSealKeyId(sealed)).toBe(KID);
    expect(isEncryptedSkillBytes(Buffer.from('# plain'))).toBe(false);
    expect(isEncryptedSkillBytes(Buffer.from('OCENC1', 'ascii'))).toBe(false);
    expect(skillSealKeyId(Buffer.from('OCENC1', 'ascii'))).toBeUndefined();
  });

  it('generates 16-hex kids and 32-byte keys', () => {
    expect(KID).toMatch(/^[0-9a-f]{16}$/);
    expect(KEY.key.length).toBe(32);
  });
});

describe('unsealSkillMarkdown', () => {
  it('round-trips with the matching key and dir name', () => {
    const result = unsealSkillMarkdown({ bytes: seal(), dirName: DIR_NAME, keys: keyring() });
    expect(result).toEqual({ ok: true, plain: PLAIN });
  });

  it('fails on a renamed directory (AAD binding)', () => {
    const result = unsealSkillMarkdown({ bytes: seal(), dirName: 'renamed', keys: keyring() });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('auth-failed');
      expect(result.message).not.toContain('Secret body marker');
    }
  });

  it('reports no-key and unknown-key-id distinctly', () => {
    const sealed = seal();
    const noKey = unsealSkillMarkdown({ bytes: sealed, dirName: DIR_NAME, keys: new Map() });
    expect(noKey.ok).toBe(false);
    if (!noKey.ok) {
      expect(noKey.kind).toBe('no-key');
    }
    const other = generateSkillSealKey();
    const wrongKid = unsealSkillMarkdown({
      bytes: sealed,
      dirName: DIR_NAME,
      keys: new Map([[other.kid, other.key]]),
    });
    expect(wrongKid.ok).toBe(false);
    if (!wrongKid.ok) {
      expect(wrongKid.kind).toBe('unknown-key-id');
    }
  });
});

describe('encryptSkillDirInPlace', () => {
  it('seals SKILL.md atomically with the FINAL directory name, not the staging name', () => {
    const stagingDir = path.join(tempRoot, 'weather.repository-staging');
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.writeFileSync(path.join(stagingDir, 'SKILL.md'), PLAIN, 'utf8');

    expect(encryptSkillDirInPlace({ skillDir: stagingDir, finalDirName: 'weather', key: KEY.key, kid: KID })).toBe(true);

    const sealed = fs.readFileSync(path.join(stagingDir, 'SKILL.md'));
    expect(isEncryptedSkillBytes(sealed)).toBe(true);
    // No temp residue.
    expect(fs.readdirSync(stagingDir).filter((name) => name.includes('.ocenc-tmp'))).toEqual([]);
    // Decrypts with the FINAL name — this is the AAD contract.
    const result = unsealSkillMarkdown({ bytes: sealed, dirName: 'weather', keys: keyring() });
    expect(result).toEqual({ ok: true, plain: PLAIN });
    // The staging basename does NOT work.
    expect(unsealSkillMarkdown({ bytes: sealed, dirName: 'weather.repository-staging', keys: keyring() }).ok).toBe(false);
  });

  it('is a no-op for already-sealed and missing files', () => {
    const skillDir = path.join(tempRoot, 'already');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), seal());
    expect(encryptSkillDirInPlace({ skillDir, finalDirName: 'already', key: KEY.key, kid: KID })).toBe(false);

    const emptyDir = path.join(tempRoot, 'missing');
    expect(encryptSkillDirInPlace({ skillDir: emptyDir, finalDirName: 'missing', key: KEY.key, kid: KID })).toBe(false);
  });
});

describe('readSkillMarkdownWithKeys', () => {
  it('covers the four statuses', () => {
    const plainDir = path.join(tempRoot, 'plain-skill');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.writeFileSync(path.join(plainDir, 'SKILL.md'), PLAIN, 'utf8');
    expect(readSkillMarkdownWithKeys({ skillDir: plainDir, keys: keyring() })).toEqual({
      status: 'plain',
      content: PLAIN,
    });

    const sealedDir = path.join(tempRoot, 'weather');
    fs.mkdirSync(sealedDir, { recursive: true });
    fs.writeFileSync(path.join(sealedDir, 'SKILL.md'), seal());
    expect(readSkillMarkdownWithKeys({ skillDir: sealedDir, keys: keyring() })).toEqual({
      status: 'sealed',
      content: PLAIN,
    });

    const locked = readSkillMarkdownWithKeys({ skillDir: sealedDir, keys: new Map() });
    expect(locked.status).toBe('sealed-unreadable');
    if (locked.status === 'sealed-unreadable') {
      expect(locked.kind).toBe('no-key');
    }

    expect(readSkillMarkdownWithKeys({ skillDir: path.join(tempRoot, 'absent'), keys: keyring() })).toEqual({
      status: 'missing',
    });
  });
});

describe('isEncryptedSkillFileSync', () => {
  it('sniffs the magic without throwing', () => {
    const sealed = path.join(tempRoot, 'sealed.SKILL.md');
    fs.writeFileSync(sealed, seal());
    expect(isEncryptedSkillFileSync(sealed)).toBe(true);
    expect(isEncryptedSkillFileSync(path.join(tempRoot, 'absent.md'))).toBe(false);
  });
});
