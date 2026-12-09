import { describe, expect, test } from 'vitest';

import { CoworkActivityStage } from '../../../shared/cowork/constants';
import type { Artifact } from '../../types/artifact';
import type { CoworkMessage } from '../../types/cowork';
import {
  type ActivityChunkEntry,
  buildActivityRenderUnits,
  buildDisplayItems,
  chunkConsolidatedItemsForDisplay,
  collectTurnFailureDisplayModel,
  collectTurnMediaDisplayModel,
  type ConsolidatedItem,
  COWORK_DETAIL_CONTENT_CLASS,
  formatStructuredText,
  getActivityCurrentActionText,
  getActivityGroupExpandedHeaderLabel,
  getActivityGroupHeaderLabel,
  getActivityRepeatKey,
  getActivityStepDisplay,
  getCanvasWidgetAliases,
  getMessageModelLabel,
  getShellCommandDescription,
  getStreamingActivityStatusText,
  getToolActivityDetail,
  getToolActivityText,
  getToolDisplayName,
  getToolInputSummary,
  getToolResultCollapsedDisplay,
  getToolResultDisplay,
  getToolStepDisplay,
  getTurnAnswerStartIndex,
  hidePartialTrailingCanvasEmbed,
  isActivityConsolidatedItem,
  isCronThinkingRestatementSegment,
  isDuplicateGeneratedVideoAssistantMessage,
  isHiddenTurnItem,
  isMediaStatusPoll,
  isScheduledTaskTurn,
  isSupersededAssistantMessage,
  parseCanvasWidgetPayload,
  resolveCanvasEmbedPayload,
  sliceMessagesForCronRun,
  splitAssistantContentByCanvasEmbeds,
  stripCanvasEmbedMarkers,
  STRUCTURED_TEXT_FORMAT_MAX_CHARS,
  TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS,
  type ToolGroupItem,
} from './messageDisplayUtils';

test('centers the shared conversation and composer column with an 800px maximum width', () => {
  expect(COWORK_DETAIL_CONTENT_CLASS).toBe('mx-auto w-full max-w-[800px]');
});

const createToolMessagePair = (
  id: string,
  toolName: string,
  toolUseId: string,
  isError = false,
): CoworkMessage[] => [{
  id: `${id}-use`,
  type: 'tool_use',
  content: '',
  timestamp: 1,
  metadata: { toolName, toolUseId },
}, {
  id: `${id}-result`,
  type: 'tool_result',
  content: isError ? 'failed' : 'ok',
  timestamp: 2,
  metadata: { toolUseId, isError },
}];

test('display items fold a successful tool_call wrapper into its nested business tool', () => {
  const items = buildDisplayItems([
    ...createToolMessagePair('wrapper', 'tool_call', 'parent-call'),
    ...createToolMessagePair(
      'search',
      'web_search',
      'tool_search_code:parent-call:web_search:1',
    ),
  ]);

  expect(items.filter(item => item.type === 'tool_group').map(
    item => item.type === 'tool_group' ? item.toolUse.metadata?.toolName : undefined,
  )).toEqual(['web_search']);
});

test('display items retain a tool_call wrapper that fails before a nested tool starts', () => {
  const items = buildDisplayItems(createToolMessagePair('wrapper', 'tool_call', 'parent-call', true));

  expect(items).toHaveLength(1);
  expect(items[0]?.type === 'tool_group' && items[0].toolUse.metadata?.toolName)
    .toBe('tool_call');
});

test('display items retain an independent wrapper failure after a nested tool succeeds', () => {
  const items = buildDisplayItems([
    ...createToolMessagePair('wrapper', 'tool_call', 'parent-call', true),
    ...createToolMessagePair(
      'search',
      'web_search',
      'tool_search_code:parent-call:web_search:1',
    ),
  ]);

  expect(items.filter(item => item.type === 'tool_group')).toHaveLength(2);
});

test('display items hide internal session boundary labels', () => {
  const items = buildDisplayItems([{
    id: 'reset-boundary',
    type: 'system',
    content: 'Reset',
    timestamp: 1,
  }]);

  expect(items).toEqual([]);
});

test('commentary messages participate in the execution trace', () => {
  expect(isActivityConsolidatedItem({
    type: 'assistant',
    message: {
      id: 'commentary-1',
      type: 'assistant',
      content: '数据已经读取，接下来运行校验。',
      timestamp: 1,
      metadata: { isCommentary: true, isFinal: true },
    },
  })).toBe(true);
});

// 2026-11-17（会话 9d8bbe22）：几何校验重驱前那份总结被标 supersededByRecovery。
// 曾把它收进过程区，展开后旧总结夹在「深度思考」之间、与最终总结几乎同文，用户
// 读成「思考里出现了总结」—— 现在整条不渲染：既不在答案里，也不在过程区。
test('answers superseded by a recovery re-drive are hidden from both answer and process', () => {
  const superseded: CoworkMessage = {
    id: 'answer-v1',
    type: 'assistant',
    content: '[embed ref="cv_old" title="订单状态机" /]\n\n**状态说明：**',
    timestamp: 1,
    metadata: { isFinal: true, supersededByRecovery: true },
  };
  const finalAnswer: CoworkMessage = {
    id: 'answer-v2',
    type: 'assistant',
    content: '[embed ref="cv_new" title="订单状态机" /]\n\n**状态说明：**',
    timestamp: 3,
    metadata: { isFinal: true },
  };
  const thinking: CoworkMessage = {
    ...createThinkingMessage(),
    id: 'thinking-2',
    metadata: { isThinking: true },
  };
  expect(isSupersededAssistantMessage(superseded)).toBe(true);
  expect(isSupersededAssistantMessage(finalAnswer)).toBe(false);

  const items = [
    { type: 'assistant' as const, message: superseded },
    { type: 'assistant' as const, message: thinking },
    { type: 'assistant' as const, message: finalAnswer },
  ];
  const visible = items.filter(item => !isHiddenTurnItem(item));
  expect(visible.map(item => item.message.id)).toEqual(['thinking-2', 'answer-v2']);
  // 作废总结不算过程项：万一漏过滤，也不会被塞进可折叠过程区。
  expect(isActivityConsolidatedItem(items[0])).toBe(false);

  const chunks = chunkConsolidatedItemsForDisplay(visible);
  const allIds = chunks.flatMap(chunk => (
    chunk.kind === 'item'
      ? [chunk.item.type === 'assistant' ? chunk.item.message.id : '']
      : chunk.entries.map(entry => (entry.item.type === 'assistant' ? entry.item.message.id : ''))
  ));
  expect(allIds).not.toContain('answer-v1');
  const answerIds = chunks.slice(getTurnAnswerStartIndex(chunks)).flatMap(chunk => (
    chunk.kind === 'item' && chunk.item.type === 'assistant' ? [chunk.item.message.id] : []
  ));
  expect(answerIds).toEqual(['answer-v2']);
});

test('empty thinking items stay hidden', () => {
  expect(isHiddenTurnItem({
    type: 'assistant',
    message: { ...createThinkingMessage(), id: 'empty-thinking', content: '  ', metadata: { isThinking: true } },
  })).toBe(true);
});

test('execution trace splits semantic work into first-level phases', () => {
  const tool = (id: string, command: string) => ({
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: {
        id,
        type: 'tool_use' as const,
        content: '',
        timestamp: 1,
        metadata: { toolName: 'exec', toolUseId: id, toolInput: { command } },
      },
      toolResult: {
        id: `${id}-result`,
        type: 'tool_result' as const,
        content: 'ok',
        timestamp: 2,
        metadata: { toolUseId: id },
      },
    },
  });
  const chunks = chunkConsolidatedItemsForDisplay([
    { type: 'assistant', message: createThinkingMessage() },
    tool('analyze', 'python -c "import pandas; pandas.read_excel(\'销售数据.xlsx\')"'),
    { type: 'assistant', message: {
      id: 'commentary',
      type: 'assistant',
      content: '数据已确认，下面进行校验。',
      timestamp: 3,
      metadata: { isCommentary: true },
    } },
    tool('validate', 'python validate_sales.py'),
  ]);

  expect(chunks).toHaveLength(2);
  expect(chunks.every(chunk => chunk.kind === 'activity_group')).toBe(true);
  if (chunks[0].kind === 'activity_group' && chunks[1].kind === 'activity_group') {
    expect(getActivityGroupHeaderLabel(chunks[0].entries.map(entry => entry.item)))
      .toBe('分析 销售数据.xlsx');
    expect(getActivityGroupHeaderLabel(chunks[1].entries.map(entry => entry.item)))
      .toBe('运行校验 validate_sales.py');
  }
});

const createThinkingMessage = (isStreaming = false): CoworkMessage => ({
  id: 'thinking-test',
  type: 'assistant',
  content: 'Inspecting the request',
  timestamp: 0,
  metadata: { isThinking: true, isStreaming },
});

const createToolResultMessage = (content: string): CoworkMessage => ({
  id: 'tool-result-test',
  type: 'tool_result',
  content,
  timestamp: 0,
});

test('tool result display still formats small JSON output', () => {
  const message = createToolResultMessage('{"ok":true,"count":2}');

  expect(getToolResultDisplay(message)).toBe('{\n  "ok": true,\n  "count": 2\n}');
});

test('structured text formatting skips oversized JSON output', () => {
  const oversizedJson = `{"value":"${'x'.repeat(STRUCTURED_TEXT_FORMAT_MAX_CHARS)}"}`;

  expect(formatStructuredText(oversizedJson)).toBe(oversizedJson);
});

test('collapsed tool result display keeps small output details', () => {
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage('line one\nline two'));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(false);
  expect(collapsed.lineCount).toBe(2);
  expect(collapsed.text).toBe('line one\nline two');
});

test('collapsed tool result display summarizes medium output without structured formatting', () => {
  const mediumJson = `{"value":"${'x'.repeat(TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS)}"}`;
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage(mediumJson));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(true);
  expect(collapsed.sizeLabel).not.toBeNull();
  expect(collapsed.lineCount).toBe(0);
  expect(collapsed.text.length).toBeLessThan(mediumJson.length);
  expect(collapsed.text).not.toContain('\n  "value"');
});

test('collapsed tool result display summarizes large output without full formatting', () => {
  const largeOutput = `first line\n${'x'.repeat(TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS)}`;
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage(largeOutput));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(true);
  expect(collapsed.sizeLabel).not.toBeNull();
  expect(collapsed.lineCount).toBe(0);
  expect(collapsed.text.length).toBeLessThan(largeOutput.length);
  expect(collapsed.text).toContain('first line');
});

test('streaming activity status shows generic running before assistant content', () => {
  const messages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }];

  expect(getStreamingActivityStatusText(messages)).toBe('执行中...');
});

test('streaming activity status translates unresolved tool progress', () => {
  const messages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2,
    metadata: {
      toolUseId: 'tool-use-1',
      toolName: 'exec',
      toolInput: { command: 'npm test' },
    },
  }];

  expect(getStreamingActivityStatusText(messages)).toBe('正在执行命令…');
});

