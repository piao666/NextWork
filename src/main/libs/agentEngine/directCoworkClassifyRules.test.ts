import { describe, expect, test } from 'vitest';

/**
 * Step 4 rule layer contract (docs/复杂度路由/复杂度路由接入执行计划.md
 * Step 4, 0913 决策⑤ 规则先行版):
 * - greeting → chitchat/simple, no inheritance needed;
 * - short-anaphora → inherits the session's latest ledger classification
 *   (restart pin-loss case); without a ledger record it falls to the model;
 * - precision over recall: anchored full-matches with length gates — a rule
 *   hit has no timeout/null safety net, so anything substantive must miss
 *   (fall through to the model).
 */
import {
  isLongTaskShaped,
  isShortAnaphoraShaped,
  matchClassificationRules,
} from './directCoworkClassifyRules';

describe('matchClassificationRules · greeting', () => {
  test.each(['你好', '您好！', 'hi', 'Hello.', '在吗', '谢谢啦', '好的，', 'ok', '嗯嗯嗯'])(
    '寒暄「%s」→ chitchat/simple（无继承）',
    (prompt) => {
      const hit = matchClassificationRules({ prompt, inheritedClassification: null });
      expect(hit).toEqual({
        ruleId: 'greeting',
        category: 'chitchat',
        complexity: 'simple',
        inherited: false,
      });
    },
  );

  test('带尾随标点的寒暄容忍', () => {
    expect(matchClassificationRules({ prompt: '你好。', inheritedClassification: null })?.ruleId)
      .toBe('greeting');
  });
});

describe('matchClassificationRules · short-anaphora 继承', () => {
  const prior = { category: 'code:debugging', complexity: 'complex' };

  test.each(['继续', '那这个呢', '那它怎么样？', '接着说', '再来一次', '改成这个吧', 'go on'])(
    '短指代「%s」→ 继承上轮判定',
    (prompt) => {
      const hit = matchClassificationRules({ prompt, inheritedClassification: prior });
      expect(hit).toEqual({
        ruleId: 'short-anaphora',
        category: 'code:debugging',
        complexity: 'complex',
        inherited: true,
      });
    },
  );

  test('无台账记录（无可继承）→ 落模型', () => {
    expect(matchClassificationRules({ prompt: '继续', inheritedClassification: null })).toBeNull();
  });

  test('0916 档位继承：无可继承分类但最新行 strong → 继承强档', () => {
    // 0916 实测形态：上轮 null 超时被兜底闸升 strong，「继续」不得落回 flash
    expect(
      matchClassificationRules({ prompt: '继续', inheritedClassification: null, inheritedTier: 'strong' }),
    ).toEqual({
      ruleId: 'short-anaphora-tier',
      category: 'inherited:strong',
      complexity: 'complex',
      inherited: true,
    });
  });

  test('档位继承：分类值非法（脏台账）但 tier=strong → 仍继承强档', () => {
    expect(
      matchClassificationRules({
        prompt: '那这个呢',
        inheritedClassification: { category: 'chitchat', complexity: 'ultra' },
        inheritedTier: 'strong',
      }),
    ).toEqual({
      ruleId: 'short-anaphora-tier',
      category: 'inherited:strong',
      complexity: 'complex',
      inherited: true,
    });
  });

  test('档位继承：tier=default / null 不触发（保持落模型）', () => {
    expect(matchClassificationRules({ prompt: '继续', inheritedClassification: null, inheritedTier: 'default' })).toBeNull();
    expect(matchClassificationRules({ prompt: '继续', inheritedClassification: null, inheritedTier: null })).toBeNull();
  });

  test('档位继承：非指代形态不触发', () => {
    expect(
      matchClassificationRules({ prompt: '你好，请帮我写一个 Python 脚本', inheritedClassification: null, inheritedTier: 'strong' }),
    ).toBeNull();
  });

  test('继承值 complexity 非法 → 拒绝继承（防脏台账）', () => {
    expect(
      matchClassificationRules({
        prompt: '那这个呢',
        inheritedClassification: { category: 'chitchat', complexity: 'ultra' },
      }),
    ).toBeNull();
  });

  test('继承值 category 为空串 → 拒绝继承', () => {
    expect(
      matchClassificationRules({
        prompt: '继续',
        inheritedClassification: { category: '', complexity: 'simple' },
      }),
    ).toBeNull();
  });
});

