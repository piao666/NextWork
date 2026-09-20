/**
 * 样式调试专用假会话（dev-only）。
 *
 * 目的：调对话 UI 样式时不必去真实会话里凑状态 —— 一份假数据把
 * 报错、文件增删、折叠组、媒体生成、计划确认、压缩分隔线等分支
 * 一次铺满，且走的是真实渲染链路（CoworkSessionDetail → AssistantTurnBlock）。
 *
 * 生产构建下 STYLE_DEBUG_SUPPORTED 恒为 false，本模块不会被激活。
 */

import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
} from '../../../common/coworkSystemMessages';
import {
  ASK_USER_QUESTION_TOOL_NAME,
  CoworkActivityStage,
  type CoworkActivityTimelineEntry,
} from '../../../shared/cowork/constants';
import { type CoworkGoal,CoworkGoalStatus } from '../../../shared/cowork/goal';
import type { Artifact } from '../../types/artifact';
import {
  type CoworkMessage,
  type CoworkMessageMetadata,
  type CoworkPermissionRequest,
  type CoworkSession,
  CoworkSessionStatusValue,
  type SubagentSessionSummary,
} from '../../types/cowork';

export const STYLE_DEBUG_SESSION_ID = 'style-debug-session';
export const STYLE_DEBUG_STORAGE_KEY = 'cowork.styleDebugSession';
/** 生产构建里恒 false —— 悬浮按钮与数据注入都以此为准。 */
export const STYLE_DEBUG_SUPPORTED = import.meta.env.DEV;

export const StyleDebugBottomState = {
  Generating: 'generating',
  Executing: 'executing',
  EnginePreparing: 'enginePreparing',
  Completed: 'completed',
  Error: 'error',
} as const;
export type StyleDebugBottomState =
  (typeof StyleDebugBottomState)[keyof typeof StyleDebugBottomState];

export interface StyleDebugPayload {
  session: CoworkSession;
  artifacts: Artifact[];
  isStreaming: boolean;
  enginePreparing: boolean;
  activityTimeline: CoworkActivityTimelineEntry[];
  subagents: SubagentSessionSummary[];
  completedGoal: CoworkGoal | null;
}

export const isStyleDebugSessionId = (sessionId: string | undefined | null): boolean =>
  sessionId === STYLE_DEBUG_SESSION_ID;

// ── 消息构造 helper ──────────────────────────────────────────────────────────

const BASE_TS = new Date('2026-09-20T15:00:00').getTime();
const at = (minute: number): number => BASE_TS + minute * 60_000;
/** 相对「此刻」的时间：底部时间线的耗时栏读的是它与 now 的差，锚死基准会漂成 1h+。 */
const ago = (msAgo: number): number => Date.now() - msAgo;

const userMessage = (id: string, content: string, minute: number): CoworkMessage => ({
  id,
  type: 'user',
  content,
  timestamp: at(minute),
});

const assistantMessage = (
  id: string,
  content: string,
  minute: number,
  metadata: CoworkMessageMetadata = {},
): CoworkMessage => ({
  id,
  type: 'assistant',
  content,
  timestamp: at(minute),
  metadata,
});

/** tool_use 与 tool_result 靠 metadata.toolUseId 配对（见 messageDisplayUtils 的 buildDisplayItems）。 */
const toolUseMessage = (
  id: string,
  toolName: string,
  toolInput: Record<string, unknown>,
  minute: number,
): CoworkMessage => ({
  id,
  type: 'tool_use',
  content: '',
  timestamp: at(minute),
  metadata: { toolName, toolInput, toolUseId: id },
});

const toolResultMessage = (
  id: string,
  toolUseId: string,
  content: string,
  minute: number,
  metadata: CoworkMessageMetadata = {},
): CoworkMessage => ({
  id,
  type: 'tool_result',
  content,
  timestamp: at(minute),
  metadata: { toolUseId, toolResult: content, ...metadata },
});

// ── 假内容素材 ───────────────────────────────────────────────────────────────

