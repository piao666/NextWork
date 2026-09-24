import { describe, expect, test } from 'vitest';

import {
  buildTurnCapabilityPrompt,
  resolveTurnCapabilities,
  resolveTurnSkillIds,
  TurnCapability,
} from './turnCapabilityPrompt';

describe('resolveTurnCapabilities', () => {
  test('keeps ordinary questions core-only', () => {
    expect(resolveTurnCapabilities({ prompt: '解释一下 React 的状态更新机制' })).toEqual([]);
  });

  test('does not treat capability questions as execution requests', () => {
    expect(resolveTurnCapabilities({ prompt: '你能做 Word 吗？' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '你能设置提醒吗？' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '你会运行 Python 吗？' })).toEqual([]);
  });

  test('keeps explicit requests actionable when phrased as a polite question', () => {
    expect(resolveTurnCapabilities({ prompt: '你能帮我生成一份 Word 报告吗？' })).toEqual([
      TurnCapability.Office,
      TurnCapability.FileDelivery,
    ]);
    expect(resolveTurnCapabilities({ prompt: 'Can you create a PDF report for me?' }))
      .toContain(TurnCapability.FileDelivery);
  });

  test('activates office and delivery for an Office artifact request', () => {
    expect(resolveTurnCapabilities({ prompt: '把这份内容制作成 Word' })).toEqual([
      TurnCapability.Office,
      TurnCapability.FileDelivery,
    ]);
  });

  test('uses explicit Office skills without assuming a file output', () => {
    expect(resolveTurnCapabilities({ prompt: '按要求处理', skillIds: ['docx'] })).toEqual([
      TurnCapability.Office,
    ]);
  });

  test('delivers created or modified Office files but not analysis-only inputs', () => {
    expect(resolveTurnCapabilities({ prompt: '修改我上传的 PPT' })).toEqual([
      TurnCapability.Office,
      TurnCapability.FileDelivery,
    ]);
    expect(resolveTurnCapabilities({ prompt: '分析这个 xlsx 工作簿' })).toEqual([
      TurnCapability.Office,
    ]);
  });

  test.each([
    '帮我做 20 份月饼礼盒的产品 PDF',
    '批量生成 20 份 PDF 放到桌面',
    '把结果存到桌面',
    '生成一份月报',
    '写一份第三季度复盘报告，Word 格式',
    '做一份 10 页的季度汇报 PPT',
    '重新生成一下这三个附件',
    '把上面的内容整理成文件',
    '批量产出 20 个 HTML 单页',
    '用通义万相生成一张国风封面图',
  ])('loads detailed delivery rules for common file-output wording: %s', (prompt) => {
    expect(resolveTurnCapabilities({ prompt })).toContain(TurnCapability.FileDelivery);
  });

  test('separates search discovery from browser interaction', () => {
    expect(resolveTurnCapabilities({ prompt: '搜索今天的 AI 新闻' })).toEqual([
      TurnCapability.WebSearch,
    ]);
    expect(resolveTurnCapabilities({ prompt: '打开公司后台并登录后填写表单' })).toEqual([
      TurnCapability.Browser,
    ]);
    expect(resolveTurnCapabilities({ prompt: '介绍一下网页搜索是怎么工作的' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: 'How does web search work?' })).toEqual([]);
  });

  test('recognizes common recency wording without requiring a growing regex', () => {
    expect(resolveTurnCapabilities({ prompt: '最近 AI 芯片行业有什么新闻？' })).toEqual([
      TurnCapability.WebSearch,
    ]);
    expect(resolveTurnCapabilities({ prompt: '近期新能源汽车行业有什么消息？' })).toEqual([
      TurnCapability.WebSearch,
    ]);
  });

  test('routes weather requests to the dedicated weather capability', () => {
    expect(resolveTurnCapabilities({ prompt: '今天天气怎么样' })).toEqual([TurnCapability.Weather]);
    expect(resolveTurnCapabilities({ prompt: '杭州明天气温多少' })).toEqual([TurnCapability.Weather]);
    expect(resolveTurnCapabilities({ prompt: 'What is the weather today?' })).toEqual([TurnCapability.Weather]);
    expect(resolveTurnCapabilities({ prompt: '查一下今天天气' })).toEqual([TurnCapability.Weather]);
  });

  test('routes other current external facts without treating timeless questions as search', () => {
    expect(resolveTurnCapabilities({ prompt: '当前美元人民币汇率是多少' })).toEqual([
      TurnCapability.WebSearch,
    ]);
    expect(resolveTurnCapabilities({ prompt: '今天比赛比分怎么样' })).toEqual([
      TurnCapability.WebSearch,
    ]);
    expect(resolveTurnCapabilities({ prompt: '解释一下什么是空气质量指数' })).toEqual([]);
  });

  test('routes current-year market research even when the requested output is a PDF', () => {
    expect(resolveTurnCapabilities({
      prompt: '统计今年销量比较好的月饼品牌，以pdf的形式给我（至少20页）',
    })).toEqual([
      TurnCapability.WebSearch,
      TurnCapability.FileDelivery,
    ]);
  });

  test('activates scheduled tasks and memory only for explicit intent', () => {
    expect(resolveTurnCapabilities({ prompt: '定时任务是什么？' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '介绍一下定时任务' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '提醒和闹钟有什么区别？' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '每周一提醒我交周报' })).toEqual([
      TurnCapability.ScheduledTask,
    ]);
    expect(resolveTurnCapabilities({ prompt: '帮我设置一个定时任务' })).toEqual([
      TurnCapability.ScheduledTask,
    ]);
    expect(resolveTurnCapabilities({ prompt: '帮我设置一个提醒' })).toEqual([
      TurnCapability.ScheduledTask,
    ]);
    expect(resolveTurnCapabilities({ prompt: '我每天跑步' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '记住我每天跑步' })).toEqual([
      TurnCapability.Memory,
    ]);
  });

  test('defers future task capabilities until the scheduled run', () => {
    expect(resolveTurnCapabilities({ prompt: '每天 9 点搜索 AI 新闻' })).toEqual([
      TurnCapability.ScheduledTask,
    ]);
    expect(resolveTurnCapabilities({ prompt: '每天 9 点搜索 AI 新闻，现在先搜索一次' })).toEqual([
      TurnCapability.WebSearch,
      TurnCapability.ScheduledTask,
    ]);
  });

  test('activates skill creation without fixed second approval', () => {
    expect(resolveTurnCapabilities({ prompt: '把这个流程做成一个 Skill' })).toEqual([
      TurnCapability.SkillCreation,
    ]);
    expect(resolveTurnCapabilities({ prompt: '如何创建 Skill？' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: 'How do I create an agent skill?' })).toEqual([]);
  });

  test('does not activate formula formatting for ordinary numbers', () => {
    expect(resolveTurnCapabilities({ prompt: '2026 年增长 15%' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '告诉我 Excel 公式 =SUM(A1:A10) 怎么写' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '请原样给出 LaTeX 源码' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '推导一下二次方程公式' })).toEqual([
      TurnCapability.FormulaFormatting,
    ]);
  });

  test('does not load command execution for explanation or code-only requests', () => {
    expect(resolveTurnCapabilities({ prompt: '解释这段 Python' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '给我一段 shell 命令' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '你会运行 Python 吗？' })).toEqual([]);
    expect(resolveTurnCapabilities({ prompt: '运行这个 Python 脚本看看结果' })).toEqual([
      TurnCapability.CommandExecution,
    ]);
    expect(resolveTurnCapabilities({ prompt: '在本地项目里跑测试' })).toEqual([
      TurnCapability.CommandExecution,
    ]);
  });

  test('loads command execution for explicit local directory inspection', () => {
    expect(resolveTurnCapabilities({ prompt: '给我 5 个已安装技能的目录路径，以表格形式输出' })).toEqual([
      TurnCapability.CommandExecution,
    ]);
    expect(resolveTurnCapabilities({ prompt: '列出本机的 Skill 目录' })).toEqual([
      TurnCapability.CommandExecution,
    ]);
    expect(resolveTurnCapabilities({ prompt: '你倒是查呀' })).toEqual([
      TurnCapability.CommandExecution,
    ]);
    expect(resolveTurnCapabilities({ prompt: '解释一下技能目录是什么' })).toEqual([]);
  });
});

