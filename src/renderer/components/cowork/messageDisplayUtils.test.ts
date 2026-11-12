import { expect, test } from 'vitest';

import { CoworkActivityStage } from '../../../shared/cowork/constants';
import type { CoworkMessage } from '../../types/cowork';
import {
  type ActivityChunkEntry,
  buildActivityRenderUnits,
  buildDisplayItems,
  chunkConsolidatedItemsForDisplay,
  collectTurnMediaDisplayModel,
  type ConsolidatedItem,
  COWORK_DETAIL_CONTENT_CLASS,
  formatStructuredText,
  getActivityCurrentActionText,
  getActivityGroupExpandedHeaderLabel,
  getActivityGroupHeaderLabel,
  getActivityRepeatKey,
  getStreamingActivityStatusText,
  getToolActivityDetail,
  getToolActivityText,
  getToolDisplayName,
  getToolInputSummary,
  getToolResultCollapsedDisplay,
  getToolResultDisplay,
  isActivityConsolidatedItem,
  isCronThinkingRestatementSegment,
  isScheduledTaskTurn,
  sliceMessagesForCronRun,
  STRUCTURED_TEXT_FORMAT_MAX_CHARS,
  TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS,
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

// ── 2026-11-06 渲染层修复回归（测试公司内部模型会话 10c9cb10 定案）──────────────

const execToolGroup = (id: string, command: string) => ({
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
  expect(isCronThinkingRestatementSegment(restated)).toBe(true);

  // seq 5 原文（172 字）：纯叙述，零编号行。
  const narrative = 'Let me search for the latest entertainment news. I need to find 2 hot entertainment news items that haven\'t been sent before. Let me search for current entertainment news.';
  expect(isCronThinkingRestatementSegment(narrative)).toBe(false);

  // seq 7 原文（46 字）：一句话。
  expect(isCronThinkingRestatementSegment('Let me search for current entertainment news.')).toBe(false);
});

test('cron thinking restatement segments: normal enumerated thinking stays visible', () => {
  // 普通思考里列两条要点：编号行只有 2 行（< 3），不中闸。
  expect(isCronThinkingRestatementSegment('两个方向都要试：\n1. 先搜热榜\n2. 再搜关键词\n都失败的话就换源。')).toBe(false);

  // 编号行占比不足 40%：清单只占开头一小截，后面是大段分析。
  const mostlyNarrative = `先对齐已发内容：
1. 哥斯拉北美开画
2. 费加罗盛典让C位
接下来逐条核实今天的候选新闻：哥斯拉这条要查北美票房的准确数字和对比基准，费加罗这条要确认三位演员的原话，避免把网友的二次演绎当成现场实录。最后还要检查两条的发布时间是否都在今天以内，不能拿昨天的旧闻充数。`;
  expect(isCronThinkingRestatementSegment(mostlyNarrative)).toBe(false);

  // 空/null 不判。
  expect(isCronThinkingRestatementSegment('')).toBe(false);
  expect(isCronThinkingRestatementSegment(null)).toBe(false);
  expect(isCronThinkingRestatementSegment(undefined)).toBe(false);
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
  expect(isCronThinkingRestatementSegment(diluted)).toBe(true);

  // qwen 英文措辞（1109 fengyan 机实录：Already sent / Previously covered）。
  const englishCue = `I need to find fresh topics. Let me check the history first.

Already sent:
1. topic A about the award ceremony
2. topic B about the red carpet
3. topic C about the hotel living

Then I will search for something new today and verify timestamps.`;
  expect(isCronThinkingRestatementSegment(englishCue)).toBe(true);
  expect(isCronThinkingRestatementSegment('Previously covered:\n1. x\n2. y\n3. z\nLet me search more.')).toBe(true);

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
  expect(isCronThinkingRestatementSegment(noCueLowRatio)).toBe(false);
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