test('activity group uses product copy for a collapsed thinking process', () => {
  expect(getActivityGroupHeaderLabel([{
    type: 'assistant',
    message: createThinkingMessage(),
  }])).toBe('深度思考');
});

test('activity group uses product copy while thinking is streaming', () => {
  expect(getActivityCurrentActionText({
    type: 'assistant',
    message: createThinkingMessage(true),
  })).toBe('正在深度思考…');
});

test('streaming activity status reports a failed tool while the run continues', () => {
  const messages: CoworkMessage[] = [{
    id: 'tool-result-1',
    type: 'tool_result',
    content: 'command failed',
    timestamp: 2,
    metadata: {
      toolUseId: 'tool-use-1',
      isError: true,
    },
  }];

  expect(getStreamingActivityStatusText(messages)).toBe('调用失败，正在继续尝试…');
});

test('new assistant activity replaces an earlier tool failure status', () => {
  const messages: CoworkMessage[] = [{
    id: 'tool-result-1',
    type: 'tool_result',
    content: 'command failed',
    timestamp: 2,
    metadata: {
      toolUseId: 'tool-use-1',
      isError: true,
    },
  }, {
    id: 'thinking-1',
    type: 'assistant',
    content: 'trying another approach',
    timestamp: 3,
    metadata: { isThinking: true },
  }];

  expect(getStreamingActivityStatusText(
    messages,
    false,
    false,
    CoworkActivityStage.Thinking,
  )).toBe('正在思考…');
});

test('streaming activity status shows context maintenance state', () => {
  expect(getStreamingActivityStatusText([], true)).toBe('正在整理上下文...');
});

test('streaming activity status shows a patient waiting hint after prolonged model silence', () => {
  const messages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }];

  expect(getStreamingActivityStatusText(messages, false, true))
    .toBe('模型仍在响应，请耐心等待…');
});

test('streaming activity status keeps unresolved tool progress during a prolonged wait', () => {
  const messages: CoworkMessage[] = [{
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 1,
    metadata: {
      toolUseId: 'tool-use-1',
      toolName: 'exec',
      toolInput: { command: 'npm test' },
    },
  }];

  expect(getStreamingActivityStatusText(messages, false, true))
    .toBe('正在执行命令…');
});

test('bottom execution status uses user-facing categories without tool names or targets', () => {
  const cases = [
    ['Read', '正在读取文件…'],
    ['Write', '正在写入文件…'],
    ['Edit', '正在修改文件…'],
    ['Glob', '正在搜索文件…'],
    ['Grep', '正在搜索内容…'],
    ['memory_search', '正在搜索内容…'],
    ['WebFetch', '正在获取网页…'],
    ['sessions_spawn', '正在执行子任务…'],
    ['ImageGen', '正在渲染模型…'],
    ['unknown_private_tool', '正在调用工具…'],
  ] as const;

  for (const [toolName, expected] of cases) {
    const messages: CoworkMessage[] = [{
      id: `tool-${toolName}`,
      type: 'tool_use',
      content: '',
      timestamp: 1,
      metadata: {
        toolUseId: `use-${toolName}`,
        toolName,
        toolInput: { file_path: 'C:\\private\\secret.txt' },
      },
    }];
    expect(getStreamingActivityStatusText(messages)).toBe(expected);
  }
});

test('streaming activity status reflects the real runtime stage', () => {
  expect(getStreamingActivityStatusText(
    [],
    false,
    false,
    CoworkActivityStage.BuildingContext,
  )).toBe('正在整理上下文…');
});

test('tool activity text hides full paths and commands from the summary row', () => {
  expect(getToolActivityText(
    'Read',
    { file_path: 'C:\\private\\project\\report.md' },
    'running',
  )).toBe('正在查看 report.md');
  expect(getToolActivityText(
    'exec',
    { command: 'npm run build -- --secret=value' },
    'completed',
  )).toBe('已完成构建');
});

test('tool activity rows summarize the purpose of common operations', () => {
  expect(getToolActivityText('Write', { file_path: 'D:\\work\\report.md' }, 'completed'))
    .toBe('创建 report.md');
  expect(getToolActivityText('WebFetch', { url: 'https://example.com/private?a=secret' }, 'running'))
    .toBe('正在获取 example.com');
  expect(getToolActivityText('memory_search', { query: '模型广场' }, 'completed'))
    .toBe('搜索 模型广场');
  expect(getToolActivityText('exec', { command: 'New-Item docs\\guide.md -ItemType File' }, 'running'))
    .toContain('正在创建');
  expect(getToolActivityText('exec', { command: 'opaque-command --token=secret' }, 'completed'))
    .toBe('执行 opaque-command');
  expect(getToolActivityText(
    'exec',
    { command: 'Copy-Item "销售数据-原始数据.xlsx" "销售数据-副本.xlsx"' },
    'completed',
  )).toBe('复制 销售数据-原始数据.xlsx 到 销售数据-副本.xlsx');
  expect(getToolActivityText(
    'exec',
    { command: 'cp /private/source/report.csv /private/out/report-copy.csv' },
    'running',
  )).toBe('正在复制 report.csv 到 report-copy.csv');
  expect(getToolActivityText('exec', { command: 'python abd.py' }, 'completed'))
    .toBe('运行校验 abd.py');
  expect(getToolActivityText('exec', { command: 'node check.js' }, 'running'))
    .toBe('正在运行校验 check.js');
  expect(getToolActivityText(
    'exec',
    { command: 'python -c "import pandas as pd; pd.read_excel(\'销售数据-原始数据.xlsx\')"' },
    'running',
  )).toBe('正在分析 销售数据-原始数据.xlsx');
  expect(getToolActivityText('exec', { command: 'custom-runner --mode fast' }, 'completed'))
    .toBe('执行 custom-runner');
});

test('tool activity detail exposes useful safe search and browser targets', () => {
  expect(getToolActivityDetail('web_search', { query: 'NextWork runtime status' }))
    .toBe('NextWork runtime status');
  expect(getToolActivityDetail('web_fetch', { url: 'https://example.com/private/path?token=secret' }))
    .toBe('example.com');
  expect(getToolActivityDetail('exec', { command: 'deploy --token=secret' })).toBeNull();
});

test('tool display names brand the skin workflow tools', () => {
  expect(getToolDisplayName('lobsterai_skin_manage')).toBe('NextWork 外观定制');
  expect(getToolDisplayName('lobsterai_image_generate')).toBe('图片生成');
});

test('tool display names hide built-in lobster MCP server names', () => {
  expect(getToolDisplayName('lobster-excel__excel_read')).toBe('读取表格');
  expect(getToolDisplayName('lobster-excel__excel_edit')).toBe('编辑表格');
  expect(getToolDisplayName('mcp:lobster-excel:lobster-excel__excel_read')).toBe('读取表格');
  expect(getToolDisplayName('lobster-word__word_read')).toBe('读取文档');
  expect(getToolDisplayName('lobster-ppt__ppt_edit')).toBe('编辑演示文稿');
  expect(getToolDisplayName('lobster-browser-credentials__login_with_saved_credential'))
    .toBe('login_with_saved_credential');
  expect(getToolActivityText('lobster-excel__excel_read', { path: '/tmp/图标.xlsx' }, 'running'))
    .not.toMatch(/lobster/i);
});

test('tool input summary brands skin management actions', () => {
  expect(getToolInputSummary('lobsterai_skin_manage', { action: 'create_draft' }))
    .toBe('创建外观草稿');
  expect(getToolInputSummary('lobsterai_skin_manage', {
    action: 'register_asset',
    slot: 'workspace.backdrop',
  })).toBe('注册外观素材 · workspace.backdrop');
});

// ── 本轮显示模型（媒体生成轮标签） ──────────────────────────────────────────
// 用户要求：手选对话模型时生图，底部标签要显示真正干活的媒体模型，而不是驱动
// 这一轮的对话模型（2026-10-10）。

const createMediaToolGroupItem = (
  toolName: string,
  toolResultDetails?: Record<string, unknown>,
): ConsolidatedItem => ({
  type: 'tool_group',
  group: {
    type: 'tool_group',
    toolUse: {
      id: `${toolName}-use`,
      type: 'tool_use',
      content: '',
      timestamp: 1,
      metadata: { toolName },
    },
    toolResult: toolResultDetails
      ? {
          id: `${toolName}-result`,
          type: 'tool_result',
          content: 'ok',
          timestamp: 2,
          metadata: { toolResultDetails },
        }
      : null,
  },
});

test('media display model reads the model from this turn tool result', () => {
  expect(collectTurnMediaDisplayModel([
    createMediaToolGroupItem('nextclaw_image_generate', { model: 'wan2.7-image-pro' }),
  ])).toBe('wan2.7-image-pro');
  expect(collectTurnMediaDisplayModel([
    createMediaToolGroupItem('nextclaw_video_generate', { model: 'doubao-seedance-1.0-pro' }),
  ])).toBe('doubao-seedance-1.0-pro');
});

test('media display model ignores non-media turns and the default placeholder', () => {
  // 普通对话轮：没有媒体工具，标签回落 metadata.model，行为与改造前一致。
  expect(collectTurnMediaDisplayModel([])).toBeNull();
  expect(collectTurnMediaDisplayModel([
    createMediaToolGroupItem('web_search', { model: 'qwen3.6-flash' }),
  ])).toBeNull();
  // 媒体工具没报出具体模型时，主进程落的是 'default' 占位，不能拿它当模型名显示。
  expect(collectTurnMediaDisplayModel([
    createMediaToolGroupItem('nextclaw_image_generate', { model: 'default' }),
  ])).toBeNull();
  expect(collectTurnMediaDisplayModel([
    createMediaToolGroupItem('nextclaw_image_generate'),
  ])).toBeNull();
});

test('media display model keeps the latest model when a turn generates more than once', () => {
  expect(collectTurnMediaDisplayModel([
    createMediaToolGroupItem('nextclaw_image_generate', { model: 'qwen-image-2.0' }),
    createMediaToolGroupItem('nextclaw_image_generate', { model: 'wan2.7-image-pro' }),
  ])).toBe('wan2.7-image-pro');
});

// ── 媒体生成工具的品牌全集与 action 语义（2026-11-26 测试机报障） ───────────
// 现场（诊断包 48a798e4）：nextclaw_video_generate 的 generate + status 两次调用
// 同显「已完成 视频生成」被相邻重复行合并挂 ×2，用户读成「视频生成了两次」
// （实际只生成一次，status 是查任务状态的轮询调用）。三处根因一起修：
// 轮询白名单只认 lobsterai 旧名、步骤行文案不分 action、重复键只看文案。

