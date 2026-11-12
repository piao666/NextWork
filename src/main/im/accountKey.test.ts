import { describe, expect, test } from 'vitest';

import { deriveInstanceAccountKey, deriveNimAccountId } from './accountKey';

describe('deriveInstanceAccountKey', () => {
  test('multi-instance platforms use the first 8 chars of instanceId', () => {
    // 与 openclawConfigSync 写侧逐字一致（accounts key = instanceId.slice(0, 8)）。
    expect(deriveInstanceAccountKey('dingtalk', { instanceId: '31ce257c-abcd-4def' })).toBe('31ce257c');
    expect(deriveInstanceAccountKey('feishu', { instanceId: 'aaaabbbb-cccc' })).toBe('aaaabbbb');
    expect(deriveInstanceAccountKey('email' as never, { instanceId: 'x' })).not.toBeNull();
  });

  test('email keeps the whole instanceId', () => {
    // email-1 / email-work / uuid 原值进 accounts key，无截断。
    expect(deriveInstanceAccountKey('email', { instanceId: 'email-work' })).toBe('email-work');
    expect(deriveInstanceAccountKey('email', { instanceId: '550e8400-e29b' })).toBe('550e8400-e29b');
  });

  test('nim prefers instanceId prefix, falls back to credential derivation', () => {
    expect(deriveInstanceAccountKey('nim', { instanceId: 'abcdef123456' })).toBe('abcdef12');
    // instanceId 缺失 → nimToken 三段取前两段
    expect(deriveInstanceAccountKey('nim', { nimToken: 'a|b|c' })).toBe('a:b');
    // nimToken 也不行 → appKey:account
    expect(deriveInstanceAccountKey('nim', { appKey: 'k', account: 'acc' })).toBe('k:acc');
    // 全缺 → null
    expect(deriveInstanceAccountKey('nim', {})).toBeNull();
  });

  test('missing instanceId yields null for id-based platforms', () => {
    expect(deriveInstanceAccountKey('dingtalk', {})).toBeNull();
    expect(deriveInstanceAccountKey('email', {})).toBeNull();
  });

  test('deriveNimAccountId handles dash and pipe delimiters', () => {
    expect(deriveNimAccountId({ nimToken: 'a-b-c' })).toBe('a:b');
    expect(deriveNimAccountId({ nimToken: ' a | b | c ' })).toBe('a:b');
    expect(deriveNimAccountId({ nimToken: 'two-parts' })).toBeNull();
  });
});