const MOONCAKE_SCRIPT = `"""中秋月饼品牌提案 PDF 生成器。

用法：python3 gen_mooncake_pdf.py --out 提案.pdf
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table

BRAND_GREEN = colors.HexColor("#06BC64")
INK = colors.HexColor("#24292F")


@dataclass(frozen=True)
class Section:
    title: str
    body: str
    emphasis: bool = False


def register_cjk_font(font_path: str) -> str:
    pdfmetrics.registerFont(TTFont("BrandCJK", font_path))
    return "BrandCJK"


def build_sections() -> list[Section]:
    return [
        Section("品牌定位", "新中式礼盒，主打「低糖 + 手作」的都市送礼场景。", True),
        Section("口味矩阵", "流心奶黄 / 黑芝麻麻薯 / 陈皮豆沙 / 桂花乌龙。"),
        Section("定价策略", "主推 168 元六枚装，礼盒装 298 元。"),
    ]


def render(sections: list[Section], font_name: str, out_path: str) -> None:
    doc = SimpleDocTemplate(out_path, pagesize=A4, title="中秋月饼品牌提案")
    story = []
    for section in sections:
        style = "Heading2" if section.emphasis else "BodyText"
        story.append(Paragraph(section.title, doc.styles[style]))
        story.append(Paragraph(section.body, doc.styles["BodyText"]))
    doc.build(story)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="提案.pdf")
    parser.add_argument("--font", default="./fonts/SourceHanSans.ttf")
    args = parser.parse_args()
    render(build_sections(), register_cjk_font(args.font), args.out)


if __name__ == "__main__":
    main()
`;

const SCRIPT_TRACEBACK = `Traceback (most recent call last):
  File "/Users/dev/projects/mooncake/gen_mooncake_pdf.py", line 62, in <module>
    main()
  File "/Users/dev/projects/mooncake/gen_mooncake_pdf.py", line 58, in main
    render(build_sections(), register_cjk_font(args.font), args.out)
  File "/Users/dev/projects/mooncake/gen_mooncake_pdf.py", line 36, in register_cjk_font
    pdfmetrics.registerFont(TTFont("BrandCJK", font_path))
  File "/opt/homebrew/lib/python3.11/site-packages/reportlab/pdfbase/ttfonts.py", line 400, in __init__
    self.fontName = ...
reportlab.pdfbase.ttfonts.TTFError: Not a TrueType font: ./fonts/SourceHanSans.ttf`;

const DIRECTORY_LISTING = `total 96
drwxr-xr-x   8 dev  staff    256  9 20 15:02 .
drwxr-xr-x  14 dev  staff    448  9 20 14:48 ..
-rw-r--r--   1 dev  staff   4128  9 20 15:01 竞品分析.md
-rw-r--r--   1 dev  staff  12480  9 20 15:02 gen_mooncake_pdf.py
drwxr-xr-x   3 dev  staff     96  9 20 15:02 fonts
drwxr-xr-x   5 dev  staff    160  9 20 15:02 assets
-rw-r--r--   1 dev  staff   2048  9 20 15:02 提案.md`;

const COMPETITOR_ANALYSIS = `# 竞品分析（节选）

| 品牌 | 主打卖点 | 价格带 | 包装 |
| --- | --- | --- | --- |
| A 品牌 | 低糖流心 | 158-268 | 双层抽屉盒 |
| B 品牌 | 非遗联名 | 298-598 | 漆器礼盒 |
| C 品牌 | 手作现烤 | 98-168 | 牛皮纸袋 |

结论：168 元六枚装 + 新中式视觉是当前空位。`;

/** 读到的种子数据文件全文（1060 行 / 约 59KB）。
 *
 *  用途是覆盖 tool_result 的「大段输出」摘要分支：超过 16KB
 *  （TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS）后只留前 4KB 预览，
 *  组头显示尺寸标签。（tool_result 走不到 CodeBlock 的 >1000 行 fallback，
 *  那条分支只对助手消息里的围栏代码块生效，这里够不着。） */
const LONG_CODE_BLOCK = Array.from(
  { length: 1060 },
  (_, index) => `const row${index} = { id: ${index}, name: '月饼口味 ${index}', stock: ${index % 97} };`,
).join('\n');

const PLAN_TEXT = `1. 定稿品牌定位与口味矩阵（已确认：低糖手作 + 新中式礼盒）
2. 生成 6 组主视觉草图，选定 2 组做延展
3. 输出 PDF 提案（含定价策略与渠道建议）
4. 补齐电商详情页文案与合规标注
5. 交付物：提案.pdf、kv-*.png、详情页文案.md`;

