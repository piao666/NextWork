import { describe, expect, test } from 'vitest';

import {
  CanvasLabelGeometry,
  CanvasLayerPalette,
  CanvasLayoutLimits,
  CanvasLineLabelPolicy,
} from '../../../shared/canvas/constants';
import {
  buildTurnCapabilityPrompt,
  buildWidgetRenderSystemPrompt,
  buildWidgetRenderSystemPromptFromGuidelines,
  resolveTurnCapabilities,
  resolveTurnSkillIds,
  resolveWidgetThinkingPolicy,
  TurnCapability,
  widgetRenderNeedsThinking,
} from './turnCapabilityPrompt';
import { WidgetBriefMarker } from './widgetRenderRouting';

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

  test.each([
    '请提取合同.doc中的条款',
    '提取招标文件.wps里的要求',
    '请审阅合同.rtf',
    'Extract obligations from contract.DOC',
  ])('loads Office capability for legacy document requests: %s', prompt => {
    expect(resolveTurnCapabilities({ prompt })).toContain(TurnCapability.Office);
  });

  test('does not match longer filename extensions as legacy formats', () => {
    expect(resolveTurnCapabilities({ prompt: '查看 notes.docarchive' })).not.toContain(TurnCapability.Office);
  });

  test('routes PDF mentions to the office capability without an explicit skill selection', () => {
    // 2026-11-26 P1-5：OFFICE_SKILL_IDS 已含 pdf，但未显式选技能时 PDF 专名不触发 Office 段。
    // 「总结 / 读取 / 分析 PDF」是读取不是产出：进 ACTION，不该顺带要求 FileDelivery。
    expect(resolveTurnCapabilities({ prompt: '把这份 PDF 总结一下' })).toEqual([
      TurnCapability.Office,
    ]);
    expect(resolveTurnCapabilities({ prompt: '帮我分析这个 report.pdf' })).toEqual([
      TurnCapability.Office,
    ]);
    expect(resolveTurnCapabilities({ prompt: '读取合同.pdf 并提取条款' })).toEqual([
      TurnCapability.Office,
    ]);
    expect(resolveTurnCapabilities({ prompt: 'summarize this report.pdf' })).toEqual([
      TurnCapability.Office,
    ]);
    // 「导出为 PDF」是产出：Office + 文件交付两条都要。
    expect(resolveTurnCapabilities({ prompt: '导出为 PDF' })).toEqual([
      TurnCapability.Office,
      TurnCapability.FileDelivery,
    ]);
    // 对照：不含 Office 词元的普通请求不得被误伤。
    expect(resolveTurnCapabilities({ prompt: '今天天气如何' })).toEqual([
      TurnCapability.Weather,
    ]);
    expect(resolveTurnCapabilities({ prompt: '总结一下这次会议' })).toEqual([]);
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

  test('treats a news dashboard request as live search plus HTML file delivery', () => {
    // 2026-12-02 诊断包 87bcc22c：「当天」没命中搜索、「看板」没命中文件交付。
    expect(resolveTurnCapabilities({ prompt: '把当天前5个新闻生成一个新闻的可视化看板' })).toEqual([
      TurnCapability.WebSearch,
      TurnCapability.FileDelivery,
    ]);
    expect(resolveTurnCapabilities({ prompt: '帮我做一个销售数据仪表盘' }))
      .toContain(TurnCapability.FileDelivery);
    expect(resolveTurnCapabilities({ prompt: 'make a sales dashboard for me' }))
      .toContain(TurnCapability.FileDelivery);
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
  test('injects the answer-every-question rule on every turn, regardless of capabilities', () => {
    // 2026-12-07（诊断包 9d5165d9）：多子问题只答一个。规则属于提问纪律段，不挂在任何
    // capability 上 —— 普通问答、文件交付、出图三种轮次都必须带到。
    const rule = '一条消息里问了多个问题时，逐条用文字回答';
    for (const prompt of [
      '解释一下 React 的状态更新机制',
      '帮我做个ppt',
      '画一个订单状态流转图',
    ]) {
      const built = buildTurnCapabilityPrompt({ prompt });
      expect(built.split(rule).length, prompt).toBe(2);
      expect(built.indexOf(rule), prompt).toBeGreaterThan(built.indexOf('## 提问与用户选择'));
      expect(built.indexOf(rule), prompt).toBeLessThan(built.indexOf('## 对话内可视化'));
    }
  });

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

  test('injects inline-widget trigger rules every turn, after skill discovery', () => {
    const noCapabilityPrompt = buildTurnCapabilityPrompt({ prompt: '你好' });
    expect(noCapabilityPrompt).toContain('## 对话内可视化');
    expect(noCapabilityPrompt).toContain('工具名是 `show_widget`');
    // 诊断包 04df1110：数据图表请求不得改走 chart-visualization 出 PNG 文件。
    expect(noCapabilityPrompt).toContain('不要读取 `chart-visualization` 等出图片文件的技能说明');

    const prompt = buildTurnCapabilityPrompt({
      prompt: '画一个用户登录流程图，不要生成文件',
      skillCatalogSkillKeys: ['diagram-maker'],
      skillCatalogIndexPath: 'C:/Users/test/AppData/Roaming/NextWork/openclaw/generated/skill-catalog/INDEX.md',
    });
    expect(prompt).toContain('显式触发');
    expect(prompt).not.toContain('{{INLINE_WIDGET_TRIGGER}}');
    expect(prompt).toContain('第一次调用前先 `tool_describe` 拿到完整参数结构');
    expect(prompt).toContain('禁止用 Mermaid、ASCII 图');
    // 2026-11-11：首调漏 `title` 会触发参数校验失败，模型接着在正文写过程旁白。
    expect(prompt).toContain('必填参数是 `title`');
    expect(prompt).toContain('第一次调用前先 `tool_describe` 拿到完整参数结构');
    expect(prompt).toContain('不要在正文里写「我需要先查看…」');
    expect(prompt).toContain('参数错了就静默改正后重试');
    expect(prompt).toContain('它是内联卡片，不是文件');
    expect(prompt).toContain('本节与「技能发现」段冲突时以本节为准');
    // 2026-11-13：每节标题在 embed 前后各写一次。
    expect(prompt).toContain('一节**只有一个标题**');
    expect(prompt).toContain('embed 之后不要再写标题');
    expect(prompt.indexOf('## 对话内可视化')).toBeGreaterThan(prompt.indexOf('## 技能发现'));
  });

  test('routes dashboard requests to the interactive module as a single-file HTML deliverable', () => {
    // 2026-12-02 诊断包 87bcc22c：「看板」曾列在「必须调 show_widget」的图型里，
    // 同时又禁止看板形态，模型只能画一张 5 色块的静态 SVG 冒充看板。
    // 2026-12-03 用户定口径：用 interactive 模块的构件规格，产物是单文件 HTML 文件。
    for (const widgetRenderDelegated of [false, true]) {
      const prompt = buildTurnCapabilityPrompt({
        prompt: '把当天前5个新闻生成一个新闻的可视化看板',
        widgetRenderDelegated,
      });
      expect(prompt).toContain('按 `interactive` 模块做成单文件 HTML 交付');
      expect(prompt).toContain('用下面「Mockup & Interactive 规范」的组件与令牌');
      expect(prompt).toContain('自包含的单文件 HTML');
      expect(prompt).toContain('不要用 `show_widget` 画一张图冒充看板');
      // 旧的「一律不走 show_widget / 读 frontend-design」口径与双份规范已作废。
      expect(prompt).not.toContain('读取 `frontend-design` 技能的 `SKILL.md`');
      expect(prompt).not.toContain('饼图、看板、步骤条');
      expect(prompt).not.toContain('不要使用看板/仪表盘形态');
      expect(prompt).toContain('## 文件交付');
      expect(prompt).toContain('## 网络搜索');
    }
  });

  test('design rules pin a fixed flowchart layout by formulas, without a worked example', () => {
    // 2026-11-12：抽象规则两轮实测仍被违反（错误框贴菱形、箭头指空白、通道压框边、
    // 标签写进形状），改成固定版式 + 公式。
    // 2026-11-13：删掉 40 行完整 SVG 示例 —— 它占提示词 35%，且模型会照抄示例的
    // 具体坐标（x=40 / W=200 / viewBox 520×676）而不是套公式，实测反而更不稳定。
    // 2026-11-25：单列纵向改主链横排（「下单到支付」10 节点画到 680×988）。
    const prompt = buildTurnCapabilityPrompt({ prompt: '画一个用户登录流程图' });
    expect(prompt).toContain('**流程图横排版式（流程图都照做，不要自己设计布局；不再单列纵向排）**');
    expect(prompt).toContain('① **主链横排一行，从左到右**');
    expect(prompt).toContain('② **失败 / 异常出口排在所属菱形正下方一行**');
    expect(prompt).toContain('**标签绝不写进任何节点/菱形内部**');
    // 旧的单列纵向 + 右侧分支列 + 右侧回退通道公式已作废。
    expect(prompt).not.toContain('**一律放右侧一列，禁止放左边**');
    expect(prompt).not.toContain('`40 + W + 40 + E + 30 + 16×(k−1)`');
    expect(prompt).not.toContain('流程步骤**优先单列纵向**');
    expect(prompt).not.toContain('最外侧通道 x + 34 + 20');
    // 示例已删，不该再出现具体登录流程的坐标。
    expect(prompt).not.toContain('viewBox="0 0 520 676"');
    expect(prompt).not.toContain('<path d="M440 512H486V138H240"/>');
    expect(prompt).not.toContain('```svg');
    // 2026-11-12：窄 viewBox + width=100% 会被放大约 2 倍，必须声明只缩不放。
    expect(prompt).toContain('**只缩不放**');
    expect(prompt).not.toContain('节点看起来更大更清楚');
    expect(prompt).toContain('**SVG 属性里不能写 `var()`**');
    expect(prompt).toContain('**没有长度为 0 的线**');
    expect(prompt).toContain('连线 1.5px 描边');
    expect(prompt).not.toContain('连接线 0.5px 描边');
    // 旧的抽象规则已被公式取代，不应残留互相矛盾的说法（如「分支从菱形左顶点出」）。
    expect(prompt).not.toContain('**独立外侧通道**');
  });

  test('design rules keep shapes and containers legible after scaling', () => {
    // 2026-11-19 测试包实测：16% 浅底 + 55% 混白描边红蓝绿分不清，容器 5% 浅底 + 0.5px
    // --border 看不见；viewBox 960 被缩到约 800 宽，线宽再打 0.83 折。
    const prompt = buildTurnCapabilityPrompt({ prompt: '画一个电商系统架构图' });
    expect(prompt).toContain('`color-mix(in srgb, var(--<状态>) 24%, var(--card))`');
    expect(prompt).toContain('描边直接用纯语义色 `var(--<状态>)`、`stroke-width:1`');
    expect(prompt).toContain('`color-mix(in srgb, var(--<状态>) 8%, var(--card))` 浅底 + 1px `--border-strong` 描边');
    expect(prompt).toContain('且不超过 680');
    expect(prompt).toContain('`vector-effect="non-scaling-stroke"`');
    expect(prompt).not.toContain('var(--<状态>) 16%, var(--card))`，描边');
    expect(prompt).not.toContain('0.5px `--border` 描边');
  });

  test('长文字节点不加宽画布、不缩字号；重画说明书不写画布宽度（2026-11-25 会话 cf018a82）', () => {
    // 现场：6 层 × 4 个超长部门名，主模型在说明书里写 viewBox 宽 2800，整图被缩到卡片宽、字只剩 3–6px。
    const design = buildTurnCapabilityPrompt({ prompt: '画 6 层组织架构图，每层放 4 个超长部门名称，并保持所有节点不换行' });
    expect(design).toContain('**长文字节点（节点名较长，或用户要求节点不换行）**');
    expect(design).toContain('**不得为塞下文字缩小字号、不得加宽画布**');
    const brief = buildTurnCapabilityPrompt({ prompt: '画 6 层组织架构图', widgetRenderDelegated: true });
    expect(brief).toContain('**重画时说明书同样不写画布宽度、viewBox、坐标、节点尺寸和字号**');
  });

  test('design rules add geometry discipline for non-flowchart diagrams', () => {
    // 2026-11-13：多列 / 扇出图实测箭头扎空白、Head 4 越出 viewBox、文字溢出框。
    const prompt = buildTurnCapabilityPrompt({ prompt: '画一个 Multi-Head Attention 结构图' });
    expect(prompt).toContain('**通用几何纪律（非流程图同样必做）**');
    expect(prompt).toContain('**上下相连的两行用同一组 cx**');
    expect(prompt).toContain('**一对多 / 多对一 / 多对多用总线**');
    expect(prompt).toContain('**输出前核对（唯一的核对清单）**');
    expect(prompt).not.toContain('每字符 7px');
    // 2026-11-13 重构：一份核对清单，不许再出现第二份。
    expect(prompt).not.toContain('核对清单（非流程图同样必做）');
  });

  test('design rules pin the connector group style', () => {
    // 2026-11-13：连线组只写 stroke-width，直线消失、折线被填成黑块。
    // 2026-12-07：对齐 WorkBuddy —— 主流程连线/箭头改 --info（蓝）1.5px，异常分支 --danger（红）虚线。
    const prompt = buildTurnCapabilityPrompt({ prompt: '画一个订单状态机' });
    expect(prompt).toContain('**连线组必须原样写成** `<g style="fill:none;stroke:var(--info);stroke-width:1.5" marker-end="url(#arrow)">`');
    expect(prompt).toContain('**`fill:none`、`stroke` 颜色、`marker-end` 三项缺一不可**');
    expect(prompt).toContain('异常分支 / 回退线写 `--danger`（红）+ `stroke-dasharray="4 3"`');
    expect(prompt).toContain('禁止用 `--border-strong`（浅灰 #d6d0c5）、`--border` 或 `--muted` 画主流程连线');
    expect(prompt).toContain('⑤ 连线 `<g>` 带 `fill:none`、`stroke` 颜色和 `marker-end`');
  });

  test('design rules point to the visualization-guide skill only for complex chart types', () => {
    // 2026-11-13 重构：触发面收窄 —— 只有「默认会画错」的复杂图才读技能，简单图走常驻。
    const prompt = buildTurnCapabilityPrompt({ prompt: '画一个季度营收柱状图' });
    expect(prompt).toContain('`visualization-guide` 技能是本规范的完整版');
    expect(prompt).toContain('**只有画下面这些复杂图型时，才先读它的 `SKILL.md` 再画**');
    expect(prompt).toContain('多层嵌套架构图（≥3 层或跨组连线）');
    expect(prompt).toContain('多序列数据图（多折线 / 分组柱状 / 双轴 / 堆叠）');
    // 简单图明确不读技能。
    expect(prompt).toContain('简单柱状图、单折线、饼图、单链流程图、2 层结构图按本段常驻规范直接画，不用读技能');
    // 引导句必须出现在设计规范段内（而不是游离在段外）。
    const designStart = prompt.indexOf('## 可视化设计规范');
    const guideIndex = prompt.indexOf('`visualization-guide` 技能是本规范的完整版');
    expect(guideIndex).toBeGreaterThan(designStart);
  });

  test('design rules pin simple data chart elements without the skill', () => {
    // 2026-11-13：简单数据图（单序列柱状/折线/饼图）不读技能也规范 —— 常驻段补基础要素。
    const prompt = buildTurnCapabilityPrompt({ prompt: '用柱状图展示季度营收' });
    expect(prompt).toContain('**简单数据图（单序列柱状 / 折线 / 饼图，不读技能也按此画）**');
    expect(prompt).toContain('x 轴和 y 轴两条轴线用 **`--muted`');
    expect(prompt).toContain('禁止用 `--border-strong` 当轴线');
    expect(prompt).toContain('横向网格线 3–5 条用 **`--border`**');
    expect(prompt).toContain('柱宽 ≥12、间距 ≥8');
    // 2026-11-16 最终方案：单位竖排放 y 轴左侧（标准数据图做法），取消顶部横排。
    expect(prompt).toContain('竖排写在 y 轴左侧，不放在顶部');
    expect(prompt).toContain('transform="rotate(-90 cx cy)"');
    expect(prompt).toContain('禁止横排在顶部');
    expect(prompt).toContain('**顶部不预留**');
    expect(prompt).toContain('柱子必须从 x 轴基线起');
  });

  test('数据图必写坐标轴名称、点少的单折线逐点标数值（2026-11-25 连续 8 天评分现场）', () => {
    const prompt = buildTurnCapabilityPrompt({ prompt: '用折线图展示连续 8 天评分' });
    expect(prompt).toContain('**坐标轴名称（柱状 / 折线必写）**');
    expect(prompt).toContain('`y = 基线 + 40`');
    // 11-25 验收口径保留：点数 ≤ 阈值时逐点写；简洁度改版只放开点多的趋势图。
    const max = CanvasLineLabelPolicy.MaxLabeledPoints;
    expect(prompt).toContain(`**单折线点数 ≤ ${max} 时，每个数据点都写数值标签**`);
    expect(prompt).toContain(`**点数 > ${max} 时只标关键点**：峰值、谷值、末点各一个`);

    const brief = buildTurnCapabilityPrompt({ prompt: '用折线图展示连续 8 天评分', widgetRenderDelegated: true });
    expect(brief).toContain('**x 轴名称与 y 轴名称**');
    expect(brief).toContain('不要写成「在某个点旁标注数值」');

    const system = buildWidgetRenderSystemPrompt(null);
    expect(system).toContain('说明书只说「标注某个点 / 某根柱」时，那是强调该项，其余数据照样标数值');
    expect(system).toContain(`点数 > ${max} 的单折线例外`);
    expect(system).toContain('**坐标轴名称（柱状 / 折线必写）**');
  });

  // 2026-11-25 诊断包 b145af0f（1-12 月转化率）：说明书自加「平滑折线」→ 贝塞尔曲线、点不在线上。
  test('折线只用直线段、y 轴上限 ≥ 最大值；说明书不自加「平滑」', () => {
    const system = buildWidgetRenderSystemPrompt(null);
    expect(system).toContain('**数据线必须画出来，且只用直线段**');
    expect(system).toContain('不用 C / Q / S / A 曲线命令');
    expect(system).toContain('**y 轴刻度上限必须 ≥ 数据最大值**');
    const brief = buildTurnCapabilityPrompt({ prompt: '用折线图展示 1-12 月转化率', widgetRenderDelegated: true });
    expect(brief).toContain('**用户没说「平滑 / 曲线」时，说明书不要写「平滑折线」「曲线连接」**');
  });

  // 2026-11-25 会话 80531fab：局部低点标签写错方向叠字，修复时整体上移，标签离开自己的点。
  test('点标签峰谷按局部判断、必须贴着自己的点；折线 y 轴可不从 0 起', () => {
    const system = buildWidgetRenderSystemPrompt(null);
    expect(system).toContain('**这里的峰值 / 谷值按局部判断：比左右相邻两点都高 / 都低的点**');
    expect(system).toContain('**不要把标签整体上移 / 平移到远离数据点的地方**');
    expect(system).toContain('**折线图 y 轴可以不从 0 起**');
    expect(system).toContain('从 0 起（**折线图例外**');
  });

  // 2026-11-25 简洁度改版（对照 WorkBuddy「电商下单到支付」三张图）。
  test('简洁度预算排在设计规范最前，说明书只给骨架、图画骨架正文讲细节', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '讲解电商下单到支付的流程' });
    const designStart = built.indexOf('## 可视化设计规范');
    const budget = built.indexOf('**简洁度预算');
    expect(budget).toBeGreaterThan(designStart);
    expect(budget).toBeLessThan(built.indexOf('**颜色**：只用语义变量'));
    expect(built).toContain('**一张图只回答一个问题**');
    expect(built).toContain('**强调只给一处**');
    expect(built).toContain('单图节点 ≤ 12');
    expect(built).toContain('**图画骨架，正文讲细节。**');
    expect(built).not.toContain('单图节点建议 ≤ 15 个');

    const brief = buildTurnCapabilityPrompt({ prompt: '讲解电商下单到支付的流程', widgetRenderDelegated: true });
    expect(brief).toContain('⓪ **这张图回答的问题**');
    expect(brief).toContain('② **骨架内容**');
    expect(brief).toContain('架构 / 分层 / 结构图的连线**不写标签**');
    expect(brief).not.toContain('② **全部内容**');

    const system = buildWidgetRenderSystemPrompt(null);
    expect(system).toContain('**简洁度预算');
    expect(system).toContain('说明书里超出设计规范「简洁度预算」的内容不上图');
    expect(system).toContain('多个强调点只取第一个');
  });

  // 2026-11-25：被简洁度预算覆盖的旧条款 —— 冲突的改、重复的删，同一件事只在一处定义。
  test('预算覆盖的旧条款已清理：不加「最高」小标注、密度只留降级顺序、重复句只出现一次', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个季度营收柱状图' });
    expect(built).not.toContain('或在旁边加「最高」小标注');
    expect(built).toContain('**内容密度（降级顺序）**');
    expect(built).not.toContain('**内容密度**：**单图节点');
    expect(built).not.toContain('全图只允许中心文字、图例、标题三类文字');
    expect(built).not.toContain('说明性副标题放进节点的 `<title>` 或正文讲解');
    expect(built.split('**图画骨架，正文讲细节。**').length).toBe(2);
    expect(built).not.toContain('每张图只表达一个要点');
  });

  test('线性状态图横排版式：主链一排、异常一排、不画初始圆与终态双圈', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画订单状态变化图' });
    expect(built).toContain('**状态图横排版式');
    expect(built).toContain('**主链横排一行**');
    expect(built).toContain('**异常 / 终止状态排在主链下方一行**');
    expect(built).toContain('**不画初始实心圆、不画终态双圈**');
  });

  test('状态机说明书逐条写来源、动作、目标，出图禁止动作节点和共享转移线路', () => {
    const brief = buildTurnCapabilityPrompt({ prompt: '画一个订单状态机', widgetRenderDelegated: true });
    expect(brief).toContain('每条状态转移必须写成 `来源 --动作--> 目标`');
    expect(brief).toContain('状态只能放在节点框内，动作只能写在转移线上');
    expect(brief).toContain('不得为了排版改箭头方向或目标');

    const render = buildWidgetRenderSystemPrompt(null);
    expect(render).toContain('每条状态转移单独使用一根 `<path>` / `<polyline>`');
    expect(render).toContain('不同转移不得共用线段、回退总线或中途汇线');
    expect(render).toContain('「已关闭」若有「重新打开」出边就不是终态');
  });

  // 2026-11-25 用户拍板「泳道图改横向泳道」（「下单到支付完成主流程」13 节点画到 680×872）。
  test('泳道图横排版式：横向泳道、换泳道不换列、不画回退线、高度按泳道数算', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个退货流程泳道图' });
    expect(built).toContain('**泳道图横排版式（泳道图照做）**：**泳道是横向的行，流程从左往右走**');
    expect(built).toContain('**同一泳道的下一步放右边下一列；交给另一泳道的下一步放在同一列**');
    expect(built).toContain('**泳道图不画回退线**');
    expect(built).toContain('**整图高 = 泳道数 × 96 + 40**');
    expect(built).toContain('**每个节点至少有一条连线（不留孤立节点）、每个箭头终点都落在节点上（不指向空白）**');
    // 出图模型的 system prompt 同样带上（规范只进出图模型）。
    expect(buildWidgetRenderSystemPrompt(null)).toContain('**泳道图横排版式');
  });

  // 2026-11-27 会话 14deecaf「退货流程泳道图」：首版 10 节点 + 11 条连线（含跨泳道回退线）挤爆，
  // 合并到 8 节点、判定留在本泳道、删回退线后一次画对。
  test('泳道图承载量：说明书阶段就限节点 ≤ 8、跨泳道连线 ≤ 5、不写回退线，判定只在本泳道分支', () => {
    const brief = buildTurnCapabilityPrompt({ prompt: '画泳道图展示退货流程，含客户、客服、仓储三条泳道', widgetRenderDelegated: true });
    expect(brief).toContain('**节点 ≤ 8 个（含判定菱形）、跨泳道连线 ≤ 5 条、不写回退线**');
    expect(brief).toContain('判定只在做判定的那条泳道里分支，不跨泳道绕行');
    expect(brief).toContain('按「主流程一张、异常处理一张」拆成两张图');
    const render = buildWidgetRenderSystemPrompt(null);
    expect(render).toContain('**泳道图另有更紧的上限：节点 ≤ 8 个（含菱形）、跨泳道连线 ≤ 5 条、不画回退线**');
    expect(render).toContain('**菱形放在做这个判定的那条泳道，只在本泳道内分支**');
  });

  // 2026-11-27 会话 6b3aed25「采购申请审批流程」：「修改采购单」被画进部门主管泳道。
  test('泳道归属：说明书按泳道分组写全节点，出图以说明书归属为准、优先于版式', () => {
    const brief = buildTurnCapabilityPrompt({ prompt: '画采购申请泳道图', widgetRenderDelegated: true });
    expect(brief).toContain('**泳道图说明书必须写明每个节点属于哪条泳道**');
    expect(brief).toContain('**驳回后的修改、补充材料、重新提交放在发起人的泳道**');
    const render = buildWidgetRenderSystemPrompt(null);
    expect(render).toContain('**节点所属泳道以说明书为准，优先于上面所有版式规则**');
    expect(render).toContain('**不要为了缩短连线、避开回退线把节点挪进别的泳道**');
  });

  // 2026-11-25 诊断包 a956a423：用户只说「画登录流程图」，说明书自行加风控 / 二次验证 / 锁定，17 节点。
  // 2026-11-25 用户反馈：硬上限 5 步把登录图压成 3 步、「校验」太笼统，改为按问题复杂度分档。
  test('流程图 / 泳道图步数按问题复杂度分档：常识流程 5–7 步、用户给定 ≤ 10 步、不加可选环节', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '分别画登录流程图和退款流程图' });
    expect(built).toContain('**流程图 / 泳道图主链常识流程 5–7 步、用户给定步骤 ≤ 10 步，菱形 ≤ 4 个、回退线 ≤ 1 条、泳道 ≤ 4 条**');
    expect(built).not.toContain('主链 ≤ 5 步');
    const brief = buildTurnCapabilityPrompt({ prompt: '分别画登录流程图和退款流程图', widgetRenderDelegated: true });
    expect(brief).toContain('**流程图 / 泳道图的步数按问题复杂度定**');
    expect(brief).toContain('**每一步写具体动作**');
    expect(brief).toContain('主链 ≤ 10 步、菱形 ≤ 4 个；超过 10 步按阶段拆成多张图');
    expect(brief).toContain('**用户没提到的可选环节**（风控、二次验证、锁定、通知）不自行加');
    expect(brief).toContain('不画「开始」「结束」「打开页面」这类空步骤');
    expect(brief).not.toContain('只画最常见的主干 + 最关键的 1–2 个失败出口');
  });

  // 2026-11-25 用户反馈：回退线从出口框底边下到通道再绕回（U 形），改从左边中点出发的 L 形。
  test('回退线走 L 形：从出口框左边中点出发，有障碍才退回底部通道', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个用户登录流程图' });
    expect(built).toContain('③ **回退线（重试 / 回到前一步）最多 1 条、不写标签，走 L 形**');
    expect(built).toContain('从出口框**左边中点**水平向左');
    expect(built).toContain('**两条避让**');
    expect(built).not.toContain('从出口框底边中点竖直向下到通道 `y = 出口行底边 + 24`，水平走到目标节点正下方');
  });

  // 2026-11-25 现场：根 <title> 被浏览器弹成原生悬浮提示框，看起来像图上多了一个节点。
  test('无障碍改用根节点 aria-label，不写 <title>', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个用户登录流程图' });
    expect(built).toContain('SVG 根节点写 `role="img"` 和 `aria-label="一句话摘要"`，**不写 `<title>`**');
    expect(built).not.toContain('首个子元素为 `<title>` 与 `<desc>`');
    expect(built).not.toContain('SVG 里只保留 `<title>` 和 `<desc>`');
  });

  // 2026-11-25 现场（用户登录流程图 7 步折两行）：第二行从左端重排，换行线横穿整图、回退线挤在两行之间。
  test('流程图换行是蛇形：只在矩形后折行、第二行从右往左、换行一根竖线、两行不画回退线', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个用户登录流程图' });
    expect(built).toContain('④ **一行放不下（gap < 40，通常超过 5 步）时蛇形换行，最多两行、每行 ≤ 5 个节点**');
    expect(built).toContain('**只在矩形后面折行**');
    expect(built).toContain('**第二行从右往左排**');
    expect(built).toContain('**换行连线**是一根竖线');
    expect(built).toContain('**折成两行时一律不画回退线**');
    expect(built).not.toContain('第二行同样从 `x = 20` 往右排');
  });

  // 2026-12-07 用户反馈：仍有流程图主链被画成竖排，节点一多图就拉得很长。规范本来就写
  // 「流程图都照做」，这里把「节点多」这个最常见的借口点名封掉。
  test('流程图节点再多也不改成竖排：一行放不下折行，两行放不下拆图', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个订单从下单到售后的完整流程图' });
    expect(built).toContain('**流程图横排版式（流程图都照做，不要自己设计布局；不再单列纵向排）**');
    expect(built).toContain('**流程图节点再多也保持主链横排：一行放不下就按 ④ 折行，两行仍放不下就按阶段拆图；绝不改成竖向单列**');
    // 禁令插在折行规则之后、标签规则之前，模型读 ④ 时紧接着就能看到。
    const wrapIndex = built.indexOf('④ **一行放不下（gap < 40');
    const banIndex = built.indexOf('绝不改成竖向单列');
    const labelIndex = built.indexOf('⑤ **标签**');
    expect(wrapIndex).toBeGreaterThan(-1);
    expect(banIndex).toBeGreaterThan(wrapIndex);
    expect(banIndex).toBeLessThan(labelIndex);
  });
});

