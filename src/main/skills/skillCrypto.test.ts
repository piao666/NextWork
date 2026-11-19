// Master key store: load-or-create via safeStorage with a plaintext fallback,
// keyfile payload shape, and master-key decryption semantics.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sealSkillMarkdown, generateSkillSealKey } from './skillSeal';

const safeStorageMock = vi.hoisted(() => ({
  available: true,
  encryptString: vi.fn((plain: string) => Buffer.from(`enc:${plain}`, 'utf8')),
  decryptString: vi.fn((sealed: Buffer) => {
    const text = sealed.toString('utf8');
    if (!text.startsWith('enc:')) {
      throw new Error('cannot decrypt');
    }
    return text.slice(4);
  }),
  isEncryptionAvailable: vi.fn(() => safeStorageMock.available),
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => userDataPathMock.value) },
  safeStorage: safeStorageMock,
}));

const userDataPathMock = vi.hoisted(() => ({ value: '' }));

import {
  buildSkillDecryptKeyfilePayload,
  decryptSkillMarkdownWithMasterKey,
  ensureSkillMasterKey,
  loadSkillMasterKey,
  masterKeyAsKeyring,
  resetSkillMasterKeyCacheForTests,
} from './skillCrypto';

const PLAIN = '---\nname: weather\ndescription: Forecast.\n---\n# Weather';

let originalWarn: typeof console.warn;

beforeEach(() => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-master-key-'));
  userDataPathMock.value = temp;
  resetSkillMasterKeyCacheForTests();
  safeStorageMock.available = true;
  safeStorageMock.encryptString.mockClear();
  safeStorageMock.decryptString.mockClear();
  safeStorageMock.isEncryptionAvailable.mockClear();
  originalWarn = console.warn;
  console.warn = vi.fn();
});

afterEach(() => {
  console.warn = originalWarn;
  if (userDataPathMock.value) {
    fs.rmSync(userDataPathMock.value, { recursive: true, force: true });
  }
});

describe('ensureSkillMasterKey', () => {
  it('creates once, persists via safeStorage, and reloads the same key', () => {
    const first = ensureSkillMasterKey();
    expect(first).not.toBeNull();
    expect(safeStorageMock.encryptString).toHaveBeenCalledTimes(1);
    const sealedFile = path.join(userDataPathMock.value, 'skill-decrypt-key.enc');
    expect(fs.existsSync(sealedFile)).toBe(true);

    resetSkillMasterKeyCacheForTests();
    const second = ensureSkillMasterKey();
    expect(second?.kid).toBe(first?.kid);
    expect(second?.key.equals(first!.key)).toBe(true);
    expect(safeStorageMock.encryptString).toHaveBeenCalledTimes(1); // no re-create
  });

  it('degrades to a 0600 plaintext file with a loud warning when safeStorage is off', () => {
    safeStorageMock.available = false;
    const masterKey = ensureSkillMasterKey();
    expect(masterKey).not.toBeNull();
    const plainFile = path.join(userDataPathMock.value, 'skill-decrypt-key');
    expect(fs.existsSync(plainFile)).toBe(true);
    // 0600 is a POSIX permission; Windows maps write modes differently (0o666),
    // so the exact bits are only asserted on POSIX platforms.
    if (process.platform !== 'win32') {
      const stat = fs.statSync(plainFile);
      expect(stat.mode & 0o777).toBe(0o600);
    }
    expect((console.warn as ReturnType<typeof vi.fn>).mock.calls.some((call: unknown[]) =>
      String(call[0]).includes('plaintext'),
    )).toBe(true);

    resetSkillMasterKeyCacheForTests();
    const reloaded = ensureSkillMasterKey();
    expect(reloaded?.kid).toBe(masterKey?.kid);
  });
});

describe('masterKeyAsKeyring / decryptSkillMarkdownWithMasterKey', () => {
  it('decrypts seals sealed with the master key', () => {
    const masterKey = ensureSkillMasterKey()!;
    const sealed = sealSkillMarkdown({ plain: PLAIN, dirName: 'weather', key: masterKey.key, kid: masterKey.kid });
    const result = decryptSkillMarkdownWithMasterKey({ bytes: sealed, dirName: 'weather' });
    expect(result).toEqual({ ok: true, plain: PLAIN });

    const wrongName = decryptSkillMarkdownWithMasterKey({ bytes: sealed, dirName: 'renamed' });
    expect(wrongName.ok).toBe(false);
  });

  it('keyring maps kid → key for the seal helpers', () => {
    const masterKey = ensureSkillMasterKey()!;
    const keyring = masterKeyAsKeyring();
    expect(keyring.get(masterKey.kid)?.equals(masterKey.key)).toBe(true);
  });
});

describe('buildSkillDecryptKeyfilePayload', () => {
  it('emits the engine keyfile shape with base64 keys', () => {
    const masterKey = ensureSkillMasterKey()!;
    const payload = buildSkillDecryptKeyfilePayload();
    expect(payload).toEqual({
      keys: [{ kid: masterKey.kid, key: masterKey.key.toString('base64') }],
    });
    expect(() => Buffer.from(payload!.keys[0]!.key, 'base64')).not.toThrow();
  });
});

describe('loadSkillMasterKey interop', () => {
  it('returns null when no key file exists', () => {
    expect(loadSkillMasterKey()).toBeNull();
  });

  it('reads a legacy plaintext key when safeStorage rejects the sealed one', () => {
    const legacy = generateSkillSealKey();
    fs.writeFileSync(
      path.join(userDataPathMock.value, 'skill-decrypt-key'),
      JSON.stringify({ kid: legacy.kid, key: legacy.key.toString('base64') }),
      'utf8',
    );
    const loaded = loadSkillMasterKey();
    expect(loaded?.kid).toBe(legacy.kid);
    expect(loaded?.key.equals(legacy.key)).toBe(true);
  });
});
