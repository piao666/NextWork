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
  isExplicitContinuationShaped,
  isLightInteractionShaped,
  isLongTaskShaped,
  isShortAnaphoraShaped,
  matchClassificationRules,
} from './directCoworkClassifyRules';

describe('matchClassificationRules · greeting', () => {
  test.each(['你好', '您好！', 'hi', 'Hello.', '在吗', '谢谢啦', '好的，', 'ok', '嗯嗯嗯'])(
    '寒暄「%s」→ chitchat/simple（无继承、无下限）',
    (prompt) => {
      const hit = matchClassificationRules({ prompt, inheritedClassification: null });
      expect(hit).toEqual({
        ruleId: 'greeting',
        classification: { category: 'chitchat', complexity: 'simple' },
        tierFloor: null,
        inherited: false,
      });
    },
  );

  test('带尾随标点的寒暄容忍', () => {
    expect(matchClassificationRules({ prompt: '你好。', inheritedClassification: null })?.ruleId)
      .toBe('greeting');
  });

  test('greeting 绝不带下限：前轮 strong 也不升（v3 §4.2）', () => {
    expect(
      matchClassificationRules({ prompt: '好的', inheritedClassification: null, inheritedTier: 'strong' })?.tierFloor,
    ).toBeNull();
  });
});

