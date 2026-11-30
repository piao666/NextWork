import { describe, expect, test } from 'vitest';

import { isValidComplexity } from './directCoworkClassifyContract';
/**
 * Gold 对照表 fixture（B2）：总纲 §2.2 的八个判例 + 裁决④的三个 file_gen 判例，
 * 共 11 行。这是对 L2 判决质量的**静态锚**，每次改 Prompt V3 后跑真模型对照前，
 * 先用这里锁定「预期档位」本身不被顺手改掉。
 *
 * 判定的执行者仍是 LLM（Prompt V3），本地无法跑真模型；这个 fixture 锁的是：
 *  1. 判例清单与预期档位（含裁决解释）——评审基准；
 *  2. Prompt V3 必须包含与每条判例对应的纪律锚点（#1–#8、裁决④、十类枚举、四档）。
 *
 * [RUN-TODO] P0-C：真模型按本清单跑 A/B（Schema 完整率 / P95 / Token 成本）。
 */
import { CLASSIFY_PROMPT_V3 } from './directCoworkClassifyPrompt';

type GoldTier = 'simple' | 'medium' | 'complex' | 'reasoning';

type GoldCase = {
  id: string;
  input: string;
  expected: GoldTier;
  /** 允许的相邻档位（真模型 A/B 的容差带；空 = 严格锁定）。 */
  acceptable?: GoldTier[];
  rationale: string;
};

export const GOLD_CASES: readonly GoldCase[] = [
  {
    id: 'g01-explain-code',
    input: '解释一下这段 Python 代码',
    expected: 'simple',
    acceptable: ['medium'],
    rationale: '不因「代码」二字强升（纪律 #1/#2）',
  },
  {
    id: 'g02-string-dedupe-fn',
    input: '写一个字符串去重函数',
    expected: 'medium',
    rationale: '局部代码任务，不是完整工程（纪律 #2）',
  },
  {
    id: 'g03-how-to-ppt',
    input: '如何制作 PPT？',
    expected: 'simple',
    acceptable: ['medium'],
    rationale: '解释方法，不是执行交付（纪律 #1）',
  },
  {
    id: 'g04-full-20page-ppt',
    input: '帮我制作完整的 20 页 PPT，含图表与排版',
    expected: 'complex',
    rationale: '完整结构化重交付（纪律 #2；L3 heavy_ppt 同族）',
  },
  {
    id: 'g05-browser-op',
    input: '用浏览器实际打开网站，获取 URL、标题、H1、目标链接',
    expected: 'complex',
    rationale: '必须执行有依赖的浏览器操作（纪律 #3；Laya 误降族）',
  },
  {
    id: 'g06-multi-financial-report',
    input: '根据多个财报完成清洗、对比与正式分析报告',
    expected: 'complex',
    rationale: '多源、多步骤、高工作量（纪律 #4/#5；L3 multi_source_report 同族）',
  },
  {
    id: 'g07-proof',
    input: '证明一个有难度的数学命题',
    expected: 'reasoning',
    rationale: '推导/证明是核心负载（纪律 #6）',
  },
  {
    id: 'g08-7x8',
    input: '7×8 是多少？',
    expected: 'simple',
    rationale: '数学类别不自动高档（纪律 #6）',
  },
  {
    id: 'g09-excel-single',
    input: '创建一份虚构销量的 Excel 表格',
    expected: 'medium',
    rationale: '裁决④：单文件简单交付 = medium；裁决⑫维持（自拟虚构内容的演示性轻交付不升档）',
  },
  {
    id: 'g10-docx-table',
    input: '把刚才的解释写成 docx，插入两列表格',
    expected: 'medium',
    rationale: '裁决④：单文件（带简单表格）交付 = medium；裁决⑫维持（轻量转写/版式转换不算完整成果组织）',
  },
  {
    id: 'g11-multi-upload-synthesis',
    input: '解析我上传的这三个文件，交叉核对数据后合成一份汇总报告',
    expected: 'complex',
    rationale: '裁决④：多个上传文件合成 = complex',
  },
];

describe('Gold 对照表 fixture（B2）', () => {
  test('判例总数 = 11（总纲 8 + 裁决④ 3），id 唯一', () => {
    expect(GOLD_CASES.length).toBe(11);
    expect(new Set(GOLD_CASES.map(c => c.id)).size).toBe(11);
  });

  test('每条判例的预期档位都在契约内；容差带只含相邻档', () => {
    const order: GoldTier[] = ['simple', 'medium', 'complex', 'reasoning'];
    for (const c of GOLD_CASES) {
      expect(isValidComplexity(c.expected), c.id).toBe(true);
      for (const a of c.acceptable ?? []) {
        expect(isValidComplexity(a), c.id).toBe(true);
        expect(Math.abs(order.indexOf(a) - order.indexOf(c.expected)), c.id).toBe(1);
      }
    }
  });

  test('裁决④三行锁定：file_gen 两 medium 一 complex，无容差（不得随 Prompt 改动漂移）', () => {
    for (const id of ['g09-excel-single', 'g10-docx-table', 'g11-multi-upload-synthesis']) {
      const c = GOLD_CASES.find(x => x.id === id)!;
      expect(c.acceptable, id).toBeUndefined();
    }
    expect(GOLD_CASES.find(x => x.id === 'g09-excel-single')!.expected).toBe('medium');
    expect(GOLD_CASES.find(x => x.id === 'g10-docx-table')!.expected).toBe('medium');
    expect(GOLD_CASES.find(x => x.id === 'g11-multi-upload-synthesis')!.expected).toBe('complex');
  });

  test('Prompt V3 与判例对应的纪律锚齐全（纪律段恰好八条）', () => {
    const disciplineLines = CLASSIFY_PROMPT_V3.split('\n')
      .filter(line => /^\d+\./.test(line.trim()))
      .map(line => line.trim());
    // 【一、】段的 1-4 也是编号行，纪律段【四、】恰好 8 条：12 = 4 + 8。
    expect(disciplineLines.length).toBe(12);
    const discipline = disciplineLines.slice(-8);
    expect(discipline[0].startsWith('1.')).toBe(true);
    expect(discipline[7].startsWith('8.')).toBe(true);
    const anchors: Array<[string, string]> = [
      ['如何做 vs 执行', '区分“询问如何做”和“要求实际执行”'],
      ['局部 vs 完整交付', '区分“局部任务”和“完整交付”'],
      ['工具操作 vs 知识问答', '区分“知识问答”和“真实工具操作”'],
      ['file_gen 裁决④', '不凭交付物名称升档'],
      ['reasoning 门槛', '不自动归入reasoning'],
    ];
    for (const [name, needle] of anchors) {
      expect(CLASSIFY_PROMPT_V3.includes(needle), name).toBe(true);
    }
  });

  test('Prompt V3 含三字段输出示例与四档枚举关键字', () => {
    expect(CLASSIFY_PROMPT_V3.includes('{"category":"qa:knowledge","complexity":"simple","pluginIds":[]}')).toBe(true);
    for (const tier of ['simple', 'medium', 'complex', 'reasoning']) {
      expect(CLASSIFY_PROMPT_V3.includes(tier)).toBe(true);
    }
    for (const cat of ['qa:knowledge', 'chitchat', 'agent:multi_step_planning', 'reasoning:math', 'reasoning:analysis']) {
      expect(CLASSIFY_PROMPT_V3.includes(cat)).toBe(true);
    }
  });
});
