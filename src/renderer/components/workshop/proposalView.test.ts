import { describe, expect, test } from 'vitest';

import type { SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import { dedupeProposals } from './proposalView';

const entry = (overrides: Partial<SkillProposalManifestEntry>): SkillProposalManifestEntry => ({
  id: 'p1',
  kind: 'update',
  status: 'pending',
  title: 'PPT演示',
  description: 'PowerPoint presentations.',
  skillName: 'pptx',
  skillKey: 'pptx',
  createdAt: '2026-09-26T05:56:36.862Z',
  updatedAt: '2026-09-26T05:56:36.862Z',
  scanState: 'clean',
  ...overrides,
});

describe('dedupeProposals', () => {
  test('同技能同状态只留 updatedAt 最新一条', () => {
    const list = [
      entry({ id: 'old', updatedAt: '2026-09-26T05:56:36.862Z' }),
      entry({ id: 'new', updatedAt: '2026-10-02T05:33:19.341Z' }),
      entry({ id: 'mid', updatedAt: '2026-09-28T12:15:28.828Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['new']);
  });

  test('不同技能不去重', () => {
    const list = [
      entry({ id: 'pptx', skillKey: 'pptx', updatedAt: '2026-10-02T00:00:00.000Z' }),
      entry({ id: 'docx', skillKey: 'docx', updatedAt: '2026-09-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list)).toHaveLength(2);
  });

  test('保持输入的相对顺序（隐藏旧条目不重排剩余项）', () => {
    const list = [
      entry({ id: 'b', skillKey: 'docx', updatedAt: '2026-10-02T00:00:00.000Z' }),
      entry({ id: 'a-old', skillKey: 'pptx', updatedAt: '2026-09-26T00:00:00.000Z' }),
      entry({ id: 'a-new', skillKey: 'pptx', updatedAt: '2026-10-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['b', 'a-new']);
  });

  test('技能有已决终态（applied/rejected）时，旧 pending 全部隐藏', () => {
    // 真机场景：拒掉 dingtalk v2（10-25）后 9 月的 v1 旧 pending 又顶回待处理。
    const list = [
      entry({ id: 'pending-new', skillKey: 'dingtalk', updatedAt: '2026-09-27T00:44:00.000Z' }),
      entry({ id: 'pending-old', skillKey: 'dingtalk', updatedAt: '2026-09-26T14:55:00.000Z' }),
      entry({ id: 'rejected-latest', status: 'rejected', skillKey: 'dingtalk', updatedAt: '2026-10-25T06:42:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['rejected-latest']);
  });

  test('同技能多条终态只留最新终态', () => {
    const list = [
      entry({ id: 'applied-old', status: 'applied', updatedAt: '2026-09-20T00:00:00.000Z' }),
      entry({ id: 'applied-new', status: 'applied', updatedAt: '2026-10-12T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['applied-new']);
  });

  test('stale/quarantined 不参与终态压制——不遮住更新的 pending', () => {
    // 一次 stale 作废不该永久堵死该技能的待处理。
    const list = [
      entry({ id: 'stale-old', status: 'stale', skillKey: 'pdf', updatedAt: '2026-08-01T00:00:00.000Z' }),
      entry({ id: 'pending-new', status: 'pending', skillKey: 'pdf', updatedAt: '2026-10-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id).sort()).toEqual(['pending-new', 'stale-old']);
  });

  test('stale 与 pending 同技能共存时各留各的最新一条', () => {
    const list = [
      entry({ id: 'stale-a', status: 'stale', updatedAt: '2026-09-01T00:00:00.000Z' }),
      entry({ id: 'stale-b', status: 'stale', updatedAt: '2026-09-05T00:00:00.000Z' }),
      entry({ id: 'pending-a', updatedAt: '2026-10-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id).sort()).toEqual(['pending-a', 'stale-b']);
  });

  test('skillKey 缺失时按 skillName 兜底分组', () => {
    const list = [
      entry({ id: 'k1', skillKey: '', updatedAt: '2026-10-01T00:00:00.000Z' }),
      entry({ id: 'k2', skillKey: '', updatedAt: '2026-10-02T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['k2']);
  });

  test('坏时间戳按很旧处理，输给有时间的条目', () => {
    const list = [
      entry({ id: 'bad-time', updatedAt: 'not-a-date' }),
      entry({ id: 'good-time', updatedAt: '2026-09-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['good-time']);
  });

  test('空列表与唯一条目原样返回', () => {
    expect(dedupeProposals([])).toEqual([]);
    const solo = [entry({})];
    expect(dedupeProposals(solo)).toEqual(solo);
  });
});