const createMediaStep = (
  index: number,
  toolName: string,
  toolInput: Record<string, unknown>,
): ActivityChunkEntry & { group: ToolGroupItem } => ({
  index,
  group: {
    type: 'tool_group' as const,
    toolUse: {
      id: `media-${index}-use`,
      type: 'tool_use' as const,
      content: '',
      timestamp: index * 2,
      metadata: { toolName, toolInput },
    },
    toolResult: {
      id: `media-${index}-result`,
      type: 'tool_result' as const,
      content: 'ok',
      timestamp: index * 2 + 1,
      metadata: {},
    },
  },
  item: {
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: {
        id: `media-${index}-use`,
        type: 'tool_use' as const,
        content: '',
        timestamp: index * 2,
        metadata: { toolName, toolInput },
      },
      toolResult: {
        id: `media-${index}-result`,
        type: 'tool_result' as const,
        content: 'ok',
        timestamp: index * 2 + 1,
        metadata: {},
      },
    },
  },
});

test('media steps read by action, not one blanket label per tool', () => {
  // generate 仍走显示名（「已完成 视频生成」），status/list/cancel 各自语义化。
  expect(getToolActivityText(
    'nextclaw_video_generate',
    { action: 'generate', model: 'doubao-seedance-2-0-260128' },
    'completed',
  )).toBe('已完成 视频生成');
  expect(getToolActivityText(
    'nextclaw_video_generate',
    { action: 'status', taskId: 'task_x71yp13Levkmy3k' },
    'completed',
  )).toBe('视频生成状态查询完成');
  expect(getToolActivityText(
    'lobsterai_image_generate',
    { action: 'status', taskId: 'task_img' },
    'running',
  )).toBe('正在查询图片生成状态');
  expect(getToolActivityText(
    'nextwork_video_generate',
    { action: 'list' },
    'completed',
  )).toBe('可用模型列表查询完成');
  expect(getToolActivityText(
    'nextclaw_video_generate',
    { action: 'cancel', taskId: 'task_x71' },
    'failed',
  )).toBe('取消生成任务失败');
});

test('media generate and status steps never fold into a ×N row', () => {
  // 报障现场复现数据：generate 之后紧跟 status 轮询（引擎契约恰好一次）。
  const units = buildActivityRenderUnits([
    createMediaStep(0, 'nextclaw_video_generate', {
      action: 'generate',
      model: 'doubao-seedance-2-0-260128',
      durationSeconds: 4,
    }),
    createMediaStep(1, 'nextclaw_video_generate', {
      action: 'status',
      taskId: 'task_x71yp13Levkmy3kCGWiNDbfV3C2k8XKX',
    }),
  ]);

  expect(units).toHaveLength(2);
  expect(units.every((unit) => unit.repeated.length === 0)).toBe(true);
});

test('isMediaStatusPoll recognizes every brand tool name, not just lobsterai', () => {
  expect(isMediaStatusPoll(createMediaStep(0, 'nextclaw_video_generate', {
    action: 'status',
    taskId: 'task_x71yp13Levkmy3k',
  }).group)).toBe(true);
  expect(isMediaStatusPoll(createMediaStep(0, 'nextwork_image_generate', {
    action: 'status',
    taskId: 'task_img',
  }).group)).toBe(true);
  expect(isMediaStatusPoll(createMediaStep(0, 'lobsterai_image_generate', {
    action: 'status',
    taskId: 'task_img_legacy',
  }).group)).toBe(true);
  // 非 status action、非媒体工具名、缺 taskId 都不算轮询。
  expect(isMediaStatusPoll(createMediaStep(0, 'nextclaw_video_generate', {
    action: 'generate',
  }).group)).toBe(false);
  expect(isMediaStatusPoll(createMediaStep(0, 'web_search', {
    action: 'status',
    taskId: 'x',
  }).group)).toBe(false);
  expect(isMediaStatusPoll(createMediaStep(0, 'nextclaw_video_generate', {
    action: 'status',
  }).group)).toBe(false);
});

test('tool_describe reads as a schema-load step, not an internal tool name', () => {
  expect(getToolDisplayName('tool_describe')).toBe('加载工具参数');
  expect(getToolActivityText('tool_describe', { id: 'nextclaw_video_generate' }, 'completed'))
    .toBe('已完成 加载工具参数');
});

// ── 活动组内的重复步骤聚合 ──────────────────────────────────────────────────
// 同一个文件被反复查看时，组内会一字排开 N 行同样的「查看 xxx」，看着像死循环
//（2026-10-21 用户报）。这里按相邻 + 语义文案相同收成一行，只动展示。

const createReadStep = (
  index: number,
  filePath: string,
  options: { isError?: boolean; pending?: boolean } = {},
): ActivityChunkEntry => ({
  index,
  item: {
    type: 'tool_group',
    group: {
      type: 'tool_group',
      toolUse: {
        id: `read-${index}-use`,
        type: 'tool_use',
        content: '',
        timestamp: index * 2,
        metadata: { toolName: 'read', toolInput: { file_path: filePath } },
      },
      toolResult: options.pending
        ? null
        : {
            id: `read-${index}-result`,
            type: 'tool_result',
            content: 'ok',
            timestamp: index * 2 + 1,
            metadata: options.isError ? { isError: true } : undefined,
          },
    },
  },
});

test('folds consecutive reads of the same file into one render unit', () => {
  const units = buildActivityRenderUnits([
    createReadStep(0, '/repo/src/views/ChatView.vue'),
    createReadStep(1, '/repo/src/views/ChatView.vue'),
    createReadStep(2, '/repo/src/views/ChatView.vue'),
  ]);

  expect(units).toHaveLength(1);
  expect(units[0].repeated.map((entry) => entry.index)).toEqual([1, 2]);
  expect(getActivityRepeatKey(units[0].entry.item)).toBe(getToolActivityText(
    'read',
    { file_path: '/repo/src/views/ChatView.vue' },
    'completed',
  ));
});

test('keeps different targets on their own rows even when the wording matches', () => {
  const units = buildActivityRenderUnits([
    createReadStep(0, '/repo/src/views/ChatView.vue'),
    createReadStep(1, '/repo/src/views/HomeView.vue'),
    createReadStep(2, '/repo/src/views/ChatView.vue'),
  ]);

  expect(units).toHaveLength(3);
  expect(units.every((unit) => unit.repeated.length === 0)).toBe(true);
});

test('keeps a single step as its own unit without a repeat badge', () => {
  const units = buildActivityRenderUnits([createReadStep(0, '/repo/README.md')]);

  expect(units).toHaveLength(1);
  expect(units[0].repeated).toEqual([]);
});

test('leaves running and failed steps out of the fold', () => {
  // 还在跑的那条要留着自己的行（进度），出错的那条按组内约定单独占一行（错误详情）。
  const pending = createReadStep(1, '/repo/README.md', { pending: true });
  const failed = createReadStep(3, '/repo/README.md', { isError: true });

  expect(getActivityRepeatKey(pending.item)).toBeNull();
  expect(getActivityRepeatKey(failed.item)).toBeNull();

  const units = buildActivityRenderUnits([
    createReadStep(0, '/repo/README.md'),
    pending,
    createReadStep(2, '/repo/README.md'),
    failed,
    createReadStep(4, '/repo/README.md'),
  ]);

  // 夹在中间的这两条各自成行，也顺手把两侧的同目标读取断成两段（不跨过它们合并）。
  expect(units.map((unit) => [unit.entry.index, unit.repeated.length]))
    .toEqual([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]);
});

// ── sliceMessagesForCronRun：运行历史弹窗按 run 切会话消息 ─────────────────────
// 现场形状照抄 2026-11-05 诊断包（定时娱乐新闻推荐 7e16bbaf）：一个 session 叠着
// 多轮 run，每轮 = 唤醒 user（带 cron:<jobId>:run:<runId>）+ 若干无 key 的思考行
// + 一条带 key 的最终回复。弹窗此前整会话渲染，点一条历史出来所有轮的重复内容。

const cronRunMessageFactory = () => {
  let seq = 0;
  const wake = (runId: string, at: number): CoworkMessage => ({
    id: `wake-${++seq}`,
    type: 'user',
    content: `[cron:job-1 任务] 提示词`,
    timestamp: at,
    metadata: {
      pendingScheduledTaskRun: true,
      openclawCronRunSessionKey: `cron:job-1:run:${runId}`,
    },
  });
  const thinking = (at: number, text = '思考行'): CoworkMessage => ({
    id: `think-${++seq}`,
    type: 'assistant',
    content: text,
    timestamp: at + 1_000,
    metadata: { isThinking: true, isStreaming: false, isFinal: true },
  });
  const answer = (runId: string, at: number, text = '最终回复'): CoworkMessage => ({
    id: `answer-${++seq}`,
    type: 'assistant',
    content: text,
    timestamp: at + 30_000,
    metadata: {
      isStreaming: false,
      isFinal: true,
      openclawCronRunSessionKey: `cron:job-1:run:${runId}`,
      openclawCronRunEntryIndex: 1,
    },
  });
  return { wake, thinking, answer };
};

test('slices only the clicked run out of a multi-run cron session (runId anchor)', () => {
  const { wake, thinking, answer } = cronRunMessageFactory();
  const messages = [
    wake('run-1', 1_000),
    thinking(1_000),
    answer('run-1', 1_000),
    wake('run-2', 600_000),
    thinking(600_000),
    answer('run-2', 600_000),
    wake('run-3', 1_200_000),
    thinking(1_200_000),
    answer('run-3', 1_200_000),
  ];

  const sliced = sliceMessagesForCronRun(messages, 'run-2', null);
  expect(sliced.map(m => m.id)).toEqual([messages[3].id, messages[4].id, messages[5].id]);
});

test('falls back to the wake message closest in time when runId is missing', () => {
  const { wake, answer } = cronRunMessageFactory();
  const messages = [
    wake('run-1', 1_000),
    answer('run-1', 1_000),
    wake('run-2', 600_000),
    answer('run-2', 600_000),
  ];

  // run 行只有 startedAt（老记录没映射 runId）。
  const sliced = sliceMessagesForCronRun(messages, null, 600_000);
  expect(sliced).toHaveLength(2);
  expect(sliced[0]).toBe(messages[2]);
  expect(sliced[1]).toBe(messages[3]);
});

test('returns the full session when no cron wake exists or no anchor matches', () => {
  const plain: CoworkMessage[] = [
    { id: 'u1', type: 'user', content: '普通会话', timestamp: 1 },
    { id: 'a1', type: 'assistant', content: '回复', timestamp: 2 },
  ];
  expect(sliceMessagesForCronRun(plain, 'run-1', 1)).toBe(plain);

  const { wake, thinking, answer } = cronRunMessageFactory();
  const messages = [wake('run-1', 1_000), thinking(1_000), answer('run-1', 1_000)];
  // runId 与时间戳都锚不中 → 维持旧行为，宁可多显示也不能一条不显示。
  expect(sliceMessagesForCronRun(messages, 'run-404', null)).toBe(messages);
});

