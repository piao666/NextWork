import { describe, expect, test } from 'vitest';

import { PyError } from './core/pyCompat';
import { nearestCategory, newEventCategoryPrompt, parseCategoryChoices } from './newEventCategory';

describe('newEventCategoryPrompt', () => {
  test('lists categories with their folders and the new folders with their files, capped', () => {
    const prompt = newEventCategoryPrompt(
      [{ name: '天问版本迭代', events: ['v2.0', 'v2.1'] }, { name: '其他', events: ['其他专题'] }],
      [{ name: '模型微调', files: Array.from({ length: 10 }, (_, i) => `f${i}.ipynb`) }],
    );
    expect(prompt).toContain('[0] 天问版本迭代：v2.0、v2.1');
    expect(prompt).toContain('[1] 其他：其他专题');
    expect(prompt).toContain('[0] 模型微调：f0.ipynb、');
    expect(prompt).toContain('f7.ipynb 等 10 个');
    expect(prompt).not.toContain('f8.ipynb');
  });
});

describe('parseCategoryChoices', () => {
  test('orders choices by id and trims text', () => {
    const out = parseCategoryChoices([
      { id: 1, 类目: -1, 新类目名: ' 模型训练 ', 说明: ' 训练笔记 ' },
      { id: 0, 类目: 2, 说明: '版本' },
    ], 3, 2);
    expect(out).toEqual([
      { category: 2, newCategoryName: '', desc: '版本' },
      { category: -1, newCategoryName: '模型训练', desc: '训练笔记' },
    ]);
  });

  test.each([
    ['not an array', {}],
    ['id out of range', [{ id: 2, 类目: 0 }, { id: 0, 类目: 0 }]],
    ['duplicate id', [{ id: 0, 类目: 0 }, { id: 0, 类目: 1 }]],
    ['missing id', [{ id: 0, 类目: 0 }]],
    ['category out of range', [{ id: 0, 类目: 3 }, { id: 1, 类目: 0 }]],
    ['new category without a name', [{ id: 0, 类目: -1 }, { id: 1, 类目: 0 }]],
  ])('rejects %s with a retryable error', (_label, obj) => {
    expect(() => parseCategoryChoices(obj, 3, 2)).toThrow(PyError);
  });
});

describe('nearestCategory', () => {
  test('picks the category whose documents point the same way', () => {
    const cats = [
      { id: 'a', vectors: [[1, 0], [0.9, 0.1]] },
      { id: 'b', vectors: [[0, 1]] },
      { id: 'empty', vectors: [] },
    ];
    expect(nearestCategory([[0.1, 1]], cats)).toBe('b');
    expect(nearestCategory([[1, 0.2], [1, 0]], cats)).toBe('a');
  });

  test('returns null without vectors to compare', () => {
    expect(nearestCategory([], [{ id: 'a', vectors: [[1, 0]] }])).toBeNull();
    expect(nearestCategory([[1, 0]], [{ id: 'a', vectors: [] }])).toBeNull();
  });
});