// ── 假会话消息 ───────────────────────────────────────────────────────────────

function buildStyleDebugMessages(): CoworkMessage[] {
  return [
    // ── 第 1 轮：普通问答成功态（思考块 + 读文件 + 富 markdown 回复）──────────
    userMessage('sd-u1', '帮我做一份中秋月饼的品牌方案，最后要输出一份 PDF 提案。先看下现有的竞品分析。', 0),
    assistantMessage('sd-a1-think', '先确认工作目录里有没有现成的调研材料，再决定方案的组织方式。', 0, {
      isThinking: true,
      isStreaming: false,
    }),
    toolUseMessage('sd-t1', 'Read', { file_path: '/Users/dev/projects/mooncake/竞品分析.md' }, 1),
    toolResultMessage('sd-r1', 'sd-t1', COMPETITOR_ANALYSIS, 1),
    assistantMessage(
      'sd-a1',
      `## 品牌方案框架

已经看过 **竞品分析.md**，当前空位很清晰：\`168 元\` 六枚装 + 新中式视觉。

### 三个抓手
1. **低糖手作** —— 对标 A 品牌的健康诉求，但用「现烤 + 冷藏短保」拉开差异
2. **口味矩阵** —— 流心奶黄做引流款，陈皮豆沙做复购款
3. **礼盒即内容** —— 抽屉式礼盒内页印非遗纹样，送礼时自带话题

### 定价对比

| 档位 | 我方 | 主要竞品 | 差异点 |
| --- | --- | --- | --- |
| 引流款 | 98 | 98 | 同价但低糖 |
| 主推款 | 168 | 158 | 多两枚 + 手作背书 |
| 礼盒款 | 298 | 298 | 漆器工艺 |

> 下一步要不要直接把 PDF 生成脚本写出来？我可以顺手把字号和字体配置一起定好。

参考：[中秋礼盒设计趋势](https://example.com/mooncake-trends)`,
      2,
      { isFinal: true, model: 'deepseek-v4.1', usage: { inputTokens: 4210, outputTokens: 866 } },
    ),

    // ── 第 2 轮：文件增删（表格 diff + 围栏 diff 两条渲染路径）───────────────
    userMessage('sd-u2', '写出来吧，然后把标题字号调大一点，正文行距也放宽。', 4),
    toolUseMessage(
      'sd-t2',
      'Write',
      { file_path: '/Users/dev/projects/mooncake/gen_mooncake_pdf.py', content: MOONCAKE_SCRIPT },
      5,
    ),
    toolResultMessage('sd-r2', 'sd-t2', 'File created successfully at gen_mooncake_pdf.py (12480 bytes)', 5),
    toolUseMessage(
      'sd-t3',
      'Edit',
      {
        file_path: '/Users/dev/projects/mooncake/gen_mooncake_pdf.py',
        old_string: `    doc = SimpleDocTemplate(out_path, pagesize=A4, title="中秋月饼品牌提案")
    story = []
    for section in sections:
        style = "Heading2" if section.emphasis else "BodyText"
        story.append(Paragraph(section.title, doc.styles[style]))
        story.append(Paragraph(section.body, doc.styles["BodyText"]))
    doc.build(story)`,
        new_string: `    doc = SimpleDocTemplate(
        out_path,
        pagesize=A4,
        title="中秋月饼品牌提案",
        leftMargin=22 * mm,
        rightMargin=22 * mm,
        topMargin=26 * mm,
        bottomMargin=24 * mm,
    )
    story = [Spacer(1, 6 * mm)]
    for section in sections:
        title_style = doc.styles["Heading2"].clone("BrandHeading")
        title_style.fontName = font_name
        title_style.fontSize = 20
        title_style.leading = 30
        title_style.textColor = BRAND_GREEN
        body_style = doc.styles["BodyText"].clone("BrandBody")
        body_style.fontName = font_name
        body_style.fontSize = 12
        body_style.leading = 22
        body_style.textColor = INK
        story.append(Paragraph(section.title, title_style))
        story.append(Spacer(1, 2 * mm))
        story.append(Paragraph(section.body, body_style))
        story.append(Spacer(1, 8 * mm))
    doc.build(story)`,
      },
      6,
    ),
    toolResultMessage('sd-r3', 'sd-t3', 'Applied 1 edit to gen_mooncake_pdf.py', 6),
    assistantMessage(
      'sd-a2',
      `脚本已经落好，标题字号 \`20pt\`、正文 \`12pt/22pt\` 行距，配色沿用品牌绿的 \`#06BC64\`。

模板部分的核心改动长这样：

\`\`\`diff
-    doc = SimpleDocTemplate(out_path, pagesize=A4)
-    story = []
-    for section in sections:
-        style = "Heading2" if section.emphasis else "BodyText"
-        story.append(Paragraph(section.title, doc.styles[style]))
+    doc = SimpleDocTemplate(out_path, pagesize=A4, leftMargin=22 * mm, topMargin=26 * mm)
+    story = [Spacer(1, 6 * mm)]
+    for section in sections:
+        title_style = doc.styles["Heading2"].clone("BrandHeading")
+        title_style.fontSize = 20
+        title_style.textColor = BRAND_GREEN
+        story.append(Paragraph(section.title, title_style))
+        story.append(Spacer(1, 8 * mm))
     doc.build(story)
\`\`\`

要不要我直接跑一次生成 PDF？`,
      7,
      { isFinal: true },
    ),

    // ── 第 3 轮：报错态（工具失败 + 错误详情）────────────────────────────────
    userMessage('sd-u3', '跑一下看看。', 9),
    toolUseMessage(
      'sd-t4',
      'Bash',
      { command: 'cd /Users/dev/projects/mooncake && python3 gen_mooncake_pdf.py --out 提案.pdf' },
      10,
    ),
    toolResultMessage('sd-r4', 'sd-t4', SCRIPT_TRACEBACK, 10, {
      isError: true,
      error: 'reportlab.pdfbase.ttfonts.TTFError: Not a TrueType font: ./fonts/SourceHanSans.ttf',
    }),
    assistantMessage(
      'sd-a3',
      `跑失败了，卡在字体注册这一步 —— \`fonts/SourceHanSans.ttf\` 不是有效的 TrueType 文件，多半是下载中断留下的半截文件。

**两个修法**：
1. 重新下载完整字体（推荐，源文件大约 10MB）
2. 临时改用系统字体跳过注册：把 \`register_cjk_font(...)\` 换成返回 \`"Helvetica"\`，中文会缺字但能先验证排版

我先按方案 2 改，你确认视觉没问题再换真字体？`,
      11,
      { isFinal: true },
    ),

    // ── 第 4 轮：多工具长链（折叠组）+ todo + 子代理 ─────────────────────────
    userMessage('sd-u4', '先按方案 2 走，顺便把配图目录也检查一遍。', 13),
    toolUseMessage(
      'sd-t5',
      'TodoWrite',
      {
        todos: [
          { content: '改用系统字体跑通 PDF', status: 'in_progress' },
          { content: '生成主视觉草图', status: 'pending' },
          { content: '检查 assets 目录素材完整性', status: 'pending' },
        ],
      },
      14,
    ),
    toolResultMessage('sd-r5', 'sd-t5', 'Todos have been modified successfully.', 14),
    toolUseMessage('sd-t6', 'Bash', { command: 'ls -la /Users/dev/projects/mooncake' }, 15),
    toolResultMessage('sd-r6', 'sd-t6', DIRECTORY_LISTING, 15),
    // 大段输出（59 KB）→ tool_result 的摘要预览分支，与相邻的短输出形成对照。
    toolUseMessage('sd-t6-read', 'Read', { file_path: '/Users/dev/projects/mooncake/data/seed.ts' }, 15.5),
    toolResultMessage('sd-r6-read', 'sd-t6-read', LONG_CODE_BLOCK, 15.5),
    toolUseMessage(
      'sd-t7',
      'SessionsSpawn',
      { task: '核对 assets 目录下所有素材的尺寸与命名规范' },
      16,
    ),
    toolResultMessage('sd-r7', 'sd-t7', 'Subagent session spawned: sd-subagent-assets', 16),
    assistantMessage(
      'sd-a4',
      `已切到系统字体并跑通，PDF 正常生成。素材核对交给子代理在后台做了。

- [x] 改用系统字体跑通 PDF
- [ ] 生成主视觉草图
- [ ] 检查 assets 目录素材完整性`,
      17,
      { isFinal: true },
    ),

    // ── 第 5 轮：媒体生成 + 产物卡片 ─────────────────────────────────────────
    userMessage('sd-u5', '生成一张月饼主视觉，竖版，留出礼盒摆放的位置。', 19),
    toolUseMessage(
      'sd-t8',
      'nextwork_image_generate',
      { model: 'g-image-2', prompt: '新中式月饼主视觉，竖版，中央留白摆放漆器礼盒，暖色调' },
      20,
    ),
    toolResultMessage('sd-r8', 'sd-t8', '生成完成，已写入 assets/kv-mooncake.png（1024x1536）', 22),
    assistantMessage(
      'sd-a5',
      `主视觉出好了，放在 \`assets/kv-mooncake.png\`。构图按你的要求留了礼盒位，左上角预留了标题区。

需要我再出一版冷色调的做 A/B 对比吗？`,
      23,
      { isFinal: true },
    ),

    // ── 第 6 轮：计划确认 + 压缩分隔线 + 流式收尾 ────────────────────────────
    {
      id: 'sd-sys-compact',
      type: 'system',
      content: '上下文已压缩',
      timestamp: at(25),
      metadata: {
        kind: CoworkSystemMessageKind.ContextCompaction,
        mode: ContextCompactionMode.Auto,
        status: ContextCompactionStatus.Completed,
      },
    },
    userMessage('sd-u6', '把剩下的收尾工作整理成一个计划给我确认。', 26),
    assistantMessage(
      'sd-a6',
      `后面的活儿我用计划模式列一下，你确认后我再执行。

\`\`\`proposed_plan
${PLAN_TEXT}
\`\`\``,
      27,
      { isCommentary: true, isFinal: true },
    ),
    userMessage('sd-u7', '顺便把详情页文案也带上，我要一起看。', 28),
    assistantMessage(
      'sd-a7',
      '好，我把详情页文案的口径也接进计划里，稍等 ——',
      29,
      { isStreaming: true, isFinal: false },
    ),
  ];
}