test('treats a keyless surfaced cron prompt as the next run boundary', () => {
  const { wake, thinking, answer } = cronRunMessageFactory();
  const messages = [
    wake('run-1', 1_000),
    thinking(1_000),
    answer('run-1', 1_000),
    // 下一轮的表面条只带 pendingScheduledTaskRun、没有引擎回灌的 key。
    {
      id: 'surfaced-2',
      type: 'user' as const,
      content: '提示词',
      timestamp: 600_000,
      metadata: { pendingScheduledTaskRun: true },
    },
    thinking(600_000),
    answer('run-2', 600_000),
  ];

  const sliced = sliceMessagesForCronRun(messages, 'run-1', null);
  expect(sliced.map(m => m.id)).toEqual([messages[0].id, messages[1].id, messages[2].id]);
});

// 2026-11-09 e3f78708 定案：写侧曾把别的轮的 runKey 并到旧的唤醒消息上
//（03:22 落库的条挂 17:20 轮的 key）。锚点时间戳与 run.startedAt 偏差超过
// 一个调度周期+执行窗（15 分钟）时按锚失效处理，落回时间就近兜底 ——
// 存量污染不会自愈，读侧必须防御。
test('runId anchor that drifts far from runStartedAt falls back to the nearest wake', () => {
  const { wake, thinking, answer } = cronRunMessageFactory();
  const messages = [
    // 污染条：挂 run-2 的 key，但落库时刻是 03:22（距 run-2 的 17:20 差 14 小时）。
    wake('run-2', 1_000),
    thinking(1_000),
    answer('run-2', 1_000),
    // 真正的 run-2 唤醒条：时间与 run.startedAt 吻合。
    wake('run-2', 50_000_000),
    thinking(50_000_000),
    answer('run-2', 50_000_000),
  ];

  const sliced = sliceMessagesForCronRun(messages, 'run-2', 50_000_000);
  // 锚不能停在 03:22 的污染条上，应回到时间就近的那条（50_000_000）。
  expect(sliced.map(m => m.id)).toEqual([messages[3].id, messages[4].id, messages[5].id]);
});

// 偏差在容忍窗内的锚照常生效（surface 事件与 run started 只差秒级到排队分钟级）。
test('runId anchor with a normal drift still anchors by key', () => {
  const { wake, thinking, answer } = cronRunMessageFactory();
  const messages = [
    wake('run-1', 1_000),
    thinking(1_000),
    answer('run-1', 1_000),
    // run.startedAt 比 surface 时刻晚 5 分钟（排队中），仍在 15 分钟窗内。
    wake('run-2', 600_000),
    thinking(600_000),
    answer('run-2', 600_000),
  ];

  const sliced = sliceMessagesForCronRun(messages, 'run-2', 900_000);
  expect(sliced.map(m => m.id)).toEqual([messages[3].id, messages[4].id, messages[5].id]);
});

// ── 2026-11-13 上游 e782e174 移植：shell 命令白话说明（exec 的 description 参数）──

// 说明被去首尾空白、换行折叠为单空格、80 字符截断；非字符串/空串/非 shell 工具
// 一律不读（其他工具的 description 另有含义）。
test('shell command description is trimmed, single-line, and only read for shell tools', () => {
  expect(getShellCommandDescription('exec', { command: 'ls', description: '  列出\n 工作目录   文件 ' }))
    .toBe('列出 工作目录 文件');
  expect(getShellCommandDescription('bash', { command: 'ls', description: 'x'.repeat(200) }))
    .toHaveLength(80);
  expect(getShellCommandDescription('exec', { command: 'ls', description: '   ' })).toBeNull();
  expect(getShellCommandDescription('exec', { command: 'ls', description: 42 })).toBeNull();
  expect(getShellCommandDescription('exec', { command: 'ls' })).toBeNull();
  expect(getShellCommandDescription('exec', undefined)).toBeNull();
  expect(getShellCommandDescription('task', { description: 'Explore the repo' })).toBeNull();
});

// 行文案优先用模型自己写的说明：completed 裸显（与上游一致），running/failed 补
// 状态前缀/后缀（本地红点与 shimmer 已撤，状态信号靠行文案表达）。没给说明的
// 步骤照旧走命令正则猜语义。
test('described shell activity rows show the model summary with state signals', () => {
  expect(getToolActivityText('exec', { command: 'node -v', description: '检查 Node.js 版本' }, 'completed'))
    .toBe('检查 Node.js 版本');
  expect(getToolActivityText('exec', { command: 'node -v', description: '检查 Node.js 版本' }, 'running'))
    .toBe('正在执行：检查 Node.js 版本');
  expect(getToolActivityText('Bash', { command: 'node -v', description: '检查 Node.js 版本' }, 'failed'))
    .toBe('检查 Node.js 版本（执行失败）');
  expect(getToolActivityText('exec', { command: 'npm run build' }, 'completed'))
    .toBe('已完成构建');
});

// 带 description 的 shell 步骤行标签只显说明本身，不带工具名、不带命令摘要。
test('activity step display reads a described shell step as its summary alone', () => {
  expect(getActivityStepDisplay(execToolGroup('tool-3', 'node -v', { description: '检查 Node.js 版本' })))
    .toEqual({ name: '检查 Node.js 版本', summary: null });
});

// live 组头（getCurrentActionText 的 bash 分支）只显说明或泛化文案，不显裸命令。
test('activity current action text shows the described summary for shell steps', () => {
  expect(getActivityCurrentActionText(execToolGroup('tool-2', 'npm run build', { description: '构建项目' })))
    .toBe('构建项目');
  expect(getActivityCurrentActionText(execToolGroup('tool-2', 'npm run build')))
    .toBe('正在执行命令…');
});

// 单命令组的折叠组头走行文案（completed 态），带说明时同样只显说明。
test('described single-command groups show the model summary as the header label', () => {
  expect(getActivityGroupHeaderLabel([execToolGroup('exec-1', 'node -v', { description: '检查 Node.js 版本' })]))
    .toBe('检查 Node.js 版本');
});

// ── 2026-11-06 渲染层修复回归（测试公司内部模型会话 10c9cb10 定案）──────────────

const execToolGroup = (id: string, command: string, toolInputExtra?: Record<string, unknown>) => ({
  type: 'tool_group' as const,
  group: {
    type: 'tool_group' as const,
    toolUse: {
      id,
      type: 'tool_use' as const,
      content: '',
      timestamp: 1,
      metadata: { toolName: 'exec', toolUseId: id, toolInput: { command, ...toolInputExtra } },
    },
    toolResult: {
      id: `${id}-result`,
      type: 'tool_result' as const,
      content: 'ok',
      timestamp: 2,
      metadata: { toolUseId: id },
    },
  },
});

// 组头语义文案抄的是组内最高分条目的行文案——单条目组展开后组头与组内第一行
// 一字不差，用户看到同一句「搜索 Users…ript」上下两层。展开态组头必须换成
// 步骤计数摘要；折叠态语义文案照旧（那里它是摘要而不是重复）。
test('expanded activity group header swaps to a step-count summary, collapsed keeps the semantic label', () => {
  const items = [execToolGroup('exec-1', 'ls -la "/Users…ript" && find "/Users…ript" -maxdepth 2 -iname "*.pdf"')];

  expect(getActivityGroupHeaderLabel(items)).toBe('搜索 Users…ript');
  expect(getActivityGroupExpandedHeaderLabel(items)).toBe('执行了 1 个命令');
});

test('expanded activity group header summarizes mixed categories', () => {
  const items = [
    execToolGroup('exec-1', 'ls -la ~/work'),
    {
      type: 'tool_group' as const,
      group: {
        type: 'tool_group' as const,
        toolUse: {
          id: 'read-1',
          type: 'tool_use' as const,
          content: '',
          timestamp: 1,
          metadata: { toolName: 'read', toolUseId: 'read-1', toolInput: { file_path: '/tmp/a.md' } },
        },
        toolResult: {
          id: 'read-1-result',
          type: 'tool_result' as const,
          content: 'ok',
          timestamp: 2,
          metadata: { toolUseId: 'read-1' },
        },
      },
    },
  ];

  expect(getActivityGroupExpandedHeaderLabel(items)).toBe('执行了 1 个命令、读取了 1 个文件');
});

test('expanded activity group header keeps 深度思考 for thought-only groups', () => {
  expect(getActivityGroupExpandedHeaderLabel([{
    type: 'assistant',
    message: createThinkingMessage(),
  }])).toBe('深度思考');
});

// find/mdfind 的 glob（"*/Library/Caches/*"）与重定向（2>/dev/null）不是路径
// 目标，当 target 会摘出「查看 *」这类占位符。过滤后应落到真实路径。
test('command target extraction skips glob patterns and redirection tokens', () => {
  const command = 'mdfind -name "doocs-jvm" 2>/dev/null | head -20; '
    + 'find /Users/zunqiaozhang -maxdepth 6 -iname "*doocs*jvm*" -not -path "*/Library/Caches/*" 2>/dev/null | head -20';

  expect(getToolActivityText('exec', { command }, 'completed')).toBe('查看 zunqiaozhang');
});

// view_image 是看图，走 view 语义，别裸吐英文工具名「已完成 view_image」。
test('view_image activity rows use the view semantic text with the image basename', () => {
  expect(getToolActivityText(
    'view_image',
    { path: '/Users/zunqiaozhang/Library/Application Support/NextWork/openclaw-8.1/state/media/inbound/a9875fb5.png' },
    'completed',
  )).toBe('查看 a9875fb5.png');
  expect(getToolActivityText(
    'view_image',
    { paths: ['/tmp/one.png', '/tmp/two.png'] },
    'completed',
  )).toBe('查看 one.png');
});

// ── isCronThinkingRestatementSegment：cron 轮思考誊抄段过滤（2026-11-09）──────
// 现场形状照抄 fengyan 机 e72ac228 轮（定时娱乐新闻 19:20）：5 段 thinking 里
// seq 10/13/18 整段重抄「已发清单」（引擎侧 FOOTER 禁令 b70b46879 拦不住
// qwen3.6-plus），seq 5/7 是正常思考。判据按编号行占比 ≥40% 且 ≥3 行收口。
//
// 2026-11-12 补内容闸：光数编号行形状会把「模型自己列候选主题」也当成誊抄整段
// 吞掉（265809a7 会话 11/01 起 8 轮误杀）。现在编号行必须真能在**本轮唤醒消息**
// 里找到才判誊抄，所以下面所有正例都要传唤醒消息原文。

/** 拼一份 cron 唤醒消息：开头是回灌清单（誊抄源），后面跟任务提示词。 */
const cronWake = (listLines: readonly string[]): string => [
  '[cron:8ad028c5 每日发送英语口语对话] 每日发送2段简短的英语对话给我，旅行，日常口语相关的',
  'Current time: Thursday, November 12th, 2026 - 11:26 (Asia/Shanghai)',
  '',
  '以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：',
  '',
  ...listLines,
].join('\n');

