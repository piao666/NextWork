import { expect, test, vi } from 'vitest';

import type { CoworkMessage } from '../../../coworkStore';
import {
  type OpenClawThinkingReconciliationStore,
  reconcileOpenClawThinkingBlocks,
} from './reconciliation';

const createMessage = (
  id: string,
  type: CoworkMessage['type'],
  content: string,
  metadata: CoworkMessage['metadata'] = {},
): CoworkMessage => ({
  id,
  type,
  content,
  metadata,
  timestamp: Number(id.replace(/\D/g, '')) || 1,
});

const createStore = (initialMessages: CoworkMessage[], pageSize = Number.POSITIVE_INFINITY) => {
  const messages = [...initialMessages];
  let nextId = messages.length + 1;
  const insertMessageBeforeId = vi.fn((
    _sessionId: string,
    beforeMessageId: string,
    payload: Omit<CoworkMessage, 'id' | 'timestamp'>,
  ) => {
    const message = createMessage(`msg-${nextId++}`, payload.type, payload.content, payload.metadata);
    const targetIndex = messages.findIndex((candidate) => candidate.id === beforeMessageId);
    messages.splice(targetIndex < 0 ? messages.length : targetIndex, 0, message);
    return message;
  });
  const addMessage = vi.fn((
    _sessionId: string,
    payload: Omit<CoworkMessage, 'id' | 'timestamp'>,
  ) => {
    const message = createMessage(`msg-${nextId++}`, payload.type, payload.content, payload.metadata);
    messages.push(message);
    return message;
  });
  const updateMessage = vi.fn((
    _sessionId: string,
    messageId: string,
    updates: { content?: string; metadata?: CoworkMessage['metadata'] },
  ) => {
    const message = messages.find((candidate) => candidate.id === messageId);
    if (message) Object.assign(message, updates);
  });
  const store = {
    addMessage,
    insertMessageBeforeId,
    updateMessage,
    // 与真实 CoworkStore.getSession 同语义：调用方传 limit 就回尾部 limit 条，
    // 不传则回尾部 pageSize 条（pageSize 默认 Infinity = 测试里不分页）。
    getSession: (_sessionId: string, limit?: number) => ({
      messages: Number.isFinite(limit)
        ? messages.slice(-(limit as number))
        : Number.isFinite(pageSize) ? messages.slice(-pageSize) : messages,
    }),
  } as unknown as OpenClawThinkingReconciliationStore;

  return { addMessage, insertMessageBeforeId, messages, store, updateMessage };
};

const multiRoundHistory = [
  { role: 'user', content: 'inspect and test' },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'Inspect the source.' },
      { type: 'toolCall', id: 'call-read', name: 'read' },
    ],
  },
  { role: 'toolResult', toolCallId: 'call-read', content: 'source' },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'Run the tests.' },
      { type: 'toolCall', id: 'call-exec', name: 'exec' },
    ],
  },
  { role: 'toolResult', toolCallId: 'call-exec', content: 'ok' },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'Summarize the result.' },
      { type: 'text', text: 'Done.' },
    ],
  },
];

test('preserves multiple thinking boundaries and remains idempotent', () => {
  const { messages, store } = createStore([
    createMessage('msg-1', 'user', 'inspect and test'),
    createMessage('msg-2', 'tool_use', 'Using tool: read', { toolUseId: 'call-read' }),
    createMessage('msg-3', 'tool_result', 'source', { toolUseId: 'call-read' }),
    createMessage('msg-4', 'tool_use', 'Using tool: exec', { toolUseId: 'call-exec' }),
    createMessage('msg-5', 'tool_result', 'ok', { toolUseId: 'call-exec' }),
    createMessage('msg-6', 'assistant', 'Done.', { isFinal: true }),
  ]);
  const messageIdByThinkingKey = new Map<string, string>();
  const options = {
    sessionId: 'session-1',
    historyMessages: multiRoundHistory,
    includeUnanchored: true,
    assistantMessageId: 'msg-6',
    toolUseMessageIdByToolCallId: new Map([
      ['call-read', 'msg-2'],
      ['call-exec', 'msg-4'],
    ]),
    messageIdByThinkingKey,
    store,
    emitMessage: vi.fn(),
    emitMessageUpdate: vi.fn(),
  };

  reconcileOpenClawThinkingBlocks(options);
  reconcileOpenClawThinkingBlocks(options);

  expect(messages.map((message) => message.content)).toEqual([
    'inspect and test',
    'Inspect the source.',
    'Using tool: read',
    'source',
    'Run the tests.',
    'Using tool: exec',
    'ok',
    'Summarize the result.',
    'Done.',
  ]);
  expect(messages.filter((message) => message.metadata?.isThinking)).toHaveLength(3);
  expect([...messageIdByThinkingKey.keys()]).toEqual([
    'tool:call-read:thinking:0',
    'tool:call-exec:thinking:0',
    expect.stringMatching(/^final:thinking:/),
  ]);
});

