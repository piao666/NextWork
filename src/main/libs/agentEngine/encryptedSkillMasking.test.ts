// 11-12 §13.2 遮蔽判据单测;2026-11-16 增补:exec/Shell 倾倒与内容级兜底
//(事故:模型被要求"查看 SKILL.md"时用 Get-Content 直倒密封文件,密文进界面)。
import { describe, expect, it } from 'vitest';

import {
  ENCRYPTED_SKILL_RESULT_PLACEHOLDER,
  isEncryptedSkillRead,
  looksLikeEncryptedSkillSealDump,
} from './encryptedSkillMasking';

const DIRS = new Set(['product-survey']);

describe('isEncryptedSkillRead', () => {
  it('read tool: matches the SKILLs absolute path (junction target form)', () => {
    expect(isEncryptedSkillRead('read', {
      path: 'C:/Users/jiato/AppData/Roaming/NextWorkDev/SKILLs/product-survey/SKILL.md',
    }, DIRS)).toBe(true);
  });

  it('exec tool: matches when the command dumps an encrypted skill file', () => {
    expect(isEncryptedSkillRead('exec', {
      command: 'Get-Content "C:/Users/jiato/AppData/Roaming/NextWorkDev/SKILLs/product-survey/SKILL.md" -Encoding utf8',
    }, DIRS)).toBe(true);
    expect(isEncryptedSkillRead('exec', {
      command: 'cat ~/AppData/Roaming/NextWorkDev/openclaw-8.1/state/workspace-main/skills/product-survey/SKILL.md',
    }, DIRS)).toBe(true);
  });

  it('exec tool: unrelated commands stay untouched', () => {
    expect(isEncryptedSkillRead('exec', { command: 'Get-Content README.md' }, DIRS)).toBe(false);
    expect(isEncryptedSkillRead('exec', {
      command: 'Get-Content "SKILLs/web-search/SKILL.md"',
    }, DIRS)).toBe(false);
  });

  it('read of a plaintext skill is untouched', () => {
    expect(isEncryptedSkillRead('read', { path: 'C:/x/SKILLs/web-search/SKILL.md' }, DIRS)).toBe(false);
  });
});

describe('looksLikeEncryptedSkillSealDump (content-level backstop)', () => {
  it('detects a raw seal dump exactly like the incident output', () => {
    const dump = 'OCENC1\x01\x08y\xd7\xe9\x18I|\xa8:...';
    expect(looksLikeEncryptedSkillSealDump(dump)).toBe(true);
  });

  it('tolerates leading whitespace/BOM but not ordinary text mentioning OCENC1', () => {
    expect(looksLikeEncryptedSkillSealDump('  \r\nOCENC1\x01\x08y')).toBe(true);
    expect(looksLikeEncryptedSkillSealDump('The file starts with OCENC1 magic bytes.')).toBe(false);
    expect(looksLikeEncryptedSkillSealDump('---\nname: demo\n---\nbody')).toBe(false);
    expect(looksLikeEncryptedSkillSealDump('')).toBe(false);
  });

  it('placeholder text itself is not a seal dump (idempotent masking)', () => {
    expect(looksLikeEncryptedSkillSealDump(ENCRYPTED_SKILL_RESULT_PLACEHOLDER)).toBe(false);
  });
});