test('cron thinking restatement segments: the three transcribed-list segments from the field trip are detected', () => {
  // seq 13 原文开头（718 字段）：整段被清单支配。
  const restated = `Let me analyze what's new and hasn't been covered yet. Looking at the history:

Previously covered:
1. 迪丽热巴不买房不住车住酒店
2. 第39届金鸡奖颁奖典礼主持阵容官宣（蓝羽、刘昊然、关晓彤、杜江）
3. 85花W盛典杨幂刘诗诗唐嫣
4. EXO吃烤肉偶遇
5. 金晨搬家三亚
6. 赵丽颖金鸡创投主评审
7. 《繁花》剧组起诉"古二"被驳回

Now I'm looking for fresh topics from today.`;
  // 唤醒消息里逐条摆着同一份清单（誊抄源）。
  const wake = cronWake([
    '1. 迪丽热巴不买房不住车住酒店',
    '2. 第39届金鸡奖颁奖典礼主持阵容官宣（蓝羽、刘昊然、关晓彤、杜江）',
    '3. 85花W盛典杨幂刘诗诗唐嫣',
    '4. EXO吃烤肉偶遇',
    '5. 金晨搬家三亚',
    '6. 赵丽颖金鸡创投主评审',
    '7. 《繁花》剧组起诉"古二"被驳回',
  ]);
  expect(isCronThinkingRestatementSegment(restated, wake)).toBe(true);

  // seq 5 原文（172 字）：纯叙述，零编号行。
  const narrative = 'Let me search for the latest entertainment news. I need to find 2 hot entertainment news items that haven\'t been sent before. Let me search for current entertainment news.';
  expect(isCronThinkingRestatementSegment(narrative, wake)).toBe(false);

  // seq 7 原文（46 字）：一句话。
  expect(isCronThinkingRestatementSegment('Let me search for current entertainment news.', wake)).toBe(false);
});

test('cron thinking restatement segments: normal enumerated thinking stays visible', () => {
  // 普通思考里列两条要点：编号行只有 2 行（< 3），不中闸。
  expect(isCronThinkingRestatementSegment('两个方向都要试：\n1. 先搜热榜\n2. 再搜关键词\n都失败的话就换源。')).toBe(false);

  // 编号行占比不足 40%：清单只占开头一小截，后面是大段分析。
  const mostlyNarrative = `先对齐已发内容：
1. 哥斯拉北美开画
2. 费加罗盛典让C位
接下来逐条核实今天的候选新闻：哥斯拉这条要查北美票房的准确数字和对比基准，费加罗这条要确认三位演员的原话，避免把网友的二次演绎当成现场实录。最后还要检查两条的发布时间是否都在今天以内，不能拿昨天的旧闻充数。`;
  expect(isCronThinkingRestatementSegment(mostlyNarrative, cronWake(['1. 哥斯拉北美开画', '2. 费加罗盛典让C位']))).toBe(false);

  // 空/null 不判。
  expect(isCronThinkingRestatementSegment('')).toBe(false);
  expect(isCronThinkingRestatementSegment(null)).toBe(false);
  expect(isCronThinkingRestatementSegment(undefined)).toBe(false);
});

// ── 内容闸（2026-11-12 补，zoeclaw 机 265809a7 会话「思考过程空白」定案）──────
// 旧判据只数形状：编号行 ≥3 且（占比 ≥40% 或 命中引导句）就整段 return null。
// 但模型「自己列候选主题」也是一屏编号行 —— 11/01 起 8 轮 thinking 全被误杀，
// 用户报「思考过程啥都没有」。内容闸要求编号行真能在唤醒消息里找到。

test('cron thinking restatement: self-generated candidate topics are NOT transcribed lists and must stay visible', () => {
  // 2026-11-12 11:26:58 那轮 thinking 原文（会话 265809a7-620c-4df7-9b09-52b72b1f106b）。
  // 10 编号行 / 21 行 = 0.48，且命中「避免重复」引导句 —— 旧判据整段吞掉。
  const selfPlanned = `任务是每日发送 2 段简短英语口语对话（旅行、日常口语主题）。当前是 2026-11-12 星期四，需要生成当天内容。

查看历史记录避免重复：
- 11/12 09:58：Hotel Check-in、Renting a Car
- 11/11：Buying Attraction Tickets、Asking Someone to Take a Photo
- 11/10：Asking for Directions、Shopping for Souvenirs
- 11/09：Restaurant Reservation、Airport Check-in
- 11/06：Coffee Shop、Hailing a Ride

需要避开这些主题，创作 2 段新的旅行/日常口语对话。

可选新主题：
1. Booking a Tour / Joining a Guided Tour（预订一日游/参加旅行团）
2. At a Train Station / Buying Train Tickets（火车站买票）
3. Checking Out of a Hotel（酒店退房）
4. At a Pharmacy / Buying Medicine（药店买药）
5. Ordering Takeout / Food Delivery（点外卖）
6. At a Grocery Store / Supermarket（超市购物）
7. Making a Phone Call / Asking to Speak to Someone（打电话找人）
8. At a Post Office / Sending a Package（邮局寄包裹）

选两个：
1. Checking Out of a Hotel（酒店退房）— 旅行场景，与 Check-in 对应但未出现过
2. Ordering Takeout / Food Delivery（点外卖）— 日常口语，实用

开始撰写 2 段对话，保持简洁，附重点词汇。`;
  // 唤醒消息里的清单是**已发出的两段对话**（Hotel Check-in / Renting a Car 等），
  // 与上面那些候选主题零重合 —— 这正是旧判据分不出来的地方。
  const wake = cronWake([
    '1. [2026-11-12 09:58] 以下是今天的两段英语口语对话：Dialogue 1: Hotel Check-in — Confirming Reservation and Room Preferences',
    '2. [2026-11-11 10:33] Dialogue 1: Buying Attraction Tickets — Inquiring About Prices and Opening Hours',
    '3. [2026-11-10 09:54] Dialogue 1: Asking for Directions — Finding the Way to a Landmark',
  ]);
  expect(isCronThinkingRestatementSegment(selfPlanned, wake)).toBe(false);

  // 同一段，唤醒消息缺省（拿不到比对源）时也不判 —— 宁漏勿误：漏渲染一段誊抄
  // 只是啰嗦，误杀正常思考是功能缺失。
  expect(isCronThinkingRestatementSegment(selfPlanned)).toBe(false);
});

test('cron thinking restatement: content gate blocks only rows that really reappear in the wake message', () => {
  // 编号行看起来像清单，但唤醒消息里一条都没有 → 不判誊抄。
  const invented = `先看看有什么可写：
1. 面试自我介绍
2. 电话预约看医生
3. 退货换货
4. 投诉噪音邻居
后面按这个顺序写两段。`;
  const unrelatedWake = cronWake(['1. [2026-11-12 09:58] Hotel Check-in — Confirming Reservation']);
  expect(isCronThinkingRestatementSegment(invented, unrelatedWake)).toBe(false);

  // 同样形状，但唤醒消息里逐条摆着这些行 → 判誊抄（真抄了）。
  const copiedWake = cronWake([
    '1. 面试自我介绍',
    '2. 电话预约看医生',
    '3. 退货换货',
    '4. 投诉噪音邻居',
  ]);
  expect(isCronThinkingRestatementSegment(invented, copiedWake)).toBe(true);
});

// ── 引导句路径（2026-11-10 补，zskjyxgs 机 e3f78708 15:20 轮实证）──────────────
// 誊抄段后面混排大段新搜索结果时，编号行占比被稀释到 29%（<40% 阈值）漏判；
// 但「已发送过的内容（避免重复）：」引导句 + ≥3 编号行的指纹仍在 → 命中。

test('cron thinking restatement: cue phrase + 3+ numbered lines hits even when diluted below the 40% ratio', () => {
  // zskjyxgs 机 15:20 轮第 4 段实 形态：誊抄 5 行清单 + 12 行新候选混排，占比 29%。
  const diluted = `我需要找到3条没有在历史记录中出现过的娱乐新闻。让我再搜索更多。

已发送过的内容（避免重复）：
1. 第39届金鸡奖开幕（黄晓明赵丽颖点亮金鸡）、费加罗风尚盛典红毯（赵雅芝李若彤）、王源舞台战袍
2. 广电总局微短剧专项治理、谭松韵谈演员价值、星辰大海青年演员名单
3. 迪丽热巴不买房不买车住酒店、孟子义遭尾随跟车、明星扎堆常州
4. 乔欣被曝在美国生子、林允行程满档喊找工作、悲伤逆流成河重映
5. 厉娜凭后会友期翻红、陆翊深夜发长文回应写序风波、刘宇宁直播透露拍戏录歌

从搜索结果中可以找到：
- 梁家辉深夜独自坐高铁参加金鸡奖（未发送过）
- 闫桉和张月在费加罗红毯上互相让C位（未发送过）
- 首尔烤肉店偶遇EXO聚餐（未发送过）
- 工作人员晒与易烊千玺合照（未发送过）
- 刘亦菲素颜晒酒店欢迎卡（未发送过）
- 霉霉与Karlie Kloss同看酋长队比赛（未发送过）
- 《持械入宋》突破120亿播放量（未发送过，但和之前的微短剧话题有些重叠）`;
  const dilutedWake = cronWake([
    '1. 第39届金鸡奖开幕（黄晓明赵丽颖点亮金鸡）、费加罗风尚盛典红毯（赵雅芝李若彤）、王源舞台战袍',
    '2. 广电总局微短剧专项治理、谭松韵谈演员价值、星辰大海青年演员名单',
    '3. 迪丽热巴不买房不买车住酒店、孟子义遭尾随跟车、明星扎堆常州',
    '4. 乔欣被曝在美国生子、林允行程满档喊找工作、悲伤逆流成河重映',
    '5. 厉娜凭后会友期翻红、陆翊深夜发长文回应写序风波、刘宇宁直播透露拍戏录歌',
  ]);
  expect(isCronThinkingRestatementSegment(diluted, dilutedWake)).toBe(true);

  // qwen 英文措辞（1109 fengyan 机实录：Already sent / Previously covered）。
  const englishCue = `I need to find fresh topics. Let me check the history first.

Already sent:
1. topic A about the award ceremony
2. topic B about the red carpet
3. topic C about the hotel living

Then I will search for something new today and verify timestamps.`;
  const englishWake = cronWake([
    '1. topic A about the award ceremony',
    '2. topic B about the red carpet',
    '3. topic C about the hotel living',
  ]);
  expect(isCronThinkingRestatementSegment(englishCue, englishWake)).toBe(true);
  expect(isCronThinkingRestatementSegment(
    'Previously covered:\n1. topic about the awards show\n2. topic about the red carpet\n3. topic about the hotel living\nLet me search more.',
    cronWake([
      '1. topic about the awards show',
      '2. topic about the red carpet',
      '3. topic about the hotel living',
    ]),
  )).toBe(true);

  // 引导句在但编号行不足 3 行：占比路径和引导句路径都不中（原 2 行枚举语义不变）。
  expect(isCronThinkingRestatementSegment('已发送过的：\n1. 甲\n2. 乙\n我再搜新的。')).toBe(false);

  // 无引导句、低占比、≥3 编号行：两条路径都不中（正常混排思考）。
  const noCueLowRatio = `三个候选方向：
1. 查票房数字
2. 确认演员原话
3. 核对发布时间
接下来逐条核实，先查北美票房的准确数字和对比基准，确认首周末三天的统计口径。
再确认三位演员的采访原话，避免把网友的二次演绎当成现场实录。
最后检查两条的发布时间是否都在今天以内，不能拿昨天的旧闻充数。
如果三条都核实不过关，就退回搜索结果里再挑两个备选。`;
  expect(isCronThinkingRestatementSegment(noCueLowRatio, cronWake(['1. 查票房数字', '2. 确认演员原话', '3. 核对发布时间']))).toBe(false);
});