/**
 * 「对话报错」档追加的尾巴：一条用户重试诉求 + 一条模型级错误消息。
 *
 * 错误消息按真实转录的形态来：**system 类型、content 为空、错误全在 metadata**
 * （content 为空 + metadata.error 正是 AssistantTurnBlock 判定「这是错误」的条件），
 * 于是转录里渲染成带警示图标的卡片 + 技术详情折叠。
 *
 * 输入框上方的错误条同样是真链路：CoworkSessionDetail 用 resolveActiveCoworkError
 * 从转录尾部倒扫，resolveFriendlyCoworkErrorText 再按 error/errorDetail 分类出
 * 友好主文案（这里 429 命中 RateLimit）并拼出一行技术摘要。
 */
function buildStyleDebugErrorTail(): CoworkMessage[] {
  return [
    userMessage('sd-u8', '那就按计划往下走吧，先把详情页文案补上。', 30),
    {
      id: 'sd-sys-error',
      type: 'system',
      content: '',
      timestamp: at(31),
      metadata: {
        isError: true,
        error: '429 Too Many Requests: rate limit exceeded for model deepseek-v4.1 (retry after 12s)',
        errorDetail: {
          rawErrorMessage: 'RateLimitError: 429 Too Many Requests',
          provider: 'nextwork',
          model: 'deepseek-v4.1',
          httpCode: '429',
          providerErrorType: 'rate_limit_error',
          providerErrorMessagePreview: 'Rate limit exceeded: 60 requests per minute, retry after 12s.',
          rawErrorPreview: 'HTTP 429 {"error":{"type":"rate_limit_error","message":"rate limit exceeded"}}',
        },
      },
    },
  ];
}