describe('标签位置公式与几何校验同源（2026-11-16）', () => {
  test('提示词公式数值取自 CanvasLabelGeometry，不再写死 +8 / −12', () => {
    const prompt = buildTurnCapabilityPrompt({ prompt: '画订单状态机：待支付→已支付→已发货→已完成' });
    expect(prompt).toContain(`x = 线x + ${CanvasLabelGeometry.VerticalLineLabelOffsetPx}`);
    expect(prompt).toContain(`y = 线y − ${CanvasLabelGeometry.HorizontalLineLabelOffsetPx}`);
    expect(prompt).toContain(`≥${CanvasLabelGeometry.LineClearancePx}px`);
    expect(prompt).not.toContain('x = 线x + 8');
    expect(prompt).not.toContain('y = 线y − 12');
  });
});

// 2026-11-18 Visualizer 实测问题清单 P0/P1：居中、符号、分支语义、框高、密度、数据图美观、汇流/层标签。
describe('可视化设计规范 P0/P1 补丁', () => {
  test('常驻段补齐居中、符号、框高、密度、分支语义与数据图规范', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个季度营收柱状图' });
    expect(built).toContain('水平、垂直都居中');
    expect(built).toContain('baseline-shift="super"');
    expect(built).toContain('框高 = 行数 × 行距');
    expect(built).toContain('文字高 ≤ 框高');
    expect(built).toContain('内容密度');
    expect(built).toContain('×6');
    expect(built).toContain('互斥');
    // 2026-11-24：y 轴上限改为「整齐步长 × 档数」，并写死刻度 / 柱高同一套比例尺公式。
    expect(built).toContain('1 / 2 / 2.5 / 5 × 10ᵏ');
    expect(built).toContain('height = 数值 / yMax × plotH');
    expect(built).not.toContain('上限只比最大值多');
    // 2026-11-25：双轴图两轴档数相同、每个系列按所属轴算位置。
    expect(built).toContain('两轴**档数 n 相同**');
    expect(built).toContain('每个系列只按自己所属一侧算位置');
    expect(built).toContain('4–6px');
    expect(built).toContain('汇流横线');
    // 「不用渐变」只禁 SVG 特效，不禁逐柱实色深浅。
    expect(built).toContain('逐柱填不同实色');
    // 2026-11-24：柱状图配色收敛为一种，强调色不用实色主色（深色主题下与文字分不开）。
    expect(built).toContain('**配色只有一种**');
    expect(built).toContain('color-mix(in srgb, var(--accent-fill) 80%, var(--card))');
    expect(built).toContain('不要用实色主色、不要用灰色、柱子不加描边');
    expect(built).not.toContain('配色二选一');
    // 旧导向「内容多就拉高、不设上限」与密度上限冲突，已移除。
    expect(built).not.toContain('不设上限');
  });

  test('饼图 / 环形图：固定段色顺序、间隙公式、hover 明细，不再引用不存在的「色阶表」', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '用环形图展示四个季度营收占比' });
    expect(built).not.toContain('色阶表');
    expect(built).toContain('`--accent-fill` → `--ok` → `--warn` → `--danger` → `--muted`');
    expect(built).toContain('`--accent` / `--info` 与 `--accent-fill` 是同一个主色');
    expect(built).toContain('**含最后一段与第一段**');
    expect(built).toContain('`C = 2πr`');
    expect(built).toContain('stroke-dasharray="(Lᵢ−2) C"');
    expect(built).toContain('`stroke-linecap="butt"`');
    // 2026-11-24 会话 01e03dcb：分段 circle 带 non-scaling-stroke，窗口一窄后几段消失。
    expect(built).toContain('**分段 `<circle>` 不要加 `vector-effect="non-scaling-stroke"`**');
    expect(built).toContain('**饼图 / 环形图分段 `<circle>` 不加**');
    expect(built).toContain('**段内不要再写 `<title>`**');
    expect(built).not.toContain('Q1 1.2亿 14.1%');
    // 2026-11-24：禁环外段标签，占比改由中心第三行 data-pie-center="pct" 悬浮回显。
    expect(built).toContain('**不要在环外写段标签**');
    expect(built).toContain('`data-pie-center="pct"`');
    expect(built).toContain('环外没有段标签');
    // 核对清单补饼图一条、状态机半句。
    expect(built).toContain('⑨ 饼图 / 环形图');
    expect(built).toContain('同一对状态只留一条转移线');
  });

  test('装饰插画 art：中轴构图 / 有意叠层 / 平涂色阶，局部覆盖信息图纪律', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '在当前对话中画一张简洁的几何风格装饰插画' });
    expect(built).toContain('属于 art 类可视化');
    expect(built).toContain('**装饰插画（art）专用规则');
    expect(built).toContain('viewBox="0 0 680 H"');
    expect(built).toContain('以 x=340 为中轴');
    expect(built).toContain('有意叠层');
    expect(built).toContain('#B5D4F4');
    expect(built).toContain('art 专用，替代通用核对清单');
    expect(built).toContain('装饰插画（仅径向对称');
  });

  // 2026-11-20：架构图过高（680×618）+ 箭头终点悬空（本机 38/239 份）。
  // 2026-11-25 用户拍板：架构图尽可能不画线，连线总数不超过层数 —— 层带 + 层间一根居中箭头。
  test('分层架构紧凑版式与箭头 marker 模板，与通用规则不冲突', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个电商交易链路整体架构图' });
    expect(built).toContain('**分层架构紧凑版式');
    expect(built).toContain('每层一条横向层带');
    expect(built).toContain('**层名写在层带左侧，不在顶部单占一行**');
    expect(built).toContain('**整图高 H = 层数 × 104 + 20**');
    expect(built).toContain('**连线越少越好：相邻两层之间只画一根竖直箭头**');
    expect(built).toContain('**全图连线总数不超过层数**');
    expect(built).toContain('不画总线、不画同层横线、不写连线标签');
    expect(built).not.toContain('**层间连线画具体的父子关系，用总线**');
    expect(built).not.toContain('**同层的先后关系画横线**');
    // 2026-11-25 电商架构现场：--info / --accent 同一主色，两层同色 → 同色系按深浅分层。
    expect(built).toContain('**同色系按深浅分层，同层同色**');
    expect(built).toContain(`var(--accent-fill) ${CanvasLayerPalette.EdgeLayerMixPct}%`);
    expect(built).toContain(`var(--accent-fill) ${CanvasLayerPalette.CoreLayerMixPct}%`);
    expect(built).toContain(`var(--accent-fill) ${CanvasLayerPalette.EmphasisMixPct}%`);
    expect(built).not.toContain('接入层 / 存储层 `--info`，业务服务层 `--accent`');
    expect(built).toContain('**外部系统不单独成层**');
    // 简洁度预算与核对清单同口径：架构图连线总数不超过层数。
    expect(built).toContain('**架构 / 分层 / 结构图尽可能不画线：连线总数不超过层数（分组数）**');
    expect(built).toContain('架构 / 分层 / 结构图连线总数不超过层数');
    // 同级分层不算嵌套，「最多 3 层」只管嵌套深度。
    expect(built).toContain('同级层带，不算嵌套');
    // 与通用规则对齐：节点间距 60、单行节点高 44。
    expect(built).toContain('上下两层节点间距正好 60');
    expect(built).toContain('相邻节点垂直间距固定 **60**');
    // 层标签「左上角」规则对分层架构有明确例外；箭头不再有「总线不带箭头」的例外。
    expect(built).toContain('分层架构图例外');
    expect(built).not.toContain('分层架构图的层间总线不带箭头');
    expect(built).not.toContain('（分层架构总线除外）');
    // 箭头模板：开放式 chevron + context-stroke 跟随连线色，refX 对准箭头尖端、终点不留空。
    expect(built).toContain('refX="8" refY="5"');
    expect(built).toContain('不要为箭头预留空隙');
    expect(built).toContain('没有为箭头留空');
    expect(built).toContain('**不画斜线和曲线**');
    expect(built).toContain('context-stroke');
  });
});