test('isScheduledTaskTurn: only cron wake messages open the gate, plain turns do not', () => {
  const { wake, thinking } = cronRunMessageFactory();
  const cronTurn = { id: 't1', userMessage: wake('run-1', 1_000), assistantItems: [{ type: 'assistant' as const, message: thinking(1_000) }] };
  expect(isScheduledTaskTurn(cronTurn)).toBe(true);

  const plainTurn = {
    id: 't2',
    userMessage: { id: 'u1', type: 'user', content: '帮我查个新闻', timestamp: 1_000 } as CoworkMessage,
    assistantItems: [],
  };
  expect(isScheduledTaskTurn(plainTurn)).toBe(false);
  expect(isScheduledTaskTurn({ id: 't3', userMessage: null, assistantItems: [] })).toBe(false);
});

const canvasResult = (content: string, metadata: Record<string, unknown> = {}): CoworkMessage => ({
  id: 'widget-result',
  type: 'tool_result',
  content,
  timestamp: 1,
  metadata: { toolUseId: 'call-widget', ...metadata },
});

const CANVAS_URL = '/__openclaw__/canvas/documents/cv_abc/index.html';

// The raw show_widget tool result uses `kind` + `view`, while the Gateway's
// assistant-history projection uses `type` + `preview`. Both must be recognized.
test('parseCanvasWidgetPayload: accepts the raw show_widget canvas tool result', () => {
  const payload = parseCanvasWidgetPayload(canvasResult(JSON.stringify({
    kind: 'canvas',
    view: { id: 'cv_abc', url: CANVAS_URL },
    presentation: { target: 'assistant_message', title: '流程图', sandbox: 'scripts', preferredHeight: 420 },
    text: `Widget hosted at ${CANVAS_URL}`,
  })));
  expect(payload).toEqual({
    url: CANVAS_URL,
    viewId: 'cv_abc',
    title: '流程图',
    preferredHeight: 420,
  });
});

test('parseCanvasWidgetPayload: accepts the Gateway canvas history projection', () => {
  const payload = parseCanvasWidgetPayload(canvasResult(JSON.stringify({
    type: 'canvas',
    preview: { kind: 'canvas', url: CANVAS_URL, viewId: 'cv_abc', title: 'Chart', preferredHeight: 320 },
  })));
  expect(payload).toEqual({
    url: CANVAS_URL,
    viewId: 'cv_abc',
    title: 'Chart',
    preferredHeight: 320,
  });
});

test('parseCanvasWidgetPayload: unwraps receipt text and falls back to metadata.toolResult', () => {
  const json = JSON.stringify({ kind: 'canvas', view: { id: 'cv_abc', url: CANVAS_URL } });
  expect(parseCanvasWidgetPayload(canvasResult(`Tool result:\n${json}\n-- end --`))?.url).toBe(CANVAS_URL);
  expect(parseCanvasWidgetPayload(canvasResult('', { toolResult: json }))?.url).toBe(CANVAS_URL);
});

test('parseCanvasWidgetPayload: unwraps a tool_call proxy result for show_widget', () => {
  const inner = {
    kind: 'canvas',
    view: { id: 'cv_proxy', url: CANVAS_URL },
    presentation: { title: '代理流程图', sandbox: 'scripts' },
    text: `Widget hosted at ${CANVAS_URL}`,
  };
  const wrapped = JSON.stringify({
    tool: {
      id: 'openclaw:core:show_widget',
      name: 'show_widget',
      description: 'Visual helps? Make widget. Do not wait for ask.',
    },
    result: {
      content: [{ type: 'text', text: JSON.stringify(inner) }],
      details: inner,
    },
  });
  const payload = parseCanvasWidgetPayload(canvasResult(wrapped));
  expect(payload?.url).toBe(CANVAS_URL);
  expect(payload?.viewId).toBe('cv_proxy');
  expect(payload?.title).toBe('代理流程图');
});

test('parseCanvasWidgetPayload: unwraps nested JSON text when details are absent', () => {
  const inner = { kind: 'canvas', view: { id: 'cv_text', url: CANVAS_URL } };
  const wrapped = JSON.stringify({
    result: { content: [{ type: 'text', text: JSON.stringify(inner) }] },
  });
  expect(parseCanvasWidgetPayload(canvasResult(wrapped))?.url).toBe(CANVAS_URL);
});

test('parseCanvasWidgetPayload: ignores tool_describe output that only names show_widget', () => {
  const described = JSON.stringify({
    id: 'openclaw:core:show_widget',
    name: 'show_widget',
    description: 'Visual helps? Make widget. Do not wait for ask.',
    input: '{ title: string; widget_code: string }',
  });
  expect(parseCanvasWidgetPayload(canvasResult(described))).toBeNull();
});

test('parseCanvasWidgetPayload: rejects non-canvas results and unsafe document URLs', () => {
  expect(parseCanvasWidgetPayload(canvasResult('plain tool output'))).toBeNull();
  expect(parseCanvasWidgetPayload(canvasResult(JSON.stringify({ kind: 'widget' })))).toBeNull();
  expect(parseCanvasWidgetPayload(canvasResult(JSON.stringify({
    kind: 'canvas', view: { id: 'x', url: 'https://example.com/index.html' },
  })))).toBeNull();
  expect(parseCanvasWidgetPayload(canvasResult(JSON.stringify({
    kind: 'canvas', view: { id: 'x', url: '/__openclaw__/canvas/documents/../secrets/index.html' },
  })))).toBeNull();
  expect(parseCanvasWidgetPayload(canvasResult(JSON.stringify({
    type: 'canvas', preview: { kind: 'chart', url: CANVAS_URL },
  })))).toBeNull();
});

// ── [embed ...] 短代码：引擎的卡片锚点（2026-11-11）────────────────────────────