function buildStyleDebugArtifacts(): Artifact[] {
  return [
    {
      id: 'sd-artifact-png',
      messageId: 'sd-a5',
      sessionId: STYLE_DEBUG_SESSION_ID,
      type: 'image',
      title: 'kv-mooncake.png',
      content: '',
      fileName: 'kv-mooncake.png',
      filePath: '/Users/dev/projects/mooncake/assets/kv-mooncake.png',
      url: 'data:image/svg+xml;utf8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22320%22 height=%22480%22%3E%3Crect width=%22320%22 height=%22480%22 fill=%22%2306BC64%22 opacity=%220.18%22/%3E%3Ctext x=%22160%22 y=%22240%22 font-size=%2220%22 text-anchor=%22middle%22 fill=%22%2324292f%22%3Ekv-mooncake%3C/text%3E%3C/svg%3E',
      createdAt: at(22),
    },
    {
      id: 'sd-artifact-md',
      messageId: 'sd-a6',
      sessionId: STYLE_DEBUG_SESSION_ID,
      type: 'markdown',
      title: '提案.md',
      content: `# 中秋月饼品牌提案\n\n- 品牌定位：新中式礼盒\n- 主推规格：六枚装 168 元\n- 交付物：提案.pdf\n`,
      language: 'markdown',
      fileName: '提案.md',
      filePath: '/Users/dev/projects/mooncake/提案.md',
      createdAt: at(27),
    },
  ];
}

