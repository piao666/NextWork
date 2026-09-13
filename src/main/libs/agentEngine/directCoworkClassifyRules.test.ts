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
import { isShortAnaphoraShaped, matchClassificationRules } from './directCoworkClassifyRules';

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
