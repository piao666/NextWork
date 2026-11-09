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
  isLightInteractionShaped,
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
        classification: { category: 'chitchat', complexity: 'simple' },
        tierFloor: null,
        inherited: false,
        historySource: null,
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
        classification: { category: 'code:debugging', complexity: 'complex' },
        tierFloor: null,
        inherited: true,
        historySource: null,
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
      classification: null,
      tierFloor: 'strong',
      inherited: true,
      historySource: null,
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
      historySource: null,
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

  test('B1：前轮 L2 判 simple 但 tier=strong（被 L3 强升）→ 保留真实分类 + 携带 strong 下限，不改写成 complex', () => {
    expect(
      matchClassificationRules({
        prompt: '继续',
        inheritedClassification: { category: 'writing:draft', complexity: 'simple' },
        inheritedTier: 'strong',
      }),
    ).toEqual({
      ruleId: 'short-anaphora',
      classification: { category: 'writing:draft', complexity: 'simple' },
      tierFloor: 'strong',
      inherited: true,
      historySource: null,
    });
  });

  test('B5 补口：inheritedClassificationSource 透传进 historySource（latest-turn / previous-valid-classification）', () => {
    expect(
      matchClassificationRules({
        prompt: '继续',
        inheritedClassification: { category: 'writing:draft', complexity: 'medium' },
        inheritedClassificationSource: 'latest-turn',
      })?.historySource,
    ).toBe('latest-turn');
    expect(
      matchClassificationRules({
        prompt: '继续',
        inheritedClassification: { category: 'writing:draft', complexity: 'medium' },
        inheritedClassificationSource: 'previous-valid-classification',
      })?.historySource,
    ).toBe('previous-valid-classification');
    // 缺省 → null（旧调用行为不变）
    expect(
      matchClassificationRules({
        prompt: '继续',
        inheritedClassification: { category: 'writing:draft', complexity: 'medium' },
      })?.historySource,
    ).toBeNull();
  });

  test('B1：前轮 tier=default → 分类照常继承，不带下限', () => {
    expect(
      matchClassificationRules({
        prompt: '继续',
        inheritedClassification: { category: 'qa:knowledge', complexity: 'medium' },
        inheritedTier: 'default',
      })?.tierFloor,
    ).toBeNull();
  });

  test('B1：规则命中的 category 永远是合法类别，不再出现 inherited:strong', () => {
    const hits = [
      matchClassificationRules({ prompt: '继续', inheritedClassification: null, inheritedTier: 'strong' }),
      matchClassificationRules({ prompt: '你好', inheritedClassification: null, inheritedTier: 'strong' }),
    ];
    for (const hit of hits) {
      expect(hit?.classification?.category ?? null).not.toBe('inherited:strong');
    }
  });

  test('B1：问候不受前轮 strong 影响（绝不因之前 strong 升档）', () => {
    const hit = matchClassificationRules({
      prompt: '你好',
      inheritedClassification: { category: 'code:debugging', complexity: 'complex' },
      inheritedTier: 'strong',
    });
    expect(hit?.ruleId).toBe('greeting');
    expect(hit?.tierFloor).toBeNull();
  });

  describe('B1：继承 strong 下限的新鲜度两道门', () => {
    const inherited = { category: 'writing:draft', complexity: 'simple' };
    const NOW = Date.parse('2026-11-06T12:00:00+08:00');

    test('门①：间隔未超 60 分钟 → 保留 strong 下限', () => {
      const hit = matchClassificationRules({
        prompt: '继续',
        inheritedClassification: inherited,
        inheritedTier: 'strong',
        latestTs: '2026-11-06T11:30:00+08:00',
        nowMs: NOW,
      });
      expect(hit?.tierFloor).toBe('strong');
      expect(hit?.classification).toEqual(inherited);
    });

    test('门①：间隔超过 60 分钟 → 丢下限，分类照常继承', () => {
      const hit = matchClassificationRules({
        prompt: '继续',
        inheritedClassification: inherited,
        inheritedTier: 'strong',
        latestTs: '2026-11-06T10:30:00+08:00',
        nowMs: NOW,
      });
      expect(hit?.tierFloor).toBeNull();
      expect(hit?.classification).toEqual(inherited);
    });

    test('门①：过时且无可继承分类 → 整条规则不命中（落模型）', () => {
      expect(
        matchClassificationRules({
          prompt: '继续',
          inheritedClassification: null,
          inheritedTier: 'strong',
          latestTs: '2026-11-05T12:00:00+08:00',
          nowMs: NOW,
        }),
      ).toBeNull();
    });

    test('门②：前一轮提问是轻交互（今天星期几）→ 丢下限', () => {
      const hit = matchClassificationRules({
        prompt: '继续',
        inheritedClassification: inherited,
        inheritedTier: 'strong',
        latestTs: '2026-11-06T11:58:00+08:00',
        latestPrompt: '今天星期几？',
        nowMs: NOW,
      });
      expect(hit?.tierFloor).toBeNull();
    });

    test('门②：前一轮提问是真任务 → 保留下限', () => {
      const hit = matchClassificationRules({
        prompt: '继续',
        inheritedClassification: inherited,
        inheritedTier: 'strong',
        latestTs: '2026-11-06T11:58:00+08:00',
        latestPrompt: '帮我做一份季度总结报告',
        nowMs: NOW,
      });
      expect(hit?.tierFloor).toBe('strong');
    });

    test('缺时间戳 / nowMs / 前轮原文 → 两道门都不生效（旧行为）', () => {
      const hit = matchClassificationRules({
        prompt: '继续',
        inheritedClassification: inherited,
        inheritedTier: 'strong',
      });
      expect(hit?.tierFloor).toBe('strong');
    });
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
 * 轻交互形态（2026-10-03）：否决「分类器失败时继承上一轮 strong」那一臂。
 *
 * 由来：用户报障「同一会话跑完复杂任务，顺手插一句『今天礼拜几』，结果强档
 * 模型思考了半天」。那**不是**升档残留（升档每轮从基线重算），而是
 * openclawRuntimeAdapter 的 nullTierFallback 会读上一轮台账的 tier 继承。
 * 契约与 isLongTaskShaped 对称：那个管「长得像重活 → 保守升」，这个管
 * 「长得像轻问 → 保守不继承」。误判代价轻（分类器正常时照常覆盖），
 * 所以判据宁窄勿宽。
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