function buildStyleDebugSubagents(): SubagentSessionSummary[] {
  return [
    {
      // id 必须等于那条 tool_use 的 id —— getToolGroupSubagents 用它反查。
      id: 'sd-t7',
      agentId: null,
      task: '核对 assets 目录下所有素材的尺寸与命名规范',
      label: '素材核对',
      sessionKey: 'sd-subagent-assets',
      childCoworkSessionId: 'sd-child-assets',
      parentSessionId: STYLE_DEBUG_SESSION_ID,
      // 刻意不给 running：RuntimeActivityTimeline 的子代理提示优先级高于阶段文案，
      // running 会把「执行中」档底部的阶段文案整个盖掉（实机穿帮过）。
      status: 'done',
      createdAt: at(16),
      endedAt: at(19),
    },
  ];
}

function buildStyleDebugActivityTimeline(): CoworkActivityTimelineEntry[] {
  // 阶段跨度锚在「此刻」而不是固定基准：底部时间线的耗时栏取 now - 当前阶段
  // 的时间戳，锚死基准会让耗时时长随真实时钟一路漂到 1h+（实机穿帮过）。
  const steps: Array<[CoworkActivityTimelineEntry['stage'], number]> = [
    [CoworkActivityStage.PreparingRequest, 62_000],
    [CoworkActivityStage.ConnectingService, 54_000],
    [CoworkActivityStage.PreparingSession, 46_000],
    [CoworkActivityStage.BuildingContext, 38_000],
    [CoworkActivityStage.SendingRequest, 30_000],
    [CoworkActivityStage.WaitingForModel, 22_000],
    [CoworkActivityStage.Thinking, 3_000],
  ];
  return steps.map(([stage, msAgo]) => ({
    sessionId: STYLE_DEBUG_SESSION_ID,
    stage,
    timestamp: ago(msAgo),
  }));
}

function buildStyleDebugGoal(): CoworkGoal {
  return {
    id: 'sd-goal',
    objective: '完成中秋月饼品牌方案并输出 PDF 提案',
    status: CoworkGoalStatus.Complete,
    createdAt: at(0),
    updatedAt: at(29),
    tokensUsed: 18240,
    completedAt: at(29),
  };
}

export function buildStyleDebugPayload(bottomState: StyleDebugBottomState): StyleDebugPayload {
  const isError = bottomState === StyleDebugBottomState.Error;
  const messages = isError
    ? [...buildStyleDebugMessages(), ...buildStyleDebugErrorTail()]
    : buildStyleDebugMessages();
  const isExecuting = bottomState === StyleDebugBottomState.Executing;
  return {
    session: {
      id: STYLE_DEBUG_SESSION_ID,
      title: '样式调试会话',
      claudeSessionId: null,
      scheduledTaskId: null,
      // 会话状态跟着档位走：报错档停在 error，已完成档 completed，其余运行中。
      status: isError
        ? CoworkSessionStatusValue.Error
        : bottomState === StyleDebugBottomState.Completed
          ? CoworkSessionStatusValue.Completed
          : CoworkSessionStatusValue.Running,
      pinned: false,
      cwd: '/Users/dev/projects/mooncake',
      systemPrompt: '',
      modelOverride: '',
      executionMode: 'auto',
      activeSkillIds: [],
      // 空 agentId → headerAgent 落到「企业AI工作台」+ 主头像（见 CoworkSessionDetail 的 assistantHeaderAgent）。
      agentId: '',
      messages,
      // offset 0 + totalMessages 对齐 = 已被判定为「已加载完整历史」，
      // 滚动加载与导出都不会去打真实后端（见 loadMoreMessages 的 offset > 0 前置条件）。
      messagesOffset: 0,
      totalMessages: messages.length,
      createdAt: at(0),
      updatedAt: at(isError ? 31 : 29),
    },
    artifacts: buildStyleDebugArtifacts(),
    isStreaming: !isError && bottomState !== StyleDebugBottomState.Completed,
    enginePreparing: bottomState === StyleDebugBottomState.EnginePreparing,
    activityTimeline: isExecuting ? buildStyleDebugActivityTimeline() : [],
    subagents: buildStyleDebugSubagents(),
    completedGoal: bottomState === StyleDebugBottomState.Completed ? buildStyleDebugGoal() : null,
  };
}

