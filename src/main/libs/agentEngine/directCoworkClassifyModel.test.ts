import { afterEach, describe, expect, test } from 'vitest';
import { DIRECT_CLASSIFY_MODEL, resolveClassifyModel } from './directCoworkClassify';

/**
 * Classifier model fixity (2026-09-13 drift fix): the classify model must
 * NOT follow the agent modelRef — an agent swap dragged the classifier onto
 * qwen3.6-flash (ledger line 22, guaranteed timeout). Contract: fixed
 * default deepseek-v4-flash-0731, override only via env.
 */
describe('resolveClassifyModel · 固定分类模型', () => {
  afterEach(() => {
    delete process.env.COWORK_DIRECT_CLASSIFY_MODEL;
  });

  test('默认 = 实测主选 deepseek-v4-flash-0731', () => {
    delete process.env.COWORK_DIRECT_CLASSIFY_MODEL;
    expect(resolveClassifyModel()).toBe(DIRECT_CLASSIFY_MODEL);
    expect(DIRECT_CLASSIFY_MODEL).toBe('deepseek-v4-flash-0731');
  });

  test('env 覆盖生效（实验换分类模型不改码）', () => {
    process.env.COWORK_DIRECT_CLASSIFY_MODEL = 'g-5.5';
    expect(resolveClassifyModel()).toBe('g-5.5');
  });

  test('空白 env 回落默认（空串/纯空格都算未设置）', () => {
    process.env.COWORK_DIRECT_CLASSIFY_MODEL = '   ';
    expect(resolveClassifyModel()).toBe(DIRECT_CLASSIFY_MODEL);
  });
});
