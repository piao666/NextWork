// 11-17 附属文件密封(全文件加密契约)单测。
// 夹具由真实 CLI(scripts/skill-encrypt/encrypt-skill.mjs encrypt)产出——
// 证明 app 侧 unsealSupplementaryFile 与发布工具逐字节兼容(AAD 常量/格式/算法)。
import { describe, expect, it } from 'vitest';

import {
  SUPPLEMENTARY_AAD_NAME,
  isEncryptedSkillBytes,
  sealSkillMarkdown,
  sealSupplementaryFile,
  unsealSkillMarkdown,
  unsealSupplementaryFile,
} from './skillSeal';

const KEY = Buffer.from('WmWwpB0Ti83t28OQmTA2OS86aO4nghAjdC2TKbYtZ+o=', 'base64');
const KID = '2611482eac9da4ae';
// 真实 CLI 产出(kid 2611482eac9da4ae):
const CLI_FIXTURES = [
  {
    name: 'run.js',
    plain: Buffer.from('Y29uc29sZS5sb2coImNyb3NzLWltcGwgZml4dHVyZSIp', 'base64'),
    sealed: Buffer.from(
      'T0NFTkMxAQgmEUgurJ2krvokpJQpYxk2iugcuAIO/fl6uR77niD8kesEsioc+/zrUmFQGSmxs8utqAGqqJnAqth4TjDWk5GEfejErNE=',
      'base64',
    ),
  },
  {
    name: 'logo.png',
    plain: Buffer.from('iVBORw0KGgpiaW5hcnk=', 'base64'),
    sealed: Buffer.from(
      'T0NFTkMxAQgmEUgurJ2krrv+BQqN4HJIVLIBWi2lVynUoZYX3owlTXiJKr/DucH94gMjcRWp4QLzSA==',
      'base64',
    ),
  },
];

describe('supplementary file seal (four-way contract)', () => {
  it('SUPPLEMENTARY_AAD_NAME matches the publisher contract string', () => {
    expect(SUPPLEMENTARY_AAD_NAME).toBe('supplementary');
  });

  it('round-trips binary content (PNG header bytes)', () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const sealed = sealSupplementaryFile({ bytes, key: KEY, kid: KID });
    expect(isEncryptedSkillBytes(sealed)).toBe(true);
    const unsealed = unsealSupplementaryFile({ bytes: sealed, keys: new Map([[KID, KEY]]) });
    expect(unsealed.ok).toBe(true);
    if (unsealed.ok) {
      expect(unsealed.content.equals(bytes)).toBe(true);
    }
  });

  it('unseals CLI-produced seals byte-for-byte (cross-implementation compat)', () => {
    const keys = new Map([[KID, KEY]]);
    for (const fixture of CLI_FIXTURES) {
      const result = unsealSupplementaryFile({ bytes: fixture.sealed, keys });
      expect(result.ok, `fixture ${fixture.name}`).toBe(true);
      if (result.ok) {
        expect(result.content.equals(fixture.plain), `fixture ${fixture.name}`).toBe(true);
      }
    }
  });

  it('a supplementary seal cannot be opened with the SKILL.md dirName AAD (and vice versa)', () => {
    const bytes = Buffer.from('print(1)');
    const sealed = sealSupplementaryFile({ bytes, key: KEY, kid: KID });
    const asMarkdown = unsealSkillMarkdown({ bytes: sealed, dirName: 'demo', keys: new Map([[KID, KEY]]) });
    expect(asMarkdown.ok).toBe(false);
    if (!asMarkdown.ok) {
      expect(asMarkdown.kind).toBe('auth-failed');
    }
    // 反向:SKILL.md 密封用固定 AAD 解不开。
    const mdSealed = sealSkillMarkdown({ plain: '# x', dirName: 'demo', key: KEY, kid: KID });
    const asSupp = unsealSupplementaryFile({ bytes: mdSealed, keys: new Map([[KID, KEY]]) });
    expect(asSupp.ok).toBe(false);
  });

  it('unknown kid → unknown-key-id; non-seal input → malformed', () => {
    const sealed = sealSupplementaryFile({ bytes: Buffer.from('x'), key: KEY, kid: KID });
    const missing = unsealSupplementaryFile({ bytes: sealed, keys: new Map() });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.kind).toBe('no-key');
    }
    const wrongKid = unsealSupplementaryFile({ bytes: sealed, keys: new Map([(['0000000000000000', KEY] as const)]) });
    expect(wrongKid.ok).toBe(false);
    const notSealed = unsealSupplementaryFile({ bytes: Buffer.from('plain text'), keys: new Map([[KID, KEY]]) });
    expect(notSealed.ok).toBe(false);
    if (!notSealed.ok) {
      expect(notSealed.kind).toBe('malformed');
    }
  });
});
