import { describe, expect, test } from 'vitest';

import {
  collectBackfillableHistoryToolEntries,
  getHistoryToolCallId,
  getHistoryToolName,
  isHistoryToolResultRole,
} from './historyBackfill';

describe('subagent history backfill parsing', () => {
  test('reads common historical tool identifiers and names', () => {
    expect(getHistoryToolCallId({ tool_call_id: ' call-1 ' })).toBe('call-1');
    expect(getHistoryToolCallId({ toolUseId: 'call-2' })).toBe('call-2');
    expect(getHistoryToolName({ tool_name: ' sessions_spawn ' })).toBe('sessions_spawn');
    expect(getHistoryToolName({ name: 'sessions_yield' })).toBe('sessions_yield');
    expect(isHistoryToolResultRole('toolResult')).toBe(true);
    expect(isHistoryToolResultRole('assistant')).toBe(false);
  });

  test('reconstructs missed sessions_spawn calls after the last user message', () => {
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'previous turn' },
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'old-call', name: 'sessions_spawn', arguments: { agentId: 'old' } },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'old-call',
        content: '{"status":"accepted","childSessionKey":"agent:old:subagent:one"}',
      },
      { role: 'user', content: 'current turn' },
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call-ts',
            name: 'sessions_spawn',
            arguments: JSON.stringify({ agentId: 'ts-engineer', task: 'implement' }),
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'call-ts',
        content: '{"status":"accepted","childSessionKey":"agent:ts-engineer:subagent:two"}',
        timestamp: '2026-07-07T00:00:00.000Z',
      },
    ]);

    expect(entries).toEqual([
      expect.objectContaining({
        toolCallId: 'call-ts',
        toolName: 'sessions_spawn',
        args: { agentId: 'ts-engineer', task: 'implement' },
        resultText: '{"status":"accepted","childSessionKey":"agent:ts-engineer:subagent:two"}',
        resultTimestamp: Date.parse('2026-07-07T00:00:00.000Z'),
        resultIsError: false,
      }),
    ]);
  });

  test('infers sessions_spawn args from a standalone result payload', () => {
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'coordinate implementation' },
      {
        role: 'toolResult',
        toolCallId: 'call-ts',
        content: '{"status":"accepted","childSessionKey":"agent:ts-engineer:subagent:two","taskName":"impl"}',
      },
    ]);

    expect(entries).toEqual([
      expect.objectContaining({
        toolCallId: 'call-ts',
        toolName: 'sessions_spawn',
        args: { agentId: 'ts-engineer', taskName: 'impl' },
      }),
    ]);
  });
});

/**
 * 【2026-11-27 诊断包「权证信息采集-子智能体失败」】引擎 tool-search 延迟加载把
 * 真实调用包成一层 `tool_call`，真实工具名只在 arguments.id 与 result 文本的
 * tool.id 里。shapes 取自用户机 transcript-events 的原始结构。
 */
const wrappedSpawnResultText = (childSessionKey: string, runId: string): string => JSON.stringify({
  tool: {
    id: 'openclaw:core:sessions_spawn',
    source: 'openclaw',
    sourceName: 'core',
    name: 'sessions_spawn',
    description: 'Spawn child session; default `runtime="subagent"`.',
  },
  result: {
    content: [{
      type: 'text',
      text: JSON.stringify({ status: 'accepted', childSessionKey, runId, mode: 'run', context: 'isolated' }),
    }],
    details: { status: 'accepted' },
  },
});

const wrappedSpawnCallBlock = (toolCallId: string, label: string) => ({
  type: 'toolCall',
  id: toolCallId,
  name: 'tool_call',
  arguments: {
    id: 'openclaw:core:sessions_spawn',
    args: { task: `提取 ${label}`, agentId: 'twin-1', label, cleanup: 'keep' },
  },
});

