import { describe, expect, it } from 'vitest';

import {
  getSubagentWaitPhase,
  SubagentWaitPhase,
} from '../../../src/renderer/services/subagentWaitState';
import type { CoworkMessage, SubagentSessionSummary } from '../../../src/renderer/types/cowork';

const message = (
  type: CoworkMessage['type'],
  content: string,
  metadata?: CoworkMessage['metadata'],
): CoworkMessage => ({
  id: `msg-${Math.random().toString(36).slice(2)}`,
  type,
  content,
  timestamp: 0,
  metadata,
});

const subagent = (
  id: string,
  status: SubagentSessionSummary['status'],
): SubagentSessionSummary => ({
  id,
  status,
  createdAt: 0,
  sessionKey: `session-${id}`,
});

const spawnMessage = (id: string): CoworkMessage => message('tool_use', '', {
  toolName: 'sessions_spawn',
  toolUseId: id,
});

const yieldResult = (id: string, status: string): CoworkMessage => message('tool_result', JSON.stringify({ status }), {
  toolUseId: id,
});

describe('getSubagentWaitPhase', () => {
  it('spawn 后 yield 成功且子代理仍在跑 → 等待子代理', () => {
    const messages = [
      message('user', '跑个任务'),
      spawnMessage('spawn-1'),
      message('tool_result', 'ok', { toolUseId: 'spawn-1' }),
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'yield-1' }),
      yieldResult('yield-1', 'yielded'),
    ];
    const result = getSubagentWaitPhase(messages, [subagent('spawn-1', 'running')]);
    expect(result).toBe(SubagentWaitPhase.Children);
  });

  it('子代理全部完成 → 等待汇总', () => {
    const messages = [
      message('user', '跑个任务'),
      spawnMessage('spawn-1'),
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'yield-1' }),
      yieldResult('yield-1', 'yielded'),
    ];
    const result = getSubagentWaitPhase(messages, [subagent('spawn-1', 'done')]);
    expect(result).toBe(SubagentWaitPhase.Summary);
  });

  it('yield 结果失败或非 yielded → 不在等待', () => {
    const base = [
      message('user', '跑个任务'),
      spawnMessage('spawn-1'),
    ];
    expect(getSubagentWaitPhase([
      ...base,
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'y' }),
      yieldResult('y', 'error'),
    ], [subagent('spawn-1', 'running')])).toBeNull();
    expect(getSubagentWaitPhase([
      ...base,
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'y' }),
      message('tool_result', 'not json', { toolUseId: 'y' }),
    ], [subagent('spawn-1', 'running')])).toBeNull();
  });

  it('旧轮的 handoff 不带进新一轮（user 消息重置）', () => {
    const messages = [
      message('user', '第一轮'),
      spawnMessage('spawn-1'),
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'yield-1' }),
      yieldResult('yield-1', 'yielded'),
      message('user', '第二轮'),
      message('assistant', '直接回答'),
    ];
    const result = getSubagentWaitPhase(messages, [subagent('spawn-1', 'running')]);
    expect(result).toBeNull();
  });

  it('没有子代理时不算等待（没 spawn 或列表为空）', () => {
    const messages = [
      message('user', '跑个任务'),
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'y' }),
      yieldResult('y', 'yielded'),
    ];
    expect(getSubagentWaitPhase(messages, [])).toBeNull();
  });

  it('spawn 占位行没有 sessionKey 也算等待（result 未回窗口期）', () => {
    // 2026-11-13：tracker onToolStart 即插 running 占位行（无 sessionKey），
    // 此窗口期等待态必须照样显示，否则回落「正在准备请求」。
    const withoutKey = [{ ...subagent('spawn-1', 'running'), sessionKey: undefined }] as SubagentSessionSummary[];
    const result = getSubagentWaitPhase([
      message('user', 'x'),
      spawnMessage('spawn-1'),
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'y' }),
      yieldResult('y', 'yielded'),
    ], withoutKey);
    expect(result).toBe(SubagentWaitPhase.Children);
  });

  it('spawn 失败（error）的子代理不算在等，剩 done 的走等汇总', () => {
    const base = [
      message('user', 'x'),
      spawnMessage('spawn-1'),
      spawnMessage('spawn-2'),
      message('tool_use', '', { toolName: 'sessions_yield', toolUseId: 'y' }),
      yieldResult('y', 'yielded'),
    ];
    expect(getSubagentWaitPhase(base, [
      subagent('spawn-1', 'error'),
      subagent('spawn-2', 'done'),
    ])).toBe(SubagentWaitPhase.Summary);
    expect(getSubagentWaitPhase(base, [
      subagent('spawn-1', 'error'),
    ])).toBeNull();
  });
});
