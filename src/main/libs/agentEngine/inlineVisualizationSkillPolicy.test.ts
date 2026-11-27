import { describe, expect, test } from 'vitest';

import {
  InlineVisualizationCompetingSkillId,
  isInlineVisualizationCompetingSkillId,
} from './inlineVisualizationSkillPolicy';

describe('isInlineVisualizationCompetingSkillId', () => {
  test('出图片 / 文件的图表技能不参与自动路由（诊断包 04df1110）', () => {
    expect(isInlineVisualizationCompetingSkillId(InlineVisualizationCompetingSkillId.ChartVisualization)).toBe(true);
    expect(isInlineVisualizationCompetingSkillId(InlineVisualizationCompetingSkillId.DiagramMaker)).toBe(true);
    expect(isInlineVisualizationCompetingSkillId('  Chart-Visualization ')).toBe(true);
  });

  test('其他技能不受影响', () => {
    expect(isInlineVisualizationCompetingSkillId('xlsx')).toBe(false);
    expect(isInlineVisualizationCompetingSkillId('visualization-guide')).toBe(false);
    expect(isInlineVisualizationCompetingSkillId('data-analysis')).toBe(false);
  });
});