describe('buildTurnCapabilityPrompt', () => {
  test('prefers native web tools and keeps browser and skill as fallbacks', () => {
    const prompt = buildTurnCapabilityPrompt({ prompt: 'Search the web for the latest NextWork news' });
    expect(prompt).toContain('优先使用内置 `web_search`');
    expect(prompt).toContain('直接使用 `browser` 搜索');
    expect(prompt).toContain('不要改用 `web_fetch` 请求搜索引擎');
    expect(prompt).toContain('只有已经获得明确目标 URL 且只需读取静态内容时，才优先使用 `web_fetch`');
    expect(prompt).toContain('复杂研究不得停在搜索摘要');
    expect(prompt).toContain('必须继续用 `web_fetch` 或 `browser` 读取足以支撑核心结论的正文');
    expect(prompt).toContain('关键数字、排名、日期和结论必须与具体正文证据及 URL 对应');
    expect(prompt).toContain('产物都要保留可点击来源 URL');
    expect(prompt).toContain('`web-search` Skill 仅作为最后兜底');
    expect(prompt).not.toContain('内置 `web_search` 当前已禁用');
  });

  test('adds weather guidance without the generic web-search prompt', () => {
    const prompt = buildTurnCapabilityPrompt({
      prompt: '今天天气怎么样',
      skillIds: ['weather'],
      skillCatalogSkillKeys: ['weather'],
      skillCatalogIndexPath: 'C:/Users/test/AppData/Roaming/NextWork/openclaw/generated/skill-catalog/INDEX.md',
    });
    expect(prompt).toContain('从 `INDEX.md` 定位并读取 `weather` Skill');
    expect(prompt).toContain('不要扫描其他目录或搜索 Skill 文件');
    expect(prompt).toContain('不要调用 `web_search` 或 `web_fetch`');
    expect(prompt).toContain('最终回答注明实际使用的天气数据服务');
    expect(prompt).not.toContain('## 网络搜索');
  });

  test('exposes lightweight skill keys and requires discovery before generic tools', () => {
    const prompt = buildTurnCapabilityPrompt({
      prompt: '帮我写个 Excel 文件',
      skillCatalogSkillKeys: ['docx', 'xlsx', 'weather'],
      skillCatalogIndexPath: 'C:/Users/test/AppData/Roaming/NextWork/openclaw/generated/skill-catalog/INDEX.md',
      skillsDirPath: 'C:/Users/test/AppData/Roaming/NextWork/SKILLs',
    });

    expect(prompt).toContain('当前可用技能键名（仅轻量索引，不是完整说明）');
    expect(prompt).toContain('`docx`、`xlsx`、`weather`');
    expect(prompt).toContain('openclaw/generated/skill-catalog/INDEX.md');
    expect(prompt).toContain('必须先读取');
    expect(prompt).toContain('不要直接使用 Python、Shell');
    expect(prompt).toContain('技能选择由当前模型根据索引自主完成');
  });

  test('does not use capability regexes to select a Skill', () => {
    expect(resolveTurnSkillIds({ prompt: '今天天气怎么样', skillIds: [] })).toEqual([]);
    expect(resolveTurnSkillIds({ prompt: '杭州明天气温多少' })).toBeUndefined();
    expect(resolveTurnSkillIds({ prompt: '今天天气怎么样', skillIds: ['docx'] })).toEqual(['docx']);
    expect(resolveTurnSkillIds({ prompt: '解释一下光合作用', skillIds: [] })).toEqual([]);
    expect(resolveTurnSkillIds({ prompt: '制作文档', skillIds: [' docx ', 'docx', ''] })).toEqual(['docx']);
  });

  test('uses the model-facing automations tool name', () => {
    const prompt = buildTurnCapabilityPrompt({ prompt: '两小时后提醒我开会' });
    expect(prompt).toContain('`automations` Tool');
    expect(prompt).not.toContain('`cron`');
  });

  test('includes Office validity and user cwd delivery constraints', () => {
    const prompt = buildTurnCapabilityPrompt({ prompt: '生成一个项目周报.docx' });
    expect(prompt).toContain('不得使用纯文本写入能力直接伪造 Office 文件');
    expect(prompt).toContain('最终成果保存在会话工作目录');
    expect(prompt).toContain('内部 Agent workspace 不是用户交付目录');
    expect(prompt).toContain('桌面 App 遵循常驻交付规则提供链接');
    expect(prompt).toContain('不要交付输入文件');
  });

  test('requires real tools instead of textual progress for local inspection', () => {
    const prompt = buildTurnCapabilityPrompt({
      prompt: '给我 5 个已安装技能的目录路径，以表格形式输出',
    });
    expect(prompt).toContain('必须实际调用可用 Tool');
    expect(prompt).toContain('不得用文字、HTML/XML 标签、折叠块或伪 Tool Call 假装正在执行');
  });
});
