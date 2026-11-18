import { describe, expect, test } from 'vitest';

import { deriveNativeFilter, hashSkillIndex, NativeFilterKind,sha256Short } from './skillRouteDiagnostics';

describe('deriveNativeFilter', () => {
  test('keeps the three skillFilter states distinguishable', () => {
    expect(deriveNativeFilter(undefined)).toEqual({ kind: 'omitted', ids: [] });
    expect(deriveNativeFilter([])).toEqual({ kind: 'empty', ids: [] });
    expect(deriveNativeFilter(['docx'])).toEqual({ kind: 'ids', ids: ['docx'] });
  });

  test('copies ids instead of aliasing the caller array', () => {
    const source = ['docx'];
    const filter = deriveNativeFilter(source);
    source.push('pptx');
    expect(filter.ids).toEqual(['docx']);
  });

  test('never collapses undefined into empty (the historical [ToolSurface] bug)', () => {
    expect(deriveNativeFilter(undefined).kind).not.toBe(NativeFilterKind.Empty);
    expect(JSON.stringify(deriveNativeFilter(undefined))).not.toBe(JSON.stringify(deriveNativeFilter([])));
  });
});

describe('hashSkillIndex', () => {
  test('is stable and order sensitive', () => {
    const a = [
      { id: 'docx', name: 'docx', description: 'Word' },
      { id: 'xlsx', name: 'xlsx', description: 'Excel' },
    ];
    const b = [...a];
    expect(hashSkillIndex(a)).toBe(hashSkillIndex(b));
    expect(hashSkillIndex([a[1], a[0]])).not.toBe(hashSkillIndex(a));
  });

  test('normalizes whitespace so the hash matches what the router actually sends', () => {
    const messy = [{ id: 'docx', name: '  docx  ', description: 'Word\n\n  document' }];
    const clean = [{ id: 'docx', name: 'docx', description: 'Word document' }];
    expect(hashSkillIndex(messy)).toBe(hashSkillIndex(clean));
  });

  test('ignores description beyond the router truncation limit', () => {
    const long = [{ id: 'docx', name: 'docx', description: 'x'.repeat(400) }];
    const exact = [{ id: 'docx', name: 'docx', description: 'x'.repeat(320) }];
    expect(hashSkillIndex(long)).toBe(hashSkillIndex(exact));
  });
});

describe('sha256Short', () => {
  test('is deterministic and bounded', () => {
    expect(sha256Short('session-key')).toBe(sha256Short('session-key'));
    expect(sha256Short('session-key', 8)).toHaveLength(8);
    expect(sha256Short('session-key')).not.toContain('session-key');
  });
});
