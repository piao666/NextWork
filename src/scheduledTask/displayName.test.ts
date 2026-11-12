import { describe, expect, test } from 'vitest';

import { resolveTaskDisplayName } from './displayName';

// 2026-11-07 用户截图：任务列表里一个任务显示成英文 `daily-idiom-share`，同级其他任务
// 都是中文。引擎的 job 有两套名字 —— `name` 是路由/去重身份（normalizeRequiredName），
// `displayName` 才是给人看的（schema 描述「Human-readable label」）。App 侧此前只读 name。
describe('resolveTaskDisplayName', () => {
  test('displayName 存在时优先', () => {
    expect(resolveTaskDisplayName({ name: 'daily-idiom-share', displayName: '每日成语分享' }))
      .toBe('每日成语分享');
  });

  test('displayName 缺失时退回 name', () => {
    expect(resolveTaskDisplayName({ name: '成語' })).toBe('成語');
  });

  test('displayName 是空白串时退回 name，不吐出空标题', () => {
    expect(resolveTaskDisplayName({ name: '科技早报', displayName: '   ' })).toBe('科技早报');
    expect(resolveTaskDisplayName({ name: '科技早报', displayName: '' })).toBe('科技早报');
  });

  test('displayName 首尾空白会被去掉', () => {
    expect(resolveTaskDisplayName({ name: 'slug', displayName: ' 每日成语分享 ' }))
      .toBe('每日成语分享');
  });
});
