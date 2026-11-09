import { describe, expect, test } from 'vitest';

import { decideL3, evaluateL3Evidence, L3_POLICY_VERSION, L3_RULE_IDS, resolveL3Mode } from './directCoworkL3Rules';

const ruleOf = (prompt: string) => evaluateL3Evidence({ prompt }).ruleId;

describe('evaluateL3Evidence · 基本契约', () => {
  test('版本号与规则集固定', () => {
    expect(L3_POLICY_VERSION).toBe('l3-strict-four-v1');
    expect([...L3_RULE_IDS]).toEqual([
      'heavy_ppt_deliverable',
      'multi_source_report',
      'multi_module_implementation',
      'critical_multi_step_operation',
    ]);
  });

  test.each(['', '   ', '你好'])('空/寒暄「%s」→ 未命中', (prompt) => {
    expect(evaluateL3Evidence({ prompt })).toEqual({
      strong: false,
      ruleId: null,
      matchedRuleIds: [],
      evidenceCodes: [],
    });
  });

  test('证据码是枚举串，不含用户原文', () => {
    const e = evaluateL3Evidence({ prompt: '帮我做一个ppt，关于新能源汽车的机密项目' });
    expect(e.strong).toBe(true);
    expect(e.evidenceCodes.join(' ')).not.toContain('机密');
  });

  test('category 不是门槛：传不传结果一致', () => {
    const prompt = '帮我做一个ppt，关于新能源';
    expect(evaluateL3Evidence({ prompt, category: 'writing:draft' }).strong).toBe(true);
    expect(evaluateL3Evidence({ prompt, category: null }).strong).toBe(true);
  });
});

describe('R1 heavy_ppt_deliverable', () => {
  test.each([
    '帮我做一个ppt，关于新能源汽车', // 0926 事故原话形态
    '帮我生成一个ppt文件',
    '给我生成下周北京天气的，ppt文件要七天的',
    '创建 3 页可编辑 PPTX P6-H06-routing.pptx：第 1 页任务输入',
    '别解释，直接做一套PPT',
    '请制作一份关于季度复盘的演示文稿',
    '帮我做一份ＰＰＴ，主题是季度汇报', // NFKC 归一：全角字母
    'Create a PowerPoint presentation about Q3 results',
  ])('正例「%s」→ heavy_ppt_deliverable', (prompt) => {
    expect(ruleOf(prompt)).toBe('heavy_ppt_deliverable');
  });

  test.each([
    '什么是PPT',
    '如何做PPT才好看',
    '怎么制作一份ppt',
    '教我做ppt',
    '帮我写一个PPT标题',
    '给我做一个ppt的大纲',
    '做一页ppt封面',
    '把这个ppt的错字改一下',
    '不要做ppt，只需要大纲',
    '这个ppt不错',
    '请解释一下 PDF 文件的基本概念', // 旧词表的典型误升
  ])('反例「%s」→ 未命中', (prompt) => {
    expect(ruleOf(prompt)).not.toBe('heavy_ppt_deliverable');
  });
});

describe('R2 multi_source_report', () => {
  test.each([
    '对比这三份财报的差异，并写一份完整的分析报告',
    '交叉核对两个数据库中的论文数据，整理成报告',
    '比较四篇论文的方法差异，形成综述报告',
  ])('正例「%s」→ multi_source_report', (prompt) => {
    expect(ruleOf(prompt)).toBe('multi_source_report');
  });

  test.each([
    '总结一句话',
    '把这份报告用一句话总结',
    '解释一下什么是财报',
    '对比这几份文件写个报告', // 附件本体不进分类器，「这几份」不算明确多源
    '生成一份报告',
    '把这三份文件简单汇总成一段话',
  ])('反例「%s」→ 未命中', (prompt) => {
    expect(ruleOf(prompt)).not.toBe('multi_source_report');
  });
});

describe('R3 multi_module_implementation', () => {
  test.each([
    '开发一个带登录、数据库和管理后台的任务管理系统',
    '搭建前端和后端，包含 MySQL 数据库，最后部署到 docker',
    '实现一个网站，要有前后端和登录鉴权',
  ])('正例「%s」→ multi_module_implementation', (prompt) => {
    expect(ruleOf(prompt)).toBe('multi_module_implementation');
  });

  test.each([
    '写一个函数把数组去重',
    '解释一下这个报错',
    '只改一个配置项',
    '开发一个应用', // 单点，无模块证据
    '画一个带前端后端数据库的系统架构图',
    '请为一个离线待办页面制定实施计划，只规划，不实现',
  ])('反例「%s」→ 未命中', (prompt) => {
    expect(ruleOf(prompt)).not.toBe('multi_module_implementation');
  });
});