describe('matchClassificationRules · short-anaphora 继承', () => {
  const prior = { category: 'code:debugging', complexity: 'complex' };

  test.each(['继续', '那这个呢', '那它怎么样？', '接着说', '再来一次', '改成这个吧', 'go on'])(
    '短指代「%s」→ 继承上轮判定（无下限）',
    (prompt) => {
      const hit = matchClassificationRules({ prompt, inheritedClassification: prior });
      expect(hit).toEqual({
        ruleId: 'short-anaphora',
        classification: { category: 'code:debugging', complexity: 'complex' },
        tierFloor: null,
        inherited: true,
      });
    },
  );

  test('无台账记录（无可继承）→ 落模型', () => {
    expect(matchClassificationRules({ prompt: '继续', inheritedClassification: null })).toBeNull();
  });

  test('0916 档位继承：无可继承分类但最新行 strong → tier-only 继承（分类留 null）', () => {
    // 0916 实测形态：上轮 null 超时被兜底闸升 strong，「继续」不得落回 flash。
    // B1 起不再伪造 'inherited:strong'/complex —— 档位由 tierFloor 表达。
    expect(
      matchClassificationRules({ prompt: '继续', inheritedClassification: null, inheritedTier: 'strong' }),
    ).toEqual({
      ruleId: 'short-anaphora-tier',
      classification: null,
      tierFloor: 'strong',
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
      classification: null,
      tierFloor: 'strong',
      inherited: true,
    });
  });

  test('B1 §4.1：继承到 simple 分类但最新行实际 strong → 分类照继承、tierFloor 跟上', () => {
    // 前轮被长任务硬规则升档的痕迹：台账 result=simple / tier=strong。
    // 旧实现只回 simple，「继续」掉回 flash；B1 拆分类与下限。
    const hit = matchClassificationRules({
      prompt: '继续',
      inheritedClassification: { category: 'writing:draft', complexity: 'simple' },
      inheritedTier: 'strong',
    });
    expect(hit).toEqual({
      ruleId: 'short-anaphora',
      classification: { category: 'writing:draft', complexity: 'simple' },
      tierFloor: 'strong',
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

describe('matchClassificationRules · 宽承接族（B1，2026-11-05）', () => {
  const prior = { category: 'code:generation', complexity: 'complex' };

  test.each([
    '按刚才的方式再来一张', // 0923 事故原句
    '照刚才的方法再来一份', // v3 §4.2 示例
    '接着上面的任务', // v3 §4.2 示例
    '继续完成上一份报告', // v3 §4.2 示例
    '把上一份再补齐引用', // v3 §4.2 示例
    '再来一张',
    '继续完成',
  ])('宽承接「%s」→ 命中（继承分类或 tier-only 下限）', (prompt) => {
    const hit = matchClassificationRules({ prompt, inheritedClassification: prior, inheritedTier: 'strong' });
    expect(hit?.inherited).toBe(true);
    expect(hit?.classification).toEqual(prior);
    expect(hit?.tierFloor).toBe('strong');
  });

  test('宽承接 tier-only：无可继承分类但最新行 strong → explicit-continuation-tier', () => {
    expect(
      matchClassificationRules({ prompt: '接着上面的任务', inheritedClassification: null, inheritedTier: 'strong' }),
    ).toEqual({
      ruleId: 'explicit-continuation-tier',
      classification: null,
      tierFloor: 'strong',
      inherited: true,
    });
  });

  test('带实质新要求的复句不命中（交 L2/L3 独立判断）', () => {
    expect(
      matchClassificationRules({
        prompt: '请继续按照刚才的架构推导，并给出反例',
        inheritedClassification: prior,
        inheritedTier: 'strong',
      }),
    ).toBeNull();
    expect(
      matchClassificationRules({
        prompt: '帮我继续重构这段代码',
        inheritedClassification: prior,
        inheritedTier: 'strong',
      }),
    ).toBeNull();
  });
});

describe('isExplicitContinuationShaped（宽承接白名单本体）', () => {
  test.each([
    '继续',
    '按刚才的方式再来一张',
    '照刚才的方法再来一份',
    '接着上面的任务',
    '继续完成上一份报告',
    '把上一份再补齐引用',
    '再来一份',
    'go on',
  ])('「%s」→ true', (prompt) => {
    expect(isExplicitContinuationShaped(prompt)).toBe(true);
  });

  test.each([
    '今天礼拜几', // 1003 反向锚：非承接
    '继续之前先说明你的思路', // 继续后接的不是任务动词
    '帮我继续重构这段代码', // 请求框架开头，内容自带实质
    '请继续按照刚才的架构推导，并给出反例', // 锚定+复句不闭合
    '你好，请帮我写一个 Python 脚本',
    '那这个方案还有哪些风险需要评估呢，请详细说明',
  ])('「%s」→ false', (prompt) => {
    expect(isExplicitContinuationShaped(prompt)).toBe(false);
  });

  test('空与空白不命中', () => {
    expect(isExplicitContinuationShaped('')).toBe(false);
    expect(isExplicitContinuationShaped('   ')).toBe(false);
  });

  test('长度门：超 20 字的承接长句不命中', () => {
    expect(isExplicitContinuationShaped('继续完成上一份关于季度经营分析的报告并补齐所有引用')).toBe(false);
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

/**
 * 轻交互形态（2026-10-03）：原「分类器失败时继承上一轮 strong」那一臂的否决位。
 *
 * 由来：用户报障「同一会话跑完复杂任务，顺手插一句『今天礼拜几』，结果强档
 * 模型思考了半天」。那**不是**升档残留（升档每轮从基线重算），而是继承臂
 * 把 strong 带给了一句寒暄。
 *
 * **2026-11-05 B1 起该臂已整体拆除**（分类器失败 × 非明确承接 → 不继承，
 * decideTurnTier 落 undecided），isLightInteractionShaped 在 Engine/Direct
 * 的调用点随之消失。函数与这些测试**刻意保留**：v3 §6.4#6 明令「独立保留
 * 轻交互保护，不可误删其依赖」，B3 裁决若恢复任何继承/L3 设计，它仍是
 * 交叉防护的现成判据。契约与 isLongTaskShaped 对称：那个管「长得像重活 →
 * 保守升」，这个管「长得像轻问 → 保守不继承」。
 */
describe('isLightInteractionShaped · 继承否决位（2026-10-03）', () => {
  test.each([
    '今天礼拜几', // 用户报障原句
    '今天星期几？',
    '现在几点了',
    '北京今天天气怎么样？', // 既有测试已确认 isLongTaskShaped=false，但旧口径下上一轮 strong 仍会升档
    '你好', // 寒暄（规则层已短路，这里保持一致的判定）
    '在吗？',
  ])('轻问「%s」→ true（分类器失败时不继承上一轮档位）', (prompt) => {
    expect(isLightInteractionShaped(prompt)).toBe(true);
  });

  test.each([
    '继续', // ① 短指代：引用上一轮的真实任务，判轻交互会复发 0916 事故
    '那这个呢', // ① 同上
    '再来一次', // ① 同上
    '这份报告怎么样才能做好？', // ② 含交付物名词 —— 是任务不是寒暄
    '帮我生成一个ppt文件', // ② 含交付物名词
    '翻译这句话', // ③ 无疑问形态（真任务，只是短）
    '这个ppt不错', // ② 含名词；也无疑问形态
    '这段 Python 一直报 IndentationError，帮我看看怎么回事', // ④ 超 20 字
    '那这个方案还有哪些风险需要评估呢，请详细说明', // ④ 超长
  ])('非轻问「%s」→ false（保持继承行为）', (prompt) => {
    expect(isLightInteractionShaped(prompt)).toBe(false);
  });

  test('空与空白不命中', () => {
    expect(isLightInteractionShaped('')).toBe(false);
    expect(isLightInteractionShaped('   ')).toBe(false);
  });

  test('与 isLongTaskShaped 互斥：重活形态永远不算轻交互', () => {
    // nullTierFallback 的两臂共享一个 prompt，这层互斥是「只改继承臂、
    // 不动 longTaskShapeHit」这句注释的验证条件。
    const longTasks = ['帮我写一份项目季度总结报告', '制作ppt', '输出一份报告'];
    for (const prompt of longTasks) {
      expect(isLongTaskShaped(prompt)).toBe(true);
      expect(isLightInteractionShaped(prompt)).toBe(false);
    }
  });
});