// 2026-12-03 触发机制改为四步（显式 / 教育讲解 / 规格 / 回退），对标 WorkBuddy。
// 每轮注入同一段判断 —— ① 明确要图 → 必须画；② 讲解概念 → 总是配图；③ 名词短语即规格；
// ④ 都不命中才回看最近两轮对话判断画图是否比纯文字更有用。
describe('对话内可视化触发判定', () => {
  test.each([
    '画一个用户登录流程图',
    '给我讲清楚 Transformer 的 Attention',
    '你好',
    '那 B 方案呢',
  ])('每轮注入同一段四步判断，与请求内容无关：%s', (prompt) => {
    const built = buildTurnCapabilityPrompt({ prompt });
    // ① 显式触发 → 必须画，并说明哪些不算明确要图。
    expect(built).toContain('显式触发');
    expect(built).toContain('**必须**在当前对话里调用 `show_widget` 出图');
    expect(built).toContain('只是问画法或概念');
    expect(built).toContain('走图片生成或文件交付，也不算');
    // ② 教育讲解 → 总是画，字典式查词例外。
    expect(built).toContain('教育讲解触发');
    expect(built).toContain('**总是用图辅助讲解**');
    expect(built).toContain('字典式释义');
    // ③ 规格触发 → 无动词名词短语直接画。
    expect(built).toContain('规格触发');
    expect(built).toContain('它就是图的规格说明');
    // ④ 回退：回看两轮，有用才画。
    expect(built).toContain('其他情况由你判断');
    expect(built).toContain('先回顾最近两轮对话');
    expect(built).toContain('不要为画而画');
  });

  test('触发段带上格式与图型路由表，且与说明书模块行同口径', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '你好' });
    expect(built).toContain('**输出格式与图型**');
    // SVG 分支。
    expect(built).toContain('「X 的架构」「X 有哪些模块 / 组件 / 层」→ 架构图 / 结构图');
    expect(built).toContain('「X 的时序」「交互序列」「TCP 握手」→ 时序图');
    expect(built).toContain('「时间线」「里程碑」「X 的发展历程」→ 时间线');
    // 数据图仍是 SVG（沙箱不引 Chart.js）。
    expect(built).toContain('**数据图表一律手写 SVG**');
    // HTML 分支。
    expect(built).toContain('交互式看板');
    expect(built).toContain('信息卡片列表');
    expect(built).toContain('对比卡片');
    expect(built).toContain('步进器');
    expect(built).toContain('UI 原型');
    // 不确定时与两条特殊规则。
    expect(built).toContain('**不确定时**');
    expect(built).toContain('mermaid `erDiagram` 语法写成 `.mmd` 文件交付');
    expect(built).toContain('走图片生成，不走 Widget');
  });

  test('触发段对任意请求逐字相同（不再按客户端规则二选一）', () => {
    const triggerOf = (prompt: string) => {
      const built = buildTurnCapabilityPrompt({ prompt });
      const start = built.indexOf('**先判断本轮要不要画图');
      return built.slice(start, built.indexOf('\n', start));
    };
    expect(triggerOf('画一个用户登录流程图')).toBe(triggerOf('你好'));
  });

  test('旧的无条件「必须画」判据已移除，工具与版式规范仍每轮注入', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '你好' });
    expect(built).not.toContain('画成图比纯文字更容易看懂时，就必须');
    expect(built).toContain('## 对话内可视化');
    expect(built).toContain('工具名是 `show_widget`');
    expect(built).toContain('## 可视化设计规范');
  });
});

