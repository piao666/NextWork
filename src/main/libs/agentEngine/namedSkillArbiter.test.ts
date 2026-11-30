import { describe, expect, test } from 'vitest';

import {
  arbitrateNamedVsRoutedSkill,
  matchNamedSkillFromPrompt,
  type NamedSkillCandidate,
} from './namedSkillArbiter';

const CANDIDATES: NamedSkillCandidate[] = [
  { skillKey: 'product-survey', name: 'product-survey', nameZh: '产品调查' },
  { skillKey: 'consulting-analysis', name: 'consulting-analysis', nameZh: '咨询分析' },
  { skillKey: 'analyze', name: 'analyze', nameZh: '分析' },
  { skillKey: 'weather', name: 'weather', nameZh: '天气' },
  { skillKey: 'seedream', name: 'seedream', nameZh: '绘画' },
];

describe('matchNamedSkillFromPrompt', () => {
  test('4 字中文别名裸包含即命中（1119 现场：调用产品调查）', () => {
    const match = matchNamedSkillFromPrompt('调用产品调查，帮我分析蓝牙耳机竞品', CANDIDATES);
    expect(match).toEqual({ skillKey: 'product-survey', displayName: '产品调查' });
  });

  test('不含点名动词的 4 字命中也算（按产品调查技能的流程走）', () => {
    const match = matchNamedSkillFromPrompt('按产品调查技能的流程处理', CANDIDATES);
    expect(match?.skillKey).toBe('product-survey');
  });

  test('2-3 字中文别名裸包含不命中（避免「分析」误伤整类请求）', () => {
    expect(matchNamedSkillFromPrompt('帮我分析一下这个数据', CANDIDATES)).toBeNull();
    expect(matchNamedSkillFromPrompt('今天天气怎么样', CANDIDATES)).toBeNull();
  });

  test('2-3 字中文别名紧跟点名动词命中', () => {
    const match = matchNamedSkillFromPrompt('请调用分析技能处理这批数据', CANDIDATES);
    expect(match?.skillKey).toBe('analyze');
  });

  test('ASCII 键名按词边界命中', () => {
    const match = matchNamedSkillFromPrompt('use product-survey to score it', CANDIDATES);
    expect(match?.skillKey).toBe('product-survey');
  });

  test('ASCII 键名不命中更长的近似键（product-surveys 不算 product-survey）', () => {
    expect(matchNamedSkillFromPrompt('查一下 product-surveys 的口碑', CANDIDATES)).toBeNull();
  });

  test('文件扩展名不算点名（诊断包 04df1110：输入文件 图标.xlsx）', () => {
    const candidates: NamedSkillCandidate[] = [{ skillKey: 'xlsx', name: 'xlsx' }];
    expect(matchNamedSkillFromPrompt(
      '帮我做个柱状图\n\n输入文件: /Users/limengke/Desktop/只为测试/图标.xlsx',
      candidates,
    )).toBeNull();
    expect(matchNamedSkillFromPrompt('用 xlsx 技能整理这张表', candidates)?.skillKey).toBe('xlsx');
  });

  test('多个别名命中取最长（产品调查压过分析）', () => {
    const match = matchNamedSkillFromPrompt('调用产品调查分析竞品', CANDIDATES);
    expect(match?.skillKey).toBe('product-survey');
  });

  test('媒体生成技能不参与点名匹配（有专门链路）', () => {
    expect(matchNamedSkillFromPrompt('用 seedream 画一张图', CANDIDATES)).toBeNull();
    expect(matchNamedSkillFromPrompt('调用绘画技能画图', CANDIDATES)).toBeNull();
  });

  test('空 prompt / 无命中返回 null', () => {
    expect(matchNamedSkillFromPrompt('', CANDIDATES)).toBeNull();
    expect(matchNamedSkillFromPrompt('随便聊聊', CANDIDATES)).toBeNull();
  });

  test('候选缺 nameZh 时回落 name / skillKey 作展示名', () => {
    const match = matchNamedSkillFromPrompt('走 consulting-analysis 流程', [
      { skillKey: 'consulting-analysis' },
    ]);
    expect(match).toEqual({ skillKey: 'consulting-analysis', displayName: 'consulting-analysis' });
  });
});

describe('arbitrateNamedVsRoutedSkill', () => {
  test('无点名：路由终选照旧（null → 空）', () => {
    expect(arbitrateNamedVsRoutedSkill({ namedMatch: null, routedSkillId: null }))
      .toEqual({ finalSkillIds: [], notice: null });
    expect(arbitrateNamedVsRoutedSkill({ namedMatch: null, routedSkillId: 'consulting-analysis' }))
      .toEqual({ finalSkillIds: ['consulting-analysis'], notice: null });
  });

  test('点名与路由不同：路由赢 + 产出说明', () => {
    const { finalSkillIds, notice } = arbitrateNamedVsRoutedSkill({
      namedMatch: { skillKey: 'product-survey', displayName: '产品调查' },
      routedSkillId: 'consulting-analysis',
      routedDisplayName: '咨询分析',
    });
    expect(finalSkillIds).toEqual(['consulting-analysis']);
    expect(notice).toEqual({
      namedSkillId: 'product-survey',
      routedSkillId: 'consulting-analysis',
      namedDisplayName: '产品调查',
      routedDisplayName: '咨询分析',
    });
  });

  test('路由展示名缺失时回落路由 id', () => {
    const { notice } = arbitrateNamedVsRoutedSkill({
      namedMatch: { skillKey: 'product-survey', displayName: '产品调查' },
      routedSkillId: 'consulting-analysis',
    });
    expect(notice?.routedDisplayName).toBe('consulting-analysis');
  });

  test('路由空：回落点名技能，无说明（拍板③）', () => {
    const { finalSkillIds, notice } = arbitrateNamedVsRoutedSkill({
      namedMatch: { skillKey: 'product-survey', displayName: '产品调查' },
      routedSkillId: null,
    });
    expect(finalSkillIds).toEqual(['product-survey']);
    expect(notice).toBeNull();
  });

  test('路由与点名一致：用点名技能，无说明', () => {
    const { finalSkillIds, notice } = arbitrateNamedVsRoutedSkill({
      namedMatch: { skillKey: 'product-survey', displayName: '产品调查' },
      routedSkillId: 'product-survey',
      routedDisplayName: '产品调查',
    });
    expect(finalSkillIds).toEqual(['product-survey']);
    expect(notice).toBeNull();
  });
});