// ── 确认弹窗（CoworkQuestionWizard）的假请求 ────────────────────────────────
//
// 「需要用户确认」的提问与假会话是两个独立的调试对象：假会话喂的是转录，
// 这份喂的是 CoworkSessionDetail 里那张内联提问卡片（它自己读 store，
// 不再经 App 的浮层）。合成同一个开关是因为调样式时它们总是一起用 ——
// 卡片跟在假会话末尾，边看边改。
//
// 形态与字段对齐真实生产者：
//   - 引擎侧 `ask_user_question` 工具：question / header / options(2-4) / multiSelect
//     （openclaw-extensions/ask-user-question/index.ts 的 QuestionSchema）
//   - 主进程内部提问：main.ts 的视频生成确认额外带 title / subtitle（当前模型）
//   - main 侧透传的扩展字段：isOther / isSecret / secretStore

const STYLE_DEBUG_PERMISSION_REQUEST_ID_PREFIX = 'style-debug-permission:';

export const StyleDebugPermissionKind = {
  ModelConfirm: 'modelConfirm',
  ModelPicker: 'modelPicker',
  CostConfirm: 'costConfirm',
  MultiStep: 'multiStep',
  MultiSelect: 'multiSelect',
  FreeText: 'freeText',
  Secret: 'secret',
} as const;
export type StyleDebugPermissionKind =
  (typeof StyleDebugPermissionKind)[keyof typeof StyleDebugPermissionKind];

export interface StyleDebugPermissionEntry {
  kind: StyleDebugPermissionKind;
  label: string;
  /** 悬浮条上的 title，说明这份假数据在演示什么。 */
  hint: string;
}

export const STYLE_DEBUG_PERMISSION_ENTRIES: StyleDebugPermissionEntry[] = [
  {
    kind: StyleDebugPermissionKind.ModelConfirm,
    label: '生成确认',
    hint: '带 title + 当前模型 subtitle（视频生成那处的形态）',
  },
  {
    kind: StyleDebugPermissionKind.ModelPicker,
    label: '选模型',
    hint: 'header 药丸 + 带积分的选项',
  },
  {
    kind: StyleDebugPermissionKind.CostConfirm,
    label: '积分确认',
    hint: '消耗前确认，选项带说明',
  },
  {
    kind: StyleDebugPermissionKind.MultiStep,
    label: '分步问答',
    hint: '3 个问题 → 右上角 n / N 步进 + 跳过',
  },
  {
    kind: StyleDebugPermissionKind.MultiSelect,
    label: '多选',
    hint: 'multiSelect → 选中翻主色打勾 + 可多选提示',
  },
  {
    kind: StyleDebugPermissionKind.FreeText,
    label: '纯文本回答',
    hint: '无选项 → 直接输入',
  },
  {
    kind: StyleDebugPermissionKind.Secret,
    label: '敏感信息',
    hint: '密码输入 + 安全存储域',
  },
];

export const isStyleDebugPermissionRequestId = (requestId: string | undefined | null): boolean =>
  typeof requestId === 'string' && requestId.startsWith(STYLE_DEBUG_PERMISSION_REQUEST_ID_PREFIX);

type RawQuestion = Record<string, unknown>;

/**
 * 每种形态的问题数组。文案照真实场景写（生图 / 生皮肤 / 视频生成），
 * 这样调样式时看到的换行、长标题、选项说明长度都接近真实。
 */