describe('出图委派模式', () => {
  test('改图说明书只转述用户要改的，调深浅不点色名（2026-11-25 诊断包 79739252）', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '把柱子颜色改深一点', widgetRenderDelegated: true });
    expect(built).toContain('## 可视化绘图说明书');
    expect(built).toContain('不替用户追加没提过的要求');
    expect(built).toContain('各元素保持原有色相');
    expect(built).toContain('不要写深蓝、深青这类色名');
  });
  test('默认（未委派）与改动前一致：主模型拿到完整设计规范和 SVG 写法', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画个流程图' });
    expect(built).toContain('## 可视化设计规范');
    expect(built).toContain('`widget_code` 用自包含 SVG 或 HTML');
    expect(built).not.toContain('## 可视化绘图说明书');
  });

  test('委派时主模型只拿到说明书写法，设计规范移出主模型上下文', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画个流程图', widgetRenderDelegated: true });
    expect(built).toContain('## 可视化绘图说明书');
    expect(built).toContain('修改上一张图: 是/否');
    expect(built).toContain('用户明确不满: 是/否');
    expect(built).toContain('`widget_code` 写绘图说明书');
    expect(built).not.toContain('`widget_code` 用自包含 SVG 或 HTML');
    expect(built).not.toContain('## 可视化设计规范');
    // 触发判断（要不要画、怎么调、节奏）不受影响。
    expect(built).toContain('## 对话内可视化');
    expect(built).toContain('**按需画图，宁少勿多。**');
  });

  // 2026-11-25 用户要求：每轮最多 4 张图，用户明确要更多才多画，没必要就不画。
  test('每轮出图张数上限：提示词与说明书标记同源 CanvasLayoutLimits.MaxWidgetsPerTurn', () => {
    const max = CanvasLayoutLimits.MaxWidgetsPerTurn;
    const plain = buildTurnCapabilityPrompt({ prompt: '讲解电商下单到支付的流程' });
    expect(plain).toContain(`**每轮最多 ${max} 张图**`);
    expect(plain).toContain('没必要就一张都不画');
    expect(plain).toContain('**只有用户明确要求更多张');
    expect(plain).not.toContain('一轮里可以也应该多次调用');
    expect(plain).toContain(`拆完全轮仍不超过 ${max} 张`);

    const brief = buildTurnCapabilityPrompt({ prompt: '讲解电商下单到支付的流程', widgetRenderDelegated: true });
    expect(brief).toContain(`\`${WidgetBriefMarker.MoreWidgets}: 是\``);
    expect(brief).toContain(`全轮仍不超过 ${max} 张`);
    expect(brief).toContain('**架构 / 分层 / 结构图尽可能不列连线**');

    const system = buildWidgetRenderSystemPrompt(null);
    expect(system).toContain('连线总数超过层数（分组数）的部分也不画');
    expect(system).not.toContain('（连线照画）');
  });

  test('说明书要求每节点一个短名称，解释性文字进讲解正文（2026-11-22 电商架构图现场）', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画个架构图', widgetRenderDelegated: true });
    expect(built).toContain('**每个节点只给一个短名称**');
    expect(built).toContain('写在你给用户的讲解正文里');
  });

  test('出图模型的「逐字一致」只管名称/数值/术语，注释可进 <title> 或省略', () => {
    const system = buildWidgetRenderSystemPrompt(null);
    expect(system).toContain('**节点名称、数值、单位、术语**与说明书逐字一致');
    expect(system).toContain('放进该节点的 `<title>` 或直接省略');
    expect(system).not.toContain('术语与原文逐字一致，不增删内容');
  });

  test('出图模型的 system prompt 常驻规范全文保留；技能按图型裁剪而不是整份注入', () => {
    const withoutGuide = buildWidgetRenderSystemPrompt(null);
    expect(withoutGuide).toContain('## 可视化设计规范');
    expect(withoutGuide).toContain('`widget_code` 用自包含 SVG 或 HTML');
    expect(withoutGuide).not.toContain('`visualization-guide` 技能是本规范的完整版');

    const guide = [
      '---', 'name: visualization-guide', '---', '', '# 完整规范正文', '',
      '## 三、架构 / 结构图（嵌套）', '架构章节正文', '',
      '## 八、通用（同常驻规范）', '通用章节正文', '',
      '## 九、装饰插画（art）', '插画章节正文', '',
    ].join('\n');

    const architecture = buildWidgetRenderSystemPrompt(guide, '画一个分层架构图');
    expect(architecture).toContain('## 本图型完整设计规范');
    expect(architecture).toContain('架构章节正文');
    expect(architecture).not.toContain('插画章节正文');
    expect(architecture).not.toContain('通用章节正文');
    expect(architecture).not.toContain('name: visualization-guide');

    const art = buildWidgetRenderSystemPrompt(guide, '画一张简洁的几何风格装饰插画');
    expect(art).toContain('插画章节正文');
    expect(art).not.toContain('架构章节正文');

    const plain = buildWidgetRenderSystemPrompt(guide, '');
    expect(plain).not.toContain('## 本图型完整设计规范');

    // 2026-12-03 P0：HTML 卡片（mockup / interactive）不注入任何 guide 章节 ——
    // 章节全是 SVG 版式公式（分层层带、泳道坐标、双轴刻度），注进去会把卡片画回成 SVG。
    for (const module of ['mockup', 'interactive']) {
      const html = buildWidgetRenderSystemPrompt(guide, `模块: ${module}\n图型：对比卡片`);
      expect(html).not.toContain('## 本图型完整设计规范');
      expect(html).not.toContain('架构章节正文');
      expect(html).not.toContain('插画章节正文');
      // HTML 规则本身仍在常驻段里。
      expect(html).toContain('### Mockup & Interactive 规范');
    }
  });
});