test('splitAssistantContentByCanvasEmbeds: anchors the card where the model put the marker', () => {
  const content = [
    '用户登录流程图已生成，包含以下完整流程：',
    '',
    '[embed ref="cv_1a432dd8" title="用户登录流程图" height="520" /]',
    '',
    '流程图涵盖了从「开始」到「登录完成」的完整链路：',
  ].join('\n');

  const segments = splitAssistantContentByCanvasEmbeds(content);
  expect(segments.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text']);
  const canvas = segments[1];
  if (canvas.kind !== 'canvas') throw new Error('expected canvas segment');
  expect(canvas.payload.url).toBe('/__openclaw__/canvas/documents/cv_1a432dd8/index.html');
  expect(canvas.payload.viewId).toBe('cv_1a432dd8');
  expect(canvas.payload.title).toBe('用户登录流程图');
  expect(canvas.payload.preferredHeight).toBe(520);
  expect(segments[0]).toEqual({ kind: 'text', text: '用户登录流程图已生成，包含以下完整流程：' });
  expect(segments[2]).toEqual({ kind: 'text', text: '流程图涵盖了从「开始」到「登录完成」的完整链路：' });
});

test('splitAssistantContentByCanvasEmbeds: accepts url form and the paired block form', () => {
  const urlForm = splitAssistantContentByCanvasEmbeds(
    'before\n[embed url="/__openclaw__/canvas/documents/cv_url/index.html" /]\nafter',
  );
  expect(urlForm.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text']);

  const blockForm = splitAssistantContentByCanvasEmbeds(
    'before\n[embed ref="cv_block" title="块"]ignored body[/embed]\nafter',
  );
  expect(blockForm.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text']);
});

// 2026-11-18（会话 ee1131d2）：模型写成 HTML 风格的 `/>` 结尾（漏 `]`），原文露出、卡片堆到上方。
test('splitAssistantContentByCanvasEmbeds: tolerates HTML-style `/>` and `/>]` endings', () => {
  const content = [
    '先看整体架构。',
    '',
    '[embed ref="cv_786e71e7" title="电商系统整体架构" height="548" />',
    '',
    '**接入层**是四类客户端。',
    '',
    '[embed ref="cv_e03cf81f" title="订单状态流转" height="520" />]',
    '',
    '待支付是唯一中间态。',
  ].join('\n');
  const segments = splitAssistantContentByCanvasEmbeds(content);
  expect(segments.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text', 'canvas', 'text']);
  const [, first, middle, second] = segments;
  if (first.kind !== 'canvas' || second.kind !== 'canvas' || middle.kind !== 'text') {
    throw new Error('unexpected segment kinds');
  }
  expect(first.payload.viewId).toBe('cv_786e71e7');
  expect(first.payload.title).toBe('电商系统整体架构');
  expect(first.payload.preferredHeight).toBe(548);
  expect(second.payload.viewId).toBe('cv_e03cf81f');
  expect(middle.text).toBe('**接入层**是四类客户端。');
  expect(segments.some(segment => segment.kind === 'text' && segment.text.includes('[embed'))).toBe(false);
});

// 2026-11-23 实测：模型把结尾写成 `height="520" /"]`（多一个引号），标记原文露出、图不显示。
test('splitAssistantContentByCanvasEmbeds: tolerates stray characters before the closing bracket', () => {
  const content = [
    '结构如下。',
    '',
    '[embed ref="cv_62c15c156cbb46d7a1c48612075501e9" title="Multi-Head Attention 结构" height="520" /"]',
    '',
    '每个 Head 并行计算。',
    '',
    '[embed ref="cv_abc123" title="缩放点积" ]',
  ].join('\n');
  const segments = splitAssistantContentByCanvasEmbeds(content);
  expect(segments.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text', 'canvas']);
  const [, first, , second] = segments;
  if (first.kind !== 'canvas' || second.kind !== 'canvas') throw new Error('unexpected segment kinds');
  expect(first.payload.viewId).toBe('cv_62c15c156cbb46d7a1c48612075501e9');
  expect(first.payload.title).toBe('Multi-Head Attention 结构');
  expect(first.payload.preferredHeight).toBe(520);
  expect(second.payload.viewId).toBe('cv_abc123');
  expect(segments.some(segment => segment.kind === 'text' && segment.text.includes('[embed'))).toBe(false);
});
// 2026-11-19 实测：模型写出中文弯引号 `ref=“cv_…”`，旧解析器只认 ASCII 引号，标记原文露出。
test('splitAssistantContentByCanvasEmbeds: accepts curly and full-width quotes in attributes', () => {
  const content = [
    '先看走势。',
    '',
    '[embed ref=“cv_1fdd715af6c74c92a2d6ae6c7c16e3f2” title=“各月营收折线图” height=“340” /]',
    '',
    '从 1 月的 320 万到 11 月的 1240 万。',
    '',
    "[embed ref=＂cv_6c260336＂ title=‘季度营收’ /]",
  ].join('\n');
  const segments = splitAssistantContentByCanvasEmbeds(content);
  expect(segments.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text', 'canvas']);
  const [, first, , second] = segments;
  if (first.kind !== 'canvas' || second.kind !== 'canvas') throw new Error('unexpected segment kinds');
  expect(first.payload.viewId).toBe('cv_1fdd715af6c74c92a2d6ae6c7c16e3f2');
  expect(first.payload.title).toBe('各月营收折线图');
  expect(first.payload.preferredHeight).toBe(340);
  expect(second.payload.viewId).toBe('cv_6c260336');
  expect(second.payload.title).toBe('季度营收');
  expect(segments.some(segment => segment.kind === 'text' && segment.text.includes('[embed'))).toBe(false);
});

test('splitAssistantContentByCanvasEmbeds: keeps examples inside code fences as literal text', () => {
  const content = [
    '示例：',
    '```',
    '[embed ref="cv_demo" title="demo" /]',
    '```',
  ].join('\n');
  const segments = splitAssistantContentByCanvasEmbeds(content);
  expect(segments).toHaveLength(1);
  expect(segments[0].kind).toBe('text');
  expect(segments[0].kind === 'text' && segments[0].text).toContain('[embed ref="cv_demo"');
});

test('splitAssistantContentByCanvasEmbeds: ignores unsafe urls and non-assistant targets', () => {
  expect(splitAssistantContentByCanvasEmbeds('[embed url="https://evil.example/a.html" /]'))
    .toEqual([{ kind: 'text', text: '[embed url="https://evil.example/a.html" /]' }]);
  expect(splitAssistantContentByCanvasEmbeds('[embed ref="cv_x" target="control_ui" /]'))
    .toEqual([{ kind: 'text', text: '[embed ref="cv_x" target="control_ui" /]' }]);
  expect(splitAssistantContentByCanvasEmbeds(
    '[embed url="/__openclaw__/canvas/documents/../x/index.html" /]',
  )).toHaveLength(1);
});

// 2026-11-27 诊断包 a61e84ae：qwen3.6-plus 丢了 embed 外壳，正文只写了裸 `[cv_…]`，id 原文露在界面上。
const BARE_REF_ID = 'cv_a6c6d42c09e6465cbadbdc25ab8d9ce6';

test('splitAssistantContentByCanvasEmbeds: renders a bare `[cv_…]` ref as a card', () => {
  const content = `以下是四个一线城市1-6月的销量对比：\n\n[${BARE_REF_ID}]\n\n从数据可以看出：\n- **深圳4月**以19万件领跑`;
  const segments = splitAssistantContentByCanvasEmbeds(content);
  expect(segments.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text']);
  const card = segments[1];
  if (card.kind !== 'canvas') throw new Error('expected canvas segment');
  expect(card.payload.viewId).toBe(BARE_REF_ID);
  expect(card.payload.url).toBe(`/__openclaw__/canvas/documents/${BARE_REF_ID}/index.html`);
  expect(segments.some(segment => segment.kind === 'text' && segment.text.includes('cv_'))).toBe(false);
  expect(stripCanvasEmbedMarkers(content)).not.toContain('cv_');
});

test('splitAssistantContentByCanvasEmbeds: leaves non-id brackets, markdown links, code and fences alone', () => {
  for (const content of [
    '编造的 [cv_placeholder] 不是卡片',
    `[${BARE_REF_ID}](https://example.com) 是链接`,
    `[${BARE_REF_ID}]: https://example.com`,
    `行内代码 \`[${BARE_REF_ID}]\``,
    `示例：\n\`\`\`\n[${BARE_REF_ID}]\n\`\`\``,
  ]) {
    expect(splitAssistantContentByCanvasEmbeds(content)).toEqual([{ kind: 'text', text: content }]);
  }
});

test('splitAssistantContentByCanvasEmbeds: a regular embed and a bare ref in one message both render', () => {
  const other = 'cv_f59bc25069bc4c96a4e92956fdadb9a6';
  const segments = splitAssistantContentByCanvasEmbeds(
    `第一节\n\n[embed ref="${other}" title="图一" /]\n\n第二节\n\n[${BARE_REF_ID}]`,
  );
  expect(segments.map(segment => segment.kind)).toEqual(['text', 'canvas', 'text', 'canvas']);
  const ids = segments.flatMap(segment => (segment.kind === 'canvas' ? [segment.payload.viewId] : []));
  expect(ids).toEqual([other, BARE_REF_ID]);
});

test('stripCanvasEmbedMarkers: removes the shortcode and collapses leftover blank lines', () => {
  const content = '第一段\n\n[embed ref="cv_1" /]\n\n第二段';
  expect(stripCanvasEmbedMarkers(content)).toBe('第一段\n\n第二段');
  expect(stripCanvasEmbedMarkers('没有标记的正文')).toBe('没有标记的正文');
});

// 2026-11-25：引用的卡片流式中也渲染后，正文尾巴上没写完的 `[embed …` 先不露原文。
describe('hidePartialTrailingCanvasEmbed', () => {
  test('cuts an unfinished trailing marker, keeps text before it', () => {
    expect(hidePartialTrailingCanvasEmbed('说明一\n\n[embed ref="cv_0a1')).toBe('说明一');
    expect(hidePartialTrailingCanvasEmbed('说明一 [embed ref="cv_0a1" title="登录流程图" height="5')).toBe('说明一');
  });

  test('cuts shorter prefixes of the marker at the very end', () => {
    for (const tail of ['[', '[e', '[emb', '[embed', '[EMBED', '[c', '[cv', '[cv_', '[cv_a6c6d42c']) {
      expect(hidePartialTrailingCanvasEmbed(`说明一\n\n${tail}`)).toBe('说明一');
    }
    const finished = `说明一\n\n[${BARE_REF_ID}]`;
    expect(hidePartialTrailingCanvasEmbed(finished)).toBe(finished);
  });

  test('keeps completed markers (all endings) untouched', () => {
    for (const marker of ['[embed ref="cv_1" /]', '[embed ref="cv_1" />', '[embed ref="cv_1" /"]']) {
      const content = `说明一\n\n${marker}`;
      expect(hidePartialTrailingCanvasEmbed(content)).toBe(content);
    }
    const twoMarkers = '[embed ref="cv_1" /]\n\n说明\n\n[embed ref="cv_2';
    expect(hidePartialTrailingCanvasEmbed(twoMarkers)).toBe('[embed ref="cv_1" /]\n\n说明');
  });

  test('does not touch ordinary brackets, markers followed by more lines, or fenced examples', () => {
    expect(hidePartialTrailingCanvasEmbed('数组 [1, 2]')).toBe('数组 [1, 2]');
    expect(hidePartialTrailingCanvasEmbed('参见 [链接')).toBe('参见 [链接');
    const brokenThenText = '[embed ref="cv_1"\n后面还有正文';
    expect(hidePartialTrailingCanvasEmbed(brokenThenText)).toBe(brokenThenText);
    const fenced = '示例：\n```\n[embed ref="cv_1';
    expect(hidePartialTrailingCanvasEmbed(fenced)).toBe(fenced);
  });
});

test('resolveCanvasEmbedPayload: maps a name-based ref to the real show_widget card', () => {
  const real = {
    url: '/__openclaw__/canvas/documents/cv_f59bc25069bc4c96a4e92956fdadb9a6/index.html',
    viewId: 'cv_f59bc25069bc4c96a4e92956fdadb9a6',
    title: '用户登录流程图',
  };
  const sources = [{
    payload: real,
    aliases: getCanvasWidgetAliases({ tool: 'show_widget', args: { name: 'login_flow', title: '用户登录流程图' } }),
  }];
  const [byName] = splitAssistantContentByCanvasEmbeds('[embed ref="login_flow" title="用户登录流程图" height="780" /]');
  const [byId] = splitAssistantContentByCanvasEmbeds('[embed ref="cv_f59bc25069bc4c96a4e92956fdadb9a6" height="780" /]');
  if (byName.kind !== 'canvas' || byId.kind !== 'canvas') throw new Error('expected canvas segments');

  const fromName = resolveCanvasEmbedPayload(byName.payload, sources);
  const fromId = resolveCanvasEmbedPayload(byId.payload, sources);
  expect(fromName?.url).toBe(real.url);
  expect(fromName?.viewId).toBe(real.viewId);
  expect(fromName?.preferredHeight).toBe(780);
  expect(fromId?.viewId).toBe(real.viewId);
});

test('resolveCanvasEmbedPayload: drops unknown non-id refs instead of rendering a 404 card', () => {
  const [segment] = splitAssistantContentByCanvasEmbeds('[embed ref="login_flow_main" title="别的图" /]');
  if (segment.kind !== 'canvas') throw new Error('expected canvas segment');
  expect(resolveCanvasEmbedPayload(segment.payload, [])).toBeNull();
});

// 2026-12-08（诊断包 4e27a36c）：数据平台那一轮零 show_widget，正文照抄上一轮的 view.id。
// 原先「真实 id 形态」一律当引用历史图放行，新标题配旧图（公司层级图）。
test('resolveCanvasEmbedPayload: drops a real view.id that this turn did not produce', () => {
  const previousTurnId = 'cv_9d21f650fe914b9fad68b25f9606785d';
  const [segment] = splitAssistantContentByCanvasEmbeds(
    `[embed ref="${previousTurnId}" title="数据平台五层能力分层图" height="420" /]`,
  );
  if (segment.kind !== 'canvas') throw new Error('expected canvas segment');
  expect(resolveCanvasEmbedPayload(segment.payload, [])).toBeNull();
  // 本轮有别的卡片、但都对不上时同样不渲染。
  const otherId = 'cv_a229caa730a648bf9ca63e1ed0f2cd53';
  expect(resolveCanvasEmbedPayload(segment.payload, [{
    payload: { url: `/__openclaw__/canvas/documents/${otherId}/index.html`, viewId: otherId, title: '别的图' },
    aliases: ['别的图'],
  }])).toBeNull();
});

// 2026-11-25（会话 5971c6c1「缅甸呢」）：本轮没调 show_widget，正文写了
// `[embed ref="cv_placeholder" …]`。只看 `cv_` 前缀会把它当真实文档 → 404 卡片。
test('resolveCanvasEmbedPayload: drops fabricated cv_-prefixed refs that are not real document ids', () => {
  for (const ref of ['cv_placeholder', 'cv_abc123', 'cv_new_fix_2026']) {
    const [segment] = splitAssistantContentByCanvasEmbeds(`[embed ref="${ref}" title="缅甸分区最佳出行月份" height="340" /]`);
    if (segment.kind !== 'canvas') throw new Error('expected canvas segment');
    expect(resolveCanvasEmbedPayload(segment.payload, [])).toBeNull();
  }
});

// 2026-11-27（诊断包 050614b3）：模型把 `cv_00beba53ce064b52aae…` 抄成 `cv_00beba53ce064b52eaa…`。
// 错 id 形态合法，原先被当「引用历史图」放行 → Canvas document HTTP 404 空白卡片。
test('resolveCanvasEmbedPayload: maps a mistyped view.id back to this turn\'s card', () => {
  const realId = 'cv_00beba53ce064b52aae55466be63b30d';
  const otherId = 'cv_a229caa730a648bf9ca63e1ed0f2cd53';
  const sources = [
    {
      payload: { url: `/__openclaw__/canvas/documents/${otherId}/index.html`, viewId: otherId, title: '一年中什么时候买最便宜' },
      aliases: ['promo-price-timeline', '一年中什么时候买最便宜'],
    },
    {
      payload: { url: `/__openclaw__/canvas/documents/${realId}/index.html`, viewId: realId, title: '下单前四步自查' },
      aliases: ['order-checklist-flow', '下单前四步自查'],
    },
  ];
  const typoId = 'cv_00beba53ce064b52eaa55466be63b30d';
  // 带标题（现场原文）与不带标题都要映射回去。
  for (const marker of [
    `[embed ref="${typoId}" title="下单前四步自查" height="300" />`,
    `[embed ref="${typoId}" height="300" /]`,
  ]) {
    const [segment] = splitAssistantContentByCanvasEmbeds(marker);
    if (segment.kind !== 'canvas') throw new Error('expected canvas segment');
    const resolved = resolveCanvasEmbedPayload(segment.payload, sources);
    expect(resolved?.viewId).toBe(realId);
    expect(resolved?.url).toBe(`/__openclaw__/canvas/documents/${realId}/index.html`);
    expect(resolved?.preferredHeight).toBe(300);
  }
  // 与本轮卡片都差很远的真实 id 不会被误映射，也不再当「引用历史图」放行（诊断包 4e27a36c）。
  const historyId = 'cv_e940905e6906474081e73a9a68591aa4';
  const [history] = splitAssistantContentByCanvasEmbeds(`[embed ref="${historyId}" /]`);
  if (history.kind !== 'canvas') throw new Error('expected canvas segment');
  expect(resolveCanvasEmbedPayload(history.payload, sources)).toBeNull();
});

// 2026-11-20 测试包实锤：「查看（」——命令里抠出来的 target 只剩一个全角开括号，
// 文件名整段丢了。两个入口（文件工具取 basename、shell 命令抽路径）都要挡住残片，
// 挡住之后退回泛化文案，而不是把半个符号当文件名显示。
test('tool activity text never shows a punctuation-only target fragment', () => {
  // 文件工具：basename 剥完只剩开括号 → 退回「相关内容」。
  expect(getToolActivityText('read', { path: '/Users/x/project/（' }, 'completed'))
    .toBe('查看 相关内容');
  // shell：引号里是中文括号开头的残片 → 不当目标。
  expect(getToolActivityText('exec', { command: 'cat "（"' }, 'completed'))
    .toBe('查看 相关内容');
  // 展开态步骤行摘要同样不留残片。
  expect(getToolStepDisplay('read', { file_path: '/Users/x/project/（' }).summary).toBeNull();
});

test('bracket stripping never rewrites a real filename', () => {
  // 成对括号是文件名本身的一部分，必须原样保留——改写文件名比显示半个括号更糟。
  expect(getToolActivityText('read', { path: '/(2026) 年度报告.pdf' }, 'completed'))
    .toBe('查看 (2026) 年度报告.pdf');
  expect(getToolActivityText('read', { path: '/(扫描件) 合同.pdf' }, 'completed'))
    .toBe('查看 (扫描件) 合同.pdf');
  // 包裹用的引号才是噪声。
  expect(getToolActivityText('exec', { command: 'cat "报告.pdf"' }, 'completed'))
    .toBe('查看 报告.pdf');
});

// ── 2026-11-25 报障（你好-3c7bcb2d）「视频生成轮底部没模型名」回归 ──────────────
// 引擎 system-prompt 契约要求模型最终回复自带 MEDIA: 行 + markdown 文件链接，
// 与「引擎补的重复播报行」同貌。旧判据把整条真实最终回复吞掉（正文+meta 行
// 全没）。豁免口径：剥掉播报壳（MEDIA token / 文件链接 / 裸路径 / 播报短语）
// 后还有实质文字的不吞；只剩空壳的照旧吞。
const createVideoArtifact = (id: string, filePath: string): Artifact => ({
  id,
  messageId: `${id}-msg`,
  sessionId: 'session-video-test',
  type: 'video',
  title: 'generated video',
  content: '',
  filePath,
  createdAt: 1,
});

const createAssistantVideoReply = (id: string, content: string): CoworkMessage => ({
  id,
  type: 'assistant',
  content,
  timestamp: 1,
  metadata: { model: 'deepseek-v4.1-flash-1017' },
});

const VIDEO_REPLY_ARTIFACT = createVideoArtifact(
  'art-video-1',
  '/Users/limengke/NextWork/project/generated-video-20261125-100943-1.mp4',
);

test('real final video reply with MEDIA token and file link is not swallowed', () => {
  // 报障原样复刻：模型总结 + MEDIA 行 + 文件链接，全都要展示（含 meta 行模型名）。
  const message = createAssistantVideoReply('msg-final', [
    '视频已经生成好了，画面是竖屏 9:16、时长 8 秒、带同步人声：',
    '',
    '- 场景：阳光充足的温暖房间，一位扎双马尾、穿浅粉色连衣裙的中国小女孩对着镜头甜笑唱歌',
    '- 歌词：「我爱你，爱着你，就像老鼠爱大米」',
    '',
    'MEDIA:/Users/limengke/NextWork/project/generated-video-20261125-100943-1.mp4',
    '',
    '[generated-video-20261125-100943-1.mp4](file:///Users/limengke/NextWork/project/generated-video-20261125-100943-1.mp4)',
    '',
    '如果需要调整，比如换成横屏、加长到 12 秒，告诉我方向。',
  ].join('\n'));
  expect(isDuplicateGeneratedVideoAssistantMessage(message, [VIDEO_REPLY_ARTIFACT])).toBe(false);
});

test('pure video announcement shell is still swallowed', () => {
  // 引擎/工具补的重复播报行：只有播报短语 + 文件链接，剥完是空壳，照旧吞。
  expect(isDuplicateGeneratedVideoAssistantMessage(
    createAssistantVideoReply(
      'msg-announce',
      '视频已生成：\n[generated-video-20261125-100943-1.mp4](file:///Users/limengke/NextWork/project/generated-video-20261125-100943-1.mp4)',
    ),
    [VIDEO_REPLY_ARTIFACT],
  )).toBe(true);

  // 只有 MEDIA token 行的空壳同样吞。
  expect(isDuplicateGeneratedVideoAssistantMessage(
    createAssistantVideoReply(
      'msg-media-token-only',
      'MEDIA:/Users/limengke/NextWork/project/generated-video-20261125-100943-1.mp4',
    ),
    [VIDEO_REPLY_ARTIFACT],
  )).toBe(true);
});

test('video reply not referencing the artifact path is never swallowed', () => {
  // 正文提的是别的视频路径，与本轮 artifact 无关，判据前置就返回 false。
  expect(isDuplicateGeneratedVideoAssistantMessage(
    createAssistantVideoReply(
      'msg-other-path',
      '视频已生成 [other.mp4](file:///Users/limengke/other.mp4)',
    ),
    [VIDEO_REPLY_ARTIFACT],
  )).toBe(false);
});

// 2026-11-25 线上 1.1.43：「周报草稿」定时任务的后台结果落进会话，消息底部
// 模型名位置显示字面量「automation-result」——不在模型列表里，是引擎记账标记。
// 入口（openclawHistory.extractGatewayHistoryEntry）拦的是新回灌的行；已经落库的
// 旧脏值不会再走回灌，只有展示层能兜住，所以这里直测 getMessageModelLabel。
test('never renders the automation-result background completion marker as a model name', () => {
  expect(getMessageModelLabel({ model: 'automation-result' })).toBeNull();
  // 前两代记账标记同样不许漏。
  expect(getMessageModelLabel({ model: 'delivery-mirror' })).toBeNull();
  expect(getMessageModelLabel({ model: 'gateway-injected' })).toBeNull();
  // 真实模型名照常显示（provider 前缀只留末段）。
  expect(getMessageModelLabel({ model: 'lobsterai-server/qwen3.6-plus' })).toBe('qwen3.6-plus');
});

// ── 2026-12-03 失败收尾的回合也要显示模型名 ──────────────────────────────
// 用户反馈「底下失败的时候没显示模型名称」。现场（诊断包「docx 简述周五北京天气-超时无
// 模型名」）：那一轮只有思考段、没有正文就超时了。模型名只在正文段创建时写入消息，
// 思考段不带 —— 所以最后一条助手消息没有模型名。主进程现在把这一轮的模型记在超时
// 报错条上，这里负责把它取出来当回退。
const systemItem = (metadata: Record<string, unknown>, content = ''): ConsolidatedItem => ({
  type: 'system',
  message: { id: `sys-${Math.random()}`, type: 'system', content, timestamp: 1, metadata } as never,
});

test('failure display model reads the model from the error notice in this turn', () => {
  const items: ConsolidatedItem[] = [
    systemItem({ error: '这一轮没有跑完，也没有产出任何结果…', isError: true, model: 'lobsterai-server/qwen3.6-plus' }),
  ];
  // 与 getMessageModelLabel 同口径：带 provider 前缀时只显示模型名那一段。
  expect(collectTurnFailureDisplayModel(items)).toBe('qwen3.6-plus');
});

test('failure display model returns null when the turn has no error notice carrying a model', () => {
  // 只有思考段的回合（修复前主进程落的报错条不带 model）：没有可回退的值。
  expect(collectTurnFailureDisplayModel([])).toBeNull();
  // 普通系统通知（不带 error）不算报错条，即使带了 model 也不取。
  expect(collectTurnFailureDisplayModel([systemItem({ model: 'qwen3.6-plus' })])).toBeNull();
  // 报错条没记模型。
  expect(collectTurnFailureDisplayModel([
    systemItem({ error: '出错了', isError: true }),
  ])).toBeNull();
  // 引擎的记账标记不是模型名，不能拿来显示。
  expect(collectTurnFailureDisplayModel([
    systemItem({ error: '出错了', isError: true, model: 'delivery-mirror' }),
  ])).toBeNull();
});

test('failure display model prefers the last error notice in the turn', () => {
  // 一轮里可能有多条报错（例如先引擎兜底条、后真因条）：取最后一条带模型的。
  const items: ConsolidatedItem[] = [
    systemItem({ error: '第一条', isError: true, model: 'deepseek-v4.1-flash-1017' }),
    systemItem({ error: '第二条', isError: true, model: 'qwen3.6-plus' }),
  ];
  expect(collectTurnFailureDisplayModel(items)).toBe('qwen3.6-plus');
});