test('does not duplicate an indexed block after it leaves the paginated session tail', () => {
  const { insertMessageBeforeId, messages, store, updateMessage } = createStore([
    createMessage('msg-1', 'user', 'inspect'),
    createMessage('msg-2', 'tool_use', 'Using tool: read', { toolUseId: 'call-read' }),
  ], 30);
  const messageIdByThinkingKey = new Map<string, string>();
  const options = {
    sessionId: 'session-1',
    historyMessages: multiRoundHistory.slice(0, 2),
    includeUnanchored: false,
    toolUseMessageIdByToolCallId: new Map([['call-read', 'msg-2']]),
    messageIdByThinkingKey,
    store,
    emitMessage: vi.fn(),
    emitMessageUpdate: vi.fn(),
  };

  reconcileOpenClawThinkingBlocks(options);
  const thinkingMessageId = messageIdByThinkingKey.get('tool:call-read:thinking:0');
  // 2026-11-28 起读库窗口是 500 行（RECONCILE_STORE_READ_LIMIT）：要测「带 key 的行
  // 靠 turn 内索引避免重复」，必须让它真的滑出这个窗口，否则是窗口救的场、不是索引。
  // 多推一些（505 行）确保越界，余量留给窗口取值的合理调整。
  for (let index = 0; index < 505; index += 1) {
    messages.push(createMessage(
      `tail-${index + 1}`,
      'tool_result',
      `result ${index + 1}`,
      { toolUseId: `tail-call-${index + 1}` },
    ));
  }
  expect(messages.length - 500).toBeGreaterThan(2); // 思考行（库序 1）确实在窗口之外

  reconcileOpenClawThinkingBlocks(options);

  // 行不在窗口里 → 索引仍命中：不重复建行，按「内容未知」保守回写一次。
  expect(insertMessageBeforeId).toHaveBeenCalledTimes(1);
  expect(messages.filter((message) => message.metadata?.isThinking)).toHaveLength(1);
  expect(updateMessage).toHaveBeenCalledWith(
    'session-1',
    thinkingMessageId,
    expect.objectContaining({ content: 'Inspect the source.' }),
  );
});

test('does not re-insert an indexed block that merely left the 30-row default tail but is still inside the reconcile window', () => {
  // 2026-11-28 诊断包 4ba9b3b2 的另一半：35 行就把思考行挤出默认尾窗的形态，现在
  // 由 500 行读库窗口直接看见原行 —— 不重复、也无需回写（内容/状态/key 都已一致）。
  const { insertMessageBeforeId, messages, store, updateMessage } = createStore([
    createMessage('msg-1', 'user', 'inspect'),
    createMessage('msg-2', 'tool_use', 'Using tool: read', { toolUseId: 'call-read' }),
  ], 30);
  const messageIdByThinkingKey = new Map<string, string>();
  const options = {
    sessionId: 'session-1',
    historyMessages: multiRoundHistory.slice(0, 2),
    includeUnanchored: false,
    toolUseMessageIdByToolCallId: new Map([['call-read', 'msg-2']]),
    messageIdByThinkingKey,
    store,
    emitMessage: vi.fn(),
    emitMessageUpdate: vi.fn(),
  };

  reconcileOpenClawThinkingBlocks(options);
  for (let index = 0; index < 35; index += 1) {
    messages.push(createMessage(
      `tail-${index + 1}`,
      'tool_result',
      `result ${index + 1}`,
      { toolUseId: `tail-call-${index + 1}` },
    ));
  }

  reconcileOpenClawThinkingBlocks(options);

  expect(insertMessageBeforeId).toHaveBeenCalledTimes(1);
  expect(messages.filter((message) => message.metadata?.isThinking)).toHaveLength(1);
  expect(updateMessage).toHaveBeenCalledTimes(0);
});

test('reuses an identical provisional live-stream message and assigns its stable key', () => {
  const provisionalMessage = createMessage(
    'msg-2',
    'assistant',
    'Inspect the source.',
    { isThinking: true, isStreaming: false, isFinal: true },
  );
  const { insertMessageBeforeId, messages, store } = createStore([
    createMessage('msg-1', 'user', 'inspect'),
    provisionalMessage,
    createMessage('msg-3', 'tool_use', 'Using tool: read', { toolUseId: 'call-read' }),
  ]);
  const messageIdByThinkingKey = new Map<string, string>();

  reconcileOpenClawThinkingBlocks({
    sessionId: 'session-1',
    historyMessages: multiRoundHistory.slice(0, 2),
    includeUnanchored: false,
    toolUseMessageIdByToolCallId: new Map([['call-read', 'msg-3']]),
    messageIdByThinkingKey,
    store,
    emitMessage: vi.fn(),
    emitMessageUpdate: vi.fn(),
  });

  expect(insertMessageBeforeId).not.toHaveBeenCalled();
  expect(messages.filter((message) => message.metadata?.isThinking)).toHaveLength(1);
  expect(messageIdByThinkingKey.get('tool:call-read:thinking:0')).toBe('msg-2');
  expect(provisionalMessage.metadata).toMatchObject({
    openclawThinkingAnchorToolCallId: 'call-read',
    openclawThinkingKey: 'tool:call-read:thinking:0',
  });
});

/**
 * 2026-11-28 诊断包 4ba9b3b2（会话「调研今年春节旅游…word和ppt」）：唤醒轮的
 * 工具事件不广播，终态回填一口气插入 46 条工具行，把本轮早先流式落库的 14 条
 * 「无 key 思考行」挤出 getSession 默认的 30 条尾窗。对账在尾窗里找不到同正文的
 * 临时行，10 个块逐个新建 —— 用户看到每段思考重复两遍。
 *
 * 这里按现场结构复刻：无 key 思考行在前，后面堆 46 条回填工具行把它们挤出
 * 尾窗；读库按真实分页（只回尾部 pageSize 条）。窗口够大时必须复用、零新建。
 */
const buildWakeTurnOverflowStore = () => createStore([
  createMessage('msg-1', 'user', '调研今年春节旅游'),
  createMessage('msg-2', 'assistant', 'Inspect the source.', { isThinking: true, isStreaming: false, isFinal: true }),
  // 46 条回填工具行：23 对 tool_use / tool_result，全部排在无 key 思考行之后。
  ...Array.from({ length: 23 }, (_, index) => [
    createMessage(`tool-use-${index}`, 'tool_use', `Using tool: exec`, { toolUseId: `call-${index}` }),
    createMessage(`tool-result-${index}`, 'tool_result', `ok ${index}`, { toolUseId: `call-${index}` }),
  ]).flat(),
  createMessage('msg-final', 'assistant', '已完成，两份材料均为数据咨询风。', { isFinal: true }),
], 30);

test('reuses a keyless live-stream thinking row that was pushed out of the 30-row session tail', () => {
  const { insertMessageBeforeId, messages, store, updateMessage } = buildWakeTurnOverflowStore();
  const messageIdByThinkingKey = new Map<string, string>();

  reconcileOpenClawThinkingBlocks({
    sessionId: 'session-1',
    historyMessages: [{
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Inspect the source.' },
        { type: 'toolCall', id: 'call-0', name: 'exec' },
      ],
    }],
    includeUnanchored: false,
    toolUseMessageIdByToolCallId: new Map([['call-0', 'tool-use-0']]),
    messageIdByThinkingKey,
    store,
    emitMessage: vi.fn(),
    emitMessageUpdate: vi.fn(),
  });

  // 零新建：复用了那条被挤出尾窗的无 key 思考行。
  expect(insertMessageBeforeId).not.toHaveBeenCalled();
  expect(messages.filter((message) => message.metadata?.isThinking)).toHaveLength(1);
  // 复用 = 在原行上补写稳定 key 与锚点（无 key 行的 key 与块不等，需要回写），
  // 并登记进 turn 内索引；后续同轮 reconcile 靠索引命中。
  expect(messageIdByThinkingKey.get('tool:call-0:thinking:0')).toBe('msg-2');
  expect(updateMessage).toHaveBeenCalledTimes(1);
  expect(updateMessage).toHaveBeenCalledWith(
    'session-1',
    'msg-2',
    {
      content: 'Inspect the source.',
      metadata: {
        isThinking: true,
        isStreaming: false,
        isFinal: true,
        openclawThinkingKey: 'tool:call-0:thinking:0',
        openclawThinkingAnchorToolCallId: 'call-0',
      },
    },
  );
  // 复用是原行原地打标，不是另起一条：行数不变（1 user + 1 思考 + 46 工具 + 1 final）。
  expect(messages).toHaveLength(49);
});
