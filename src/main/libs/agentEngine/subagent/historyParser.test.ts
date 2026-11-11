import { describe, expect, test } from 'vitest';

import { parseSubagentGatewayHistoryMessages } from './historyParser';

const deterministicIds = (): (() => string) => {
  let index = 0;
  return () => `msg-${++index}`;
};

describe('subagent history parser', () => {
  test('emits assistant thinking rows with deterministic ids and isThinking metadata', () => {
    // 生产形态：引擎 chat.history 的稳定消息 id 在 __openclaw.id（llm-core 的
    // AssistantMessage 没有顶层 id）——评审实测 d53675a8 转录确认。
    const rawHistory = [
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Plan the attendance queries in parallel.' },
          { type: 'text', text: 'Querying attendance now.' },
        ],
        __openclaw: { id: 'engine-msg-9', runId: 'run-1' },
      },
    ];
    const messages = parseSubagentGatewayHistoryMessages(rawHistory, {
      createId: deterministicIds(),
      startTimestamp: 1000,
    });

    expect(messages[0]).toEqual({
      id: 'engine-msg-9:thinking:0',
      type: 'assistant',
      content: 'Plan the attendance queries in parallel.',
      timestamp: 1000,
      metadata: { isThinking: true, isStreaming: false, isFinal: true },
    });
    expect(messages[1]).toEqual({
      id: 'msg-1',
      type: 'assistant',
      content: 'Querying attendance now.',
      timestamp: 1001,
    });

    // 幂等：同一段历史重新解析，思考行 id 不变（INSERT OR IGNORE 可认出同一行）。
    const reparsed = parseSubagentGatewayHistoryMessages(rawHistory, {
      createId: deterministicIds(),
      startTimestamp: 1000,
    });
    expect(reparsed[0].id).toBe('engine-msg-9:thinking:0');
  });

  test('falls back to a top-level id for deterministic thinking row ids', () => {
    const messages = parseSubagentGatewayHistoryMessages([
      {
        id: 'engine-msg-7',
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'Reasoning only.' }],
      },
    ], { createId: deterministicIds(), startTimestamp: 1000 });

    expect(messages).toEqual([
      {
        id: 'engine-msg-7:thinking:0',
        type: 'assistant',
        content: 'Reasoning only.',
        timestamp: 1000,
        metadata: { isThinking: true, isStreaming: false, isFinal: true },
      },
    ]);
  });

  test('assistant messages without thinking blocks keep the legacy row shape', () => {
    const messages = parseSubagentGatewayHistoryMessages([
      { id: 'engine-msg-1', role: 'assistant', content: 'plain answer' },
    ], { createId: deterministicIds(), startTimestamp: 1000 });

    expect(messages).toEqual([
      { id: 'msg-1', type: 'assistant', content: 'plain answer', timestamp: 1000 },
    ]);
  });

  test('reads assistant top-level toolCalls', () => {
    const messages = parseSubagentGatewayHistoryMessages([
      {
        role: 'assistant',
        content: 'prepare workspace',
        toolCalls: [{
          id: 'call-mkdir',
          name: 'exec',
          arguments: { command: 'mkdir -p D:\\cus_sk' },
        }],
      },
      {
        role: 'toolResult',
        toolCallId: 'call-mkdir',
        name: 'exec',
        content: 'ok',
      },
    ], { createId: deterministicIds(), startTimestamp: 1000 });

    expect(messages).toEqual([
      { id: 'msg-1', type: 'assistant', content: 'prepare workspace', timestamp: 1000 },
      {
        id: 'msg-2',
        type: 'tool_use',
        content: '',
        timestamp: 1001,
        metadata: {
          toolName: 'exec',
          toolInput: { command: 'mkdir -p D:\\cus_sk' },
          toolUseId: 'call-mkdir',
        },
      },
      {
        id: 'msg-3',
        type: 'tool_result',
        content: 'ok',
        timestamp: 1002,
        metadata: { toolName: 'exec', toolResult: 'ok', toolUseId: 'call-mkdir' },
      },
    ]);
  });

  test('synthesizes missing exec tool use from PowerShell error output', () => {
    const messages = parseSubagentGatewayHistoryMessages([
      {
        role: 'toolResult',
        toolCallId: 'call-mkdir',
        name: 'exec',
        content: [
          'mkdir : 具有指定名称 D:\\cus_sk 的项已存在。',
          '所在位置 行:1 字符: 1',
          '+ mkdir -p D:\\cus_sk',
          '+ ~~~~~~~~~~~~~~~~~~',
          '(Command exited with code 1)',
        ].join('\r\n'),
      },
    ], { createId: deterministicIds(), startTimestamp: 1000 });

    expect(messages).toEqual([
      {
        id: 'msg-2',
        type: 'tool_use',
        content: '',
        timestamp: 1000,
        metadata: {
          toolName: 'exec',
          toolInput: { command: 'mkdir -p D:\\cus_sk' },
          toolUseId: 'call-mkdir',
          inferredFromResult: true,
        },
      },
      {
        id: 'msg-1',
        type: 'tool_result',
        content: [
          'mkdir : 具有指定名称 D:\\cus_sk 的项已存在。',
          '所在位置 行:1 字符: 1',
          '+ mkdir -p D:\\cus_sk',
          '+ ~~~~~~~~~~~~~~~~~~',
          '(Command exited with code 1)',
        ].join('\r\n'),
        timestamp: 1000,
        metadata: {
          toolName: 'exec',
          toolResult: [
            'mkdir : 具有指定名称 D:\\cus_sk 的项已存在。',
            '所在位置 行:1 字符: 1',
            '+ mkdir -p D:\\cus_sk',
            '+ ~~~~~~~~~~~~~~~~~~',
            '(Command exited with code 1)',
          ].join('\r\n'),
          toolUseId: 'call-mkdir',
        },
      },
    ]);
  });
});
