import { afterEach, describe, expect, test } from 'vitest';

import { DIRECT_CLASSIFY_MODEL, resolveClassifyModel } from './directCoworkClassify';

/**
 * Classifier model fixity (2026-09-13 drift fix): the classify model must
 * NOT follow the agent modelRef — an agent swap dragged the classifier onto
 * qwen3.6-flash (ledger line 22, guaranteed timeout). Contract: fixed
 * default, override only via env.
 *
 * 2026-11-04 算法侧决策：默认值从写死的 deepseek-v4-flash-0731 换成 NewAPI
 * 映射键 ic-model —— 分类器全线不绑具体模型，后端换映射目标零发版（写死模型
 * 下线 = two-stage 技能路由整条炸，见 directCoworkClassify 常量注释）。
 */
describe('resolveClassifyModel · 固定分类模型（2026-11-04 起绑映射键）', () => {
  afterEach(() => {
    delete process.env.COWORK_DIRECT_CLASSIFY_MODEL;
  });

  test('默认 = NewAPI 映射键 ic-model（不写死具体模型）', () => {
    delete process.env.COWORK_DIRECT_CLASSIFY_MODEL;
    expect(resolveClassifyModel()).toBe(DIRECT_CLASSIFY_MODEL);
    expect(DIRECT_CLASSIFY_MODEL).toBe('ic-model');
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