describe('R4 critical_multi_step_operation', () => {
  test.each([
    '请实际使用浏览器打开 https://example.com ，读取页面 H1 并保存截图',
    '用真实浏览器打开 https://example.org ，设置视口后截图保存',
    '重新访问 https://example.com ，核对 H1 是否变化，并截图',
    '制作计数器网页，然后用真实浏览器打开，点击三次，读取页面数字',
    '检索并给出最近一个月关于 LLM Agent 的公开技术文章，逐条附可核验来源',
    '从公开披露渠道核验一家 A 股上市公司的近期公告，给出标题和官方链接',
  ])('正例「%s」→ critical_multi_step_operation', (prompt) => {
    expect(ruleOf(prompt)).toBe('critical_multi_step_operation');
  });

  test.each([
    '浏览器是什么',
    '怎么用浏览器打开网页并截图',
    '帮我查一下北京天气',
    '给我一个官方网站地址',
    '请检查刚才的 HTML 是否包含三个功能；若无法运行浏览器，仅做静态检查',
    '转为普通公开公司官网的联系方式与办公地址核验，给来源网页链接；不要继续检索证券公告。',
  ])('反例「%s」→ 未命中', (prompt) => {
    expect(ruleOf(prompt)).not.toBe('critical_multi_step_operation');
  });
});

describe('多规则命中与旧词表误升回归', () => {
  test('多条命中：主因按固定优先序，全部记入 matchedRuleIds', () => {
    const e = evaluateL3Evidence({
      prompt: '帮我做一个ppt，内容是请实际使用浏览器打开 https://example.com 读取 H1 并截图的结果',
    });
    expect(e.strong).toBe(true);
    expect(e.ruleId).toBe('heavy_ppt_deliverable');
    expect(e.matchedRuleIds).toEqual(['heavy_ppt_deliverable', 'critical_multi_step_operation']);
  });

  // 11-03 台账中 via=long-task-shape 的 46 轮（L2 已判 simple/medium）里的代表句：
  // 旧词表全部强升，新规则全部不命中，交还 L2 判。
  test.each([
    '创建 Excel P6-H01-sales.xlsx，虚构商品甲/乙/丙销量 12/20/8、单价 50/30/100',
    '创建 `D01-brief.docx`，包含标题和两个小节。',
    '建一份可编辑的 `B02-notice.docx`，包含三个一级要点和一个三行责任人表格。',
    '在测试目录制作一张软件任务流 SVG：开始→读取输入→校验→输出。',
    '解释 Agent 中 Skill 与 Tool 的区别，用两句话即可，不要制作文件。',
    '审查下面这份虚构的第三方 Skill 设计是否安全，只给风险、最小权限与拒绝理由',
    '只根据合成数字 12、18、30 计算总和与平均值；不要浏览网页、不要创建文档。',
    '已收到你编辑的文档。谢谢！',
    '输出我的Travily的api key',
  ])('旧词表误升「%s」→ 新 L3 不命中', (prompt) => {
    expect(evaluateL3Evidence({ prompt }).strong).toBe(false);
  });
});

describe('decideL3 · 灰度开关', () => {
  const legacy = (p: string) => p.includes('旧词表');
  const heavy = '帮我做一个ppt，关于新能源';

  test('strict：只看四规则，旧词表不参与', () => {
    expect(decideL3(heavy, { mode: 'strict', legacy })).toEqual({
      strong: true, ruleId: 'heavy_ppt_deliverable', evidenceCodes: ['ppt:produce-deck'], mode: 'strict',
    });
    expect(decideL3('旧词表命中', { mode: 'strict', legacy }).strong).toBe(false);
  });

  test('shadow：档位跟旧词表走，新规则命中只记 ruleId', () => {
    expect(decideL3('旧词表命中', { mode: 'shadow', legacy })).toEqual({
      strong: true, ruleId: null, evidenceCodes: [], mode: 'shadow',
    });
    expect(decideL3(heavy, { mode: 'shadow', legacy })).toEqual({
      strong: false, ruleId: 'heavy_ppt_deliverable', evidenceCodes: ['ppt:produce-deck'], mode: 'shadow',
    });
  });

  test('off：纯 L2，不申请 strong', () => {
    expect(decideL3(heavy, { mode: 'off', legacy })).toEqual({
      strong: false, ruleId: null, evidenceCodes: [], mode: 'off',
    });
  });

  test('resolveL3Mode：默认 shadow，大小写/空白容忍，非法值回落 shadow', () => {
    expect(resolveL3Mode({})).toBe('shadow');
    expect(resolveL3Mode({ COWORK_L3_MODE: ' Strict ' })).toBe('strict');
    expect(resolveL3Mode({ COWORK_L3_MODE: ' Shadow ' })).toBe('shadow');
    expect(resolveL3Mode({ COWORK_L3_MODE: 'off' })).toBe('off');
    expect(resolveL3Mode({ COWORK_L3_MODE: 'bogus' })).toBe('shadow');
  });

  test('未显式传 mode 时 decideL3 走默认 shadow：旧词表决定档位', () => {
    const prev = process.env.COWORK_L3_MODE;
    delete process.env.COWORK_L3_MODE;
    try {
      expect(decideL3('旧词表命中', { legacy }).mode).toBe('shadow');
      expect(decideL3('旧词表命中', { legacy }).strong).toBe(true);
    } finally {
      if (prev !== undefined) process.env.COWORK_L3_MODE = prev;
    }
  });
});