const PERMISSION_QUESTION_SETS: Record<StyleDebugPermissionKind, RawQuestion[]> = {
  // 视频生成前的确认：title / subtitle 是 main.ts 内部提问才有的字段。
  [StyleDebugPermissionKind.ModelConfirm]: [
    {
      question: [
        '请确认当前描述无误，提交后将无法取消。',
        '视频生成任务耗时较长，请耐心等待。',
        '',
        '生成后请妥善保存视频',
        '~~（链接有时效性，请尽快下载）~~',
      ].join('\n'),
      title: '确认生成视频？',
      subtitle: '当前模型：banana-2',
      options: [
        { label: '确认生成', description: '开始视频生成任务' },
        { label: '取消', description: '暂不生成' },
      ],
    },
  ],

  // 引擎侧 LLM 主动问「用哪个模型」的形态。
  [StyleDebugPermissionKind.ModelPicker]: [
    {
      question: '用哪个模型生成这张主视觉？',
      header: '图片模型',
      options: [
        { label: 'g-image-2', description: '≈30 积分/次 · 默认' },
        { label: 'banana-2', description: '≈49 积分/次 · 6 折' },
        { label: 'banana-pro', description: '≈94 积分/次 · 高保真，出图更慢' },
      ],
    },
  ],

  [StyleDebugPermissionKind.CostConfirm]: [
    {
      question: '本次要出 4 张竖版主视觉，预计消耗 120 积分，确认继续？',
      header: '积分确认',
      options: [
        { label: '继续生成', description: '消耗 120 积分，出图后不可退回' },
        { label: '取消', description: '不消耗积分' },
      ],
    },
  ],

  // 多问题：Wizard 会切成进度条 + 上一步/下一步。
  [StyleDebugPermissionKind.MultiStep]: [
    {
      question: '主视觉要什么尺寸？',
      header: '尺寸',
      options: [
        { label: '1024x1536 竖版', description: '适合移动端详情页' },
        { label: '1536x1024 横版', description: '适合 PC 端 Banner' },
      ],
    },
    {
      question: '沿用哪套风格？',
      header: '风格',
      options: [
        { label: '新中式', description: '漆器质感 + 暖色调' },
        { label: '极简留白', description: '冷色调，突出礼盒摆放位' },
        { label: '国潮插画', description: '手绘线条 + 高饱和撞色' },
      ],
    },
    {
      question: '交付成什么格式？',
      header: '交付',
      options: [
        { label: 'PNG 单图', description: '每个尺寸一张' },
        { label: '皮肤包', description: '直接打包成可安装的皮肤' },
      ],
    },
  ],

  [StyleDebugPermissionKind.MultiSelect]: [
    {
      question: '这套主视觉要一并交付哪些尺寸？',
      header: '交付尺寸',
      multiSelect: true,
      options: [
        { label: '1024x1536 竖版', description: '详情页主图' },
        { label: '1536x1024 横版', description: 'PC Banner' },
        { label: '800x800 方版', description: '商品列表缩略图' },
        { label: '不限尺寸', description: '原图直出，自行裁切' },
      ],
    },
  ],

  [StyleDebugPermissionKind.FreeText]: [
    {
      question: '描述一下你想要的画面（越具体越好）',
      header: '画面描述',
      options: [],
      // 显式关掉「其他」：无选项时本来就只有一个输入框，不需要「其他」那一栏。
      isOther: false,
    },
  ],

  [StyleDebugPermissionKind.Secret]: [
    {
      question: '发布皮肤到市场需要你的开放平台 API Key',
      header: '密钥',
      options: [],
      isSecret: true,
      isOther: false,
      secretStore: {
        name: 'nextwork-skin-market',
        reason: '校验发布账号的配额与权限',
        allowedHosts: ['api.nextwork.com', 'open.nextwork.com'],
      },
    },
  ],
};

/** 产出一份假权限请求：App 层拿它顶替 redux 里的 pendingPermission。 */
export function buildStyleDebugPermissionRequest(
  kind: StyleDebugPermissionKind,
): CoworkPermissionRequest {
  return {
    requestId: `${STYLE_DEBUG_PERMISSION_REQUEST_ID_PREFIX}${kind}`,
    sessionId: 'style-debug-permission',
    toolName: ASK_USER_QUESTION_TOOL_NAME,
    toolInput: { questions: PERMISSION_QUESTION_SETS[kind] },
  };
}