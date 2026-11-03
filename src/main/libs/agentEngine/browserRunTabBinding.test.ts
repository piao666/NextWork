import { describe, expect, test } from 'vitest';

import {
  buildBrowserTabBinding,
  extractBrowserTabTargetId,
  isBrowserRunTabBindingEnabled,
} from './browserRunTabBinding';

describe('isBrowserRunTabBindingEnabled', () => {
  test('is explicit opt-in only (default off, keeps the shared tab)', () => {
    expect(isBrowserRunTabBindingEnabled({})).toBe(false);
    expect(isBrowserRunTabBindingEnabled({ NEXTWORK_APP_PROFILE: 'test' })).toBe(false);
    expect(isBrowserRunTabBindingEnabled({ NEXTWORK_APP_PROFILE: 'dev' })).toBe(false);
    expect(isBrowserRunTabBindingEnabled({ NEXTWORK_BROWSER_TAB_BINDING: '0' })).toBe(false);
    expect(isBrowserRunTabBindingEnabled({ NEXTWORK_BROWSER_TAB_BINDING: 'true' })).toBe(false);
  });

  test('enables only with NEXTWORK_BROWSER_TAB_BINDING=1', () => {
    expect(isBrowserRunTabBindingEnabled({ NEXTWORK_BROWSER_TAB_BINDING: '1' })).toBe(true);
    expect(isBrowserRunTabBindingEnabled({ NEXTWORK_BROWSER_TAB_BINDING: ' 1 ' })).toBe(true);
    expect(isBrowserRunTabBindingEnabled({ NEXTWORK_BROWSER_TAB_BINDING: '1', NEXTWORK_APP_PROFILE: 'prod' })).toBe(true);
  });
});

describe('buildBrowserTabBinding', () => {
  test('matches the runtime parseBrowserTabToolBinding shape', () => {
    expect(buildBrowserTabBinding('ABC123')).toEqual({
      kind: 'tab',
      tabId: 0,
      target: 'host',
      profile: 'openclaw',
      targetId: 'ABC123',
    });
  });

  test('accepts a custom profile', () => {
    expect(buildBrowserTabBinding('T1', 'in-app').profile).toBe('in-app');
  });
});

describe('extractBrowserTabTargetId', () => {
  test('reads the direct targetId', () => {
    expect(extractBrowserTabTargetId({ ok: true, targetId: 'ABC' })).toBe('ABC');
  });

  test('reads nested shapes', () => {
    expect(extractBrowserTabTargetId({ result: { targetId: 'R1' } })).toBe('R1');
    expect(extractBrowserTabTargetId({ tab: { targetId: 'T1' } })).toBe('T1');
    expect(extractBrowserTabTargetId({ data: { opened: { targetId: 'N1' } } })).toBe('N1');
  });

  test('returns null when there is no usable targetId', () => {
    expect(extractBrowserTabTargetId(null)).toBeNull();
    expect(extractBrowserTabTargetId(undefined)).toBeNull();
    expect(extractBrowserTabTargetId('not-an-object')).toBeNull();
    expect(extractBrowserTabTargetId({ ok: true })).toBeNull();
    expect(extractBrowserTabTargetId({ targetId: '   ' })).toBeNull();
  });
});