describe('widgetRenderNeedsThinking', () => {
  test('纯数据图关思考', () => {
    expect(widgetRenderNeedsThinking('24小时订单量趋势 画折线图')).toBe(false);
    expect(widgetRenderNeedsThinking('预算分配 环形图')).toBe(false);
  });
  test('结构图、混合图、认不出的图开思考', () => {
    expect(widgetRenderNeedsThinking('电商系统整体架构')).toBe(true);
    expect(widgetRenderNeedsThinking('订单状态流转图')).toBe(true);
    expect(widgetRenderNeedsThinking('流程中各环节耗时柱状图')).toBe(true);
    expect(widgetRenderNeedsThinking('随便画点什么')).toBe(true);
  });
  test('structure-off：纯架构 / 流程图关思考，状态机 / 时间线 / 混合图 / 认不出的图仍开', () => {
    expect(widgetRenderNeedsThinking('电商系统整体架构', 'structure-off')).toBe(false);
    expect(widgetRenderNeedsThinking('下单到支付流程图', 'structure-off')).toBe(false);
    expect(widgetRenderNeedsThinking('架构 + 流程', 'structure-off')).toBe(false);
    expect(widgetRenderNeedsThinking('订单状态流转图', 'structure-off')).toBe(true);
    expect(widgetRenderNeedsThinking('项目里程碑 timeline', 'structure-off')).toBe(true);
    expect(widgetRenderNeedsThinking('流程中各环节耗时柱状图', 'structure-off')).toBe(true);
    expect(widgetRenderNeedsThinking('随便画点什么', 'structure-off')).toBe(true);
  });
  test('default 策略与未传参数行为一致', () => {
    expect(widgetRenderNeedsThinking('电商系统整体架构', 'default')).toBe(true);
    expect(widgetRenderNeedsThinking('24小时订单量趋势 画折线图', 'default')).toBe(false);
  });

  // 2026-12-03 P0：HTML 卡片（mockup / interactive）没有连线要推，开思考只是把单张图
  // 从十几秒拖到上百秒。判的是说明书里的模块行，不是图型关键词 —— 步进器的图型写「流程图」。
  test('HTML 模块一律关思考，不论图型关键词', () => {
    expect(widgetRenderNeedsThinking('模块: mockup\n图型：资讯卡片列表')).toBe(false);
    expect(widgetRenderNeedsThinking('模块: interactive\n图型：流程图（循环流程）')).toBe(false);
    // 同样含「流程图」，但模块是 diagram 时照旧开思考。
    expect(widgetRenderNeedsThinking('模块: diagram\n图型：流程图（循环流程）')).toBe(true);
  });
});