describe('tool_call wrapped sessions_spawn (2026-11-27 e3c8ac06)', () => {
  test('unwraps a tool_call wrapped sessions_spawn into the inner spawn entry', () => {
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: '权证信息采集' },
      {
        role: 'assistant',
        content: [wrappedSpawnCallBlock('chatcmpl-tool-8dcd5058121fa4a7', 'certify-job-006')],
      },
      {
        role: 'toolResult',
        toolCallId: 'chatcmpl-tool-8dcd5058121fa4a7',
        toolName: 'tool_call',
        timestamp: 1795682932225,
        content: [{ type: 'text', text: wrappedSpawnResultText('agent:twin-1:subagent:ac80e342', 'c9a6510c') }],
      },
    ]);

    const childSessionKey = 'agent:twin-1:subagent:ac80e342';
    expect(entries).toEqual([
      {
        toolCallId: 'chatcmpl-tool-8dcd5058121fa4a7',
        toolName: 'sessions_spawn',
        args: { task: '提取 certify-job-006', agentId: 'twin-1', label: 'certify-job-006', cleanup: 'keep' },
        // resultText 是内层真实结果（裸 JSON），不是 {tool,result} 外壳。
        resultText: expect.stringContaining(`"childSessionKey":"${childSessionKey}"`),
        resultTimestamp: 1795682932225,
        resultIsError: false,
        order: expect.any(Number),
      },
    ]);
    // tracker 的 JSON.parse 必须能从 resultText 直接读到 status / childSessionKey。
    expect(JSON.parse(entries[0].resultText)).toMatchObject({
      status: 'accepted',
      childSessionKey,
    });
    expect(entries[0].resultText).not.toContain('"tool"');
  });

  test('a bare sessions_spawn call is untouched (realtime path still writes the inner id)', () => {
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'bare-1', name: 'sessions_spawn', arguments: { task: 'bare' } }],
      },
      {
        role: 'toolResult',
        toolCallId: 'bare-1',
        toolName: 'sessions_spawn',
        content: [{ type: 'text', text: '{"status":"accepted","childSessionKey":"agent:a:subagent:one"}' }],
      },
    ]);

    expect(entries).toEqual([
      expect.objectContaining({ toolCallId: 'bare-1', toolName: 'sessions_spawn', args: { task: 'bare' } }),
    ]);
    expect(entries[0].resultText).toBe('{"status":"accepted","childSessionKey":"agent:a:subagent:one"}');
  });

  test('a wrapped call whose result belongs to another tool is not unwrapped', () => {
    // result.tool.id 与包装调用声明的 id 不一致：保持原文，不拿别的工具的结果喂 tracker。
    const mismatched = JSON.stringify({
      tool: { id: 'openclaw:core:agents_list', name: 'agents_list' },
      result: { content: [{ type: 'text', text: '{"status":"accepted","childSessionKey":"agent:x:subagent:oops"}' }] },
    });
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: [wrappedSpawnCallBlock('w-1', 'job')],
      },
      { role: 'toolResult', toolCallId: 'w-1', toolName: 'tool_call', content: [{ type: 'text', text: mismatched }] },
    ]);

    // 仍产出条目（包装调用已规范化为 sessions_spawn），但 resultText 是原文外壳，
    // tracker JSON.parse 后读不到 childSessionKey → commitSpawnResult 判 error，
    // 与改动前「完全不入账」相比不会凭空造出 running 行。
    expect(entries).toHaveLength(1);
    expect(entries[0].resultText).toBe(mismatched);
    expect((JSON.parse(entries[0].resultText) as Record<string, unknown>).childSessionKey).toBeUndefined();
  });

  test('a tool_call wrapping a non-spawn tool is ignored', () => {
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: [{
          type: 'toolCall',
          id: 'al-1',
          name: 'tool_call',
          arguments: { id: 'openclaw:core:agents_list', args: {} },
        }],
      },
      {
        role: 'toolResult',
        toolCallId: 'al-1',
        toolName: 'tool_call',
        content: [{ type: 'text', text: JSON.stringify({
          tool: { id: 'openclaw:core:agents_list' },
          result: { content: [{ type: 'text', text: '[{"id":"openclaw:core:sessions_spawn"}]' }] },
        }) }],
      },
    ]);

    expect(entries).toEqual([]);
  });

  test('an orphaned wrapped result (call block outside the window) is inferred from its inner text', () => {
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'go' },
      {
        role: 'toolResult',
        toolCallId: 'chatcmpl-tool-bd4e50a1cefff858',
        toolName: 'tool_call',
        timestamp: 1795682932232,
        content: [{
          type: 'text',
          text: wrappedSpawnResultText('agent:twin-1:subagent:d5eede0e', '38a8fb93'),
        }],
      },
    ]);

    expect(entries).toEqual([
      expect.objectContaining({
        toolCallId: 'chatcmpl-tool-bd4e50a1cefff858',
        toolName: 'sessions_spawn',
        args: { agentId: 'twin-1' },
        resultText: expect.stringContaining('agent:twin-1:subagent:d5eede0e'),
        resultTimestamp: 1795682932232,
      }),
    ]);
  });

  test('an error result that merely carries a string "tool" field is never treated as a wrapper', () => {
    // 取自同一会话 view_image 的真实错误形状：tool 是字符串、id 也不是包装 id。
    const viewImageError = JSON.stringify({
      status: 'error',
      tool: 'view_image',
      error: 'Local media path is not under an allowed directory: /x/page_1.png',
    });
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'go' },
      {
        role: 'toolResult',
        toolCallId: 'chatcmpl-tool-802acb25c5e8495d',
        toolName: 'view_image',
        isError: true,
        content: [{ type: 'text', text: viewImageError }],
      },
    ]);

    expect(entries).toEqual([]);
  });

  test('a rejected wrapped spawn keeps the inner forbidden result so the tracker can drop the row', () => {
    // 第一轮撞并发闸：result.details.status=forbidden，内层文本无 childSessionKey。
    const forbiddenInner = JSON.stringify({
      status: 'forbidden',
      error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
      role: 'twin-1',
    });
    const entries = collectBackfillableHistoryToolEntries([
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: [wrappedSpawnCallBlock('chatcmpl-tool-991e2e050bd2c45b', 'certify-job-006')],
      },
      {
        role: 'toolResult',
        toolCallId: 'chatcmpl-tool-991e2e050bd2c45b',
        toolName: 'tool_call',
        isError: true,
        content: [{
          type: 'text',
          text: JSON.stringify({
            tool: { id: 'openclaw:core:sessions_spawn', name: 'sessions_spawn' },
            result: { content: [{ type: 'text', text: forbiddenInner }], details: { status: 'forbidden' } },
          }),
        }],
      },
    ]);

    expect(entries).toHaveLength(1);
    expect(JSON.parse(entries[0].resultText)).toMatchObject({ status: 'forbidden' });
    expect((JSON.parse(entries[0].resultText) as Record<string, unknown>).childSessionKey).toBeUndefined();
  });
});