describe('matchClassificationRules · 精度护栏（必须落模型）', () => {
  const prior = { category: 'code:debugging', complexity: 'complex' };

  test.each([
    '好的，那我们开始分析这个并发 bug 吧',
    '继续之前先说明你的思路',
    '那这个方案的权衡点在哪里，请展开论证',
    '帮我继续重构这段代码',
    '你好，请帮我写一个 Python 脚本',
    '请继续按照刚才的架构推导，并给出反例',
  ])('实质内容「%s」不命中规则', (prompt) => {
    expect(matchClassificationRules({ prompt, inheritedClassification: prior })).toBeNull();
  });

  test('长指代（超 16 字）不命中', () => {
    expect(
      matchClassificationRules({
        prompt: '那这个我们之前讨论过的方案你觉得现在实施起来还有什么风险吗',
        inheritedClassification: prior,
      }),
    ).toBeNull();
  });

  test('空 prompt 不命中', () => {
    expect(matchClassificationRules({ prompt: '   ', inheritedClassification: prior })).toBeNull();
  });
});

describe('isLongTaskShaped · null 兜底门闸（0913 §九）', () => {
  // 精度优先契约同规则层：false upgrade 代价=延迟/成本，
  // miss 代价=null+flash 跑长任务的失败模式（§八第四场 58 步阵亡）。
  // 门 = （长度≥12 且 动词|名词）或（动词+名词同现）。
  test.each([
    '给我生成下周北京天气的，ppt文件要七天的', // §八第四场原消息：null→flash 的真实受害形态
    '帮我写一份项目季度总结报告',
    '把这个数据整理成excel表格发我',
    'Create a presentation about the quarterly results',
    '下周北京天气的ppt文件要七天的，要有图表',
    '请分析这份用户增长数据并给出结论',
    '帮我生成一个ppt文件', // 0916 实测：11 字符，null 后曾卡在 12 字长度门外跑 flash
    '制作ppt', // 短显式命令：动词+名词同现
    '给我产出一个pdf文件', // 0921 实测漏词：'产出' 不在词表 → 同一会话 ppt 那轮升档、pdf 这轮掉 flash
    '输出一份报告', // 同族补词
    '做个表格', // 同族补词
  ])('长任务形态「%s」→ true（null 时保守升 strong）', (prompt) => {
    expect(isLongTaskShaped(prompt)).toBe(true);
  });

  test.each([
    '你好', // 长度门
    '翻译这句话', // 短消息只有动词无交付物名词
    '这个ppt不错', // 短消息只有名词无任务动词（裸提及不升档）
    '北京今天天气怎么样？', // 纯主题提问：天气不在词表且长度不足
    '这部电影演得真不错，你觉得主演的表现如何呢', // 长度够但无任务动词/交付物名词
    '产出的数据不错', // 补词后仍受名词臂约束：有动词无交付物名词
    '这个pdf文件做得挺好', // 有名词+"做"，但"做得"不是补词里的命令形态
  ])('非任务形态「%s」→ false（null 时保持 default）', (prompt) => {
    expect(isLongTaskShaped(prompt)).toBe(false);
  });

  test('空与空白的输入不命中', () => {
    expect(isLongTaskShaped('')).toBe(false);
    expect(isLongTaskShaped('   ')).toBe(false);
  });
});

describe('isShortAnaphoraShaped（ledger 读取的廉价门闸）', () => {
  test.each(['继续', '那这个呢', '再来一次', 'go on'])('「%s」为 true', (prompt) => {
    expect(isShortAnaphoraShaped(prompt)).toBe(true);
  });

  test.each(['你好', '帮我写个脚本', '那这个方案还有哪些风险需要评估呢，请详细说明'])(
    '「%s」为 false（不触发台账读取）',
    (prompt) => {
      expect(isShortAnaphoraShaped(prompt)).toBe(false);
    },
  );
});