describe('resolveWidgetThinkingPolicy', () => {
  test('只认 structure-off，其余（含拼错、空值）一律 default', () => {
    expect(resolveWidgetThinkingPolicy('structure-off')).toBe('structure-off');
    expect(resolveWidgetThinkingPolicy(' Structure-Off ')).toBe('structure-off');
    expect(resolveWidgetThinkingPolicy('structure_off')).toBe('default');
    expect(resolveWidgetThinkingPolicy('')).toBe('default');
    expect(resolveWidgetThinkingPolicy(undefined)).toBe('default');
  });
});



describe('Gantt brief and renderer contract', () => {
  test('brief carries task labels, dates, assumptions and all critical gates', () => {
    const prompt = buildTurnCapabilityPrompt({ prompt: '画六周甘特图', widgetRenderDelegated: true });
    expect(prompt).toContain('逐行写明阶段、起止时间、可见任务标签');
    expect(prompt).toContain('用户没给具体排期时注明建议方案');
    expect(prompt).toContain('不为填满图面增加交叠');
    expect(prompt).toContain('甘特图的明确关键卡点除外');
  });

  test('renderer role preserves Gantt labels and multiple critical gates', () => {
    const prompt = buildWidgetRenderSystemPromptFromGuidelines('GANTT RULES', '模块: diagram');
    expect(prompt).toContain('甘特图例外：保留全部明确的关键卡点、任务标签及里程碑');
    expect(prompt).toContain('不得移入 title 或省略');
  });
});
