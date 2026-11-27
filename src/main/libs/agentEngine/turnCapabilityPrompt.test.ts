import { describe, expect, test } from 'vitest';

import { CanvasLabelGeometry } from '../../../shared/canvas/constants';
import {
  buildTurnCapabilityPrompt,
  buildWidgetRenderSystemPrompt,
  resolveTurnCapabilities,
  resolveTurnSkillIds,
  resolveWidgetThinkingPolicy,
  TurnCapability,
  widgetRenderNeedsThinking,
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

  test('injects inline-widget trigger rules every turn, after skill discovery', () => {
    const noCapabilityPrompt = buildTurnCapabilityPrompt({ prompt: '你好' });
    expect(noCapabilityPrompt).toContain('## 对话内可视化');
    expect(noCapabilityPrompt).toContain('工具名是 `show_widget`');

    const prompt = buildTurnCapabilityPrompt({
      prompt: '画一个用户登录流程图，不要生成文件',
      skillCatalogSkillKeys: ['diagram-maker'],
      skillCatalogIndexPath: 'C:/Users/test/AppData/Roaming/NextWork/openclaw/generated/skill-catalog/INDEX.md',
    });
    expect(prompt).toContain('用户是否明确要求出图');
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

  test('design rules pin a fixed flowchart layout by formulas, without a worked example', () => {
    // 2026-11-12：抽象规则两轮实测仍被违反（错误框贴菱形、箭头指空白、通道压框边、
    // 标签写进形状），改成固定版式 + 公式。
    // 2026-11-13：删掉 40 行完整 SVG 示例 —— 它占提示词 35%，且模型会照抄示例的
    // 具体坐标（x=40 / W=200 / viewBox 520×676）而不是套公式，实测反而更不稳定。
    const prompt = buildTurnCapabilityPrompt({ prompt: '画一个用户登录流程图' });
    expect(prompt).toContain('**流程图版式（有判定分支 / 回退时必须照做，不要自己设计布局）**');
    expect(prompt).toContain('**一律放右侧一列，禁止放左边**');
    expect(prompt).toContain('`40 + W + 40 + E + 30 + 16×(k−1)`');
    expect(prompt).toContain('**标签绝不写进任何节点/菱形内部**');
    // 示例已删，不该再出现具体登录流程的坐标。
    expect(prompt).not.toContain('viewBox="0 0 520 676"');
    expect(prompt).not.toContain('<path d="M440 512H486V138H240"/>');
    expect(prompt).not.toContain('```svg');
    // 2026-11-12：窄 viewBox + width=100% 会被放大约 2 倍，必须声明只缩不放。
    expect(prompt).toContain('**只缩不放**');
    expect(prompt).not.toContain('节点看起来更大更清楚');
    expect(prompt).toContain('**SVG 属性里不能写 `var()`**');
    expect(prompt).toContain('**没有长度为 0 的线**');
    expect(prompt).toContain('连线 1px 描边');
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
    // 2026-11-16：连线/箭头改用 --muted（#6e6960），禁止 --border-strong（浅灰看不清）。
    const prompt = buildTurnCapabilityPrompt({ prompt: '画一个订单状态机' });
    expect(prompt).toContain('**连线组必须原样写成** `<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">`');
    expect(prompt).toContain('**`fill:none`、`stroke` 颜色、`marker-end` 三项缺一不可**');
    expect(prompt).toContain('连线 `stroke` 和箭头 marker 的 `fill` 都用 `--muted`');
    expect(prompt).toContain('禁止用 `--border-strong`（浅灰 #d6d0c5）或 `--border`');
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
    expect(built).toContain('10–20%');
    expect(built).toContain('4–6px');
    expect(built).toContain('汇流横线');
    // 「不用渐变」只禁 SVG 特效，不禁逐柱实色深浅。
    expect(built).toContain('逐柱填不同实色');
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
    expect(built).toContain('**段内不要再写 `<title>`**');
    expect(built).not.toContain('Q1 1.2亿 14.1%');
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
  test('分层架构紧凑版式与箭头 marker 模板，与通用规则不冲突', () => {
    const built = buildTurnCapabilityPrompt({ prompt: '画一个电商交易链路整体架构图' });
    expect(built).toContain('**分层架构紧凑版式');
    expect(built).toContain('**层名写在层带左侧，不在顶部单占一行**');
    expect(built).toContain('**整图高 H = 层数 × 104 + 20**');
    // 同级层带不算嵌套，「最多 3 层」只管嵌套深度。
    expect(built).toContain('同级层带，不算嵌套');
    // 与通用规则对齐：节点间距 60、单行节点高 44。
    expect(built).toContain('上下两层节点间距正好 60');
    expect(built).toContain('相邻节点垂直间距固定 **60**');
    // 层标签「左上角」规则对分层架构有明确例外，不再两处打架。
    expect(built).toContain('分层架构层带例外');
    // 箭头模板：refX 对准三角尖、终点不留空，核对清单同步。
    expect(built).toContain('refX="10" refY="5"');
    expect(built).toContain('不要为箭头预留空隙');
    expect(built).toContain('没有为箭头留空');
    expect(built).toContain('**不画斜线和曲线**');
    expect(built).not.toContain('context-stroke');
  });
});

// 2026-11-18 触发机制改版（方案 B，全部交给模型）：不再用客户端规则判「明确要图」，
// 每轮注入同一段两步判断 —— ① 用户明确要图 → 必须画；② 没明确要图 → 回看最近两轮
// 对话，判断画图是否比纯文字更有用。
describe('对话内可视化触发判定', () => {
  test.each([
    '画一个用户登录流程图',
    '给我讲清楚 Transformer 的 Attention',
    '你好',
    '那 B 方案呢',
  ])('每轮注入同一段两步判断，与请求内容无关：%s', (prompt) => {
    const built = buildTurnCapabilityPrompt({ prompt });
    // ① 明确要图 → 必须画，并说明哪些不算明确要图。
    expect(built).toContain('用户是否明确要求出图');
    expect(built).toContain('**必须**在当前对话里调用 `show_widget` 出图');
    expect(built).toContain('只是问画法或概念');
    expect(built).toContain('走图片生成或文件交付，也不算');
    // ② 没明确要图 → 回看两轮，有用才画。
    expect(built).toContain('用户没有明确要求时，由你判断');
    expect(built).toContain('先回顾最近两轮对话');
    expect(built).toContain('不要为画而画');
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
    expect(built).toContain('**一张图不够，要按节画。**');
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

