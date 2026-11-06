import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { callSystemOneSilent } from './shadowClient';
import { getShadowEndpoint, getShadowTimeoutMs,isShadowEnabled, setShadowEnabled } from './shadowConfig';
import { buildShadowStateAndQuestions } from './shadowInputBuilder';
import { enqueueShadowSnapshot, getShadowQueueDepthForTest,resetShadowQueueForTest } from './shadowObserver';
import type { ShadowRoutingSnapshot } from './types';

const baseSnapshot: ShadowRoutingSnapshot = {
  runId: 'test-run-001',
  sessionKey: 'agent:main:test',
  agentId: 'main',
  taskText: '分析销售数据表并整理一份要点小结',
  classifyPluginIds: ['fixture-a'],
  pluginCandidatePool: [
    { id: 'fixture-a', description: '表格读取与分析' },
    { id: 'fixture-b', description: '报告渲染' },
    { id: 'memory-core', description: '跨会话记忆检索' },
  ],
  turnSkillIds: ['sheet-analysis'],
  skillRouteShortlistIds: ['sheet-analysis', 'report-drafting'],
  skillIndex: [
    { id: 'sheet-analysis', description: '表格数据分析流程' },
    { id: 'report-drafting', description: '企业报告起草流程' },
  ],
  tags: { isPrewarmTurn: false, sessionIsScheduledTask: false, failoverLeg: null, promptOrigin: 'user' },
};

// 本文件的用例断言"原文如何被截断/渲染"，因此显式声明输入为合成数据。
// 默认策略（real 输入 → digest）由 layaShadow.b1.test.ts 覆盖。
beforeEach(() => {
  vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'synthetic');
  vi.stubEnv('LAYA_SHADOW_EGRESS_POLICY', 'synthetic_only');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('shadowConfig', () => {
  test('shadow is disabled by default', () => {
    delete process.env.LAYA_SHADOW_ENABLED;
    expect(isShadowEnabled()).toBe(false);
  });

  test('env flag enables', () => {
    process.env.LAYA_SHADOW_ENABLED = '1';
    expect(isShadowEnabled()).toBe(true);
    delete process.env.LAYA_SHADOW_ENABLED;
  });

  test('runtime toggle overrides env', () => {
    process.env.LAYA_SHADOW_ENABLED = '1';
    setShadowEnabled(false);
    expect(isShadowEnabled()).toBe(false);
    setShadowEnabled(true);
    expect(isShadowEnabled()).toBe(true);
    setShadowEnabled(undefined as unknown as boolean);
  });

  test('default endpoint', () => {
    expect(getShadowEndpoint()).toContain('/v1/systemone');
  });

  test('timeout has default and respects env', () => {
    expect(getShadowTimeoutMs()).toBeGreaterThan(0);
    process.env.LAYA_SHADOW_TIMEOUT_MS = '3000';
    expect(getShadowTimeoutMs()).toBe(3_000);
    delete process.env.LAYA_SHADOW_TIMEOUT_MS;
  });
});

describe('shadowInputBuilder', () => {
  test('builds state with task text and candidate descriptions', () => {
    const inputs = buildShadowStateAndQuestions(baseSnapshot);
    expect(inputs.state).toContain('分析销售数据表');
    expect(inputs.state).toContain('fixture-a');
    expect(inputs.questions['plugin_fixture-a']).toEqual({
      type: 'noul',
      instructions: '完成这个任务是否确实需要 fixture-a（表格读取与分析）？',
    });
  });

  test('builds skill choice question from shortlist', () => {
    const inputs = buildShadowStateAndQuestions(baseSnapshot);
    const skillChoice = inputs.questions.skill_choice as { type: string; criteria: Record<string, string> };
    expect(skillChoice.type).toBe('choice');
    expect(skillChoice.criteria['sheet-analysis']).toBe('表格数据分析流程');
    expect(skillChoice.criteria.none).toBe('没有匹配技能');
  });

  test('omits skill question when shortlist is empty', () => {
    const inputs = buildShadowStateAndQuestions({
      ...baseSnapshot,
      skillRouteShortlistIds: undefined,
    });
    expect(inputs.questions.skill_choice).toBeUndefined();
  });

  test('plugin key map covers all candidates', () => {
    const inputs = buildShadowStateAndQuestions(baseSnapshot);
    expect(Object.keys(inputs.pluginKeyMap)).toContain('plugin_fixture-a');
    expect(Object.keys(inputs.pluginKeyMap)).toContain('plugin_fixture-b');
    expect(Object.keys(inputs.pluginKeyMap)).toContain('plugin_memory-core');
  });

  test('truncates very long task text in state', () => {
    const long = 'A'.repeat(5_000);
    const inputs = buildShadowStateAndQuestions({ ...baseSnapshot, taskText: long });
    expect(inputs.state.length).toBeLessThan(long.length + 200);
    expect(inputs.state).toContain('[truncated]');
  });

  test('state never contains system prompt or channel metadata', () => {
    const inputs = buildShadowStateAndQuestions(baseSnapshot);
    expect(inputs.state).not.toContain('system');
    expect(inputs.state).not.toContain('cwd');
    expect(inputs.state).not.toContain('attachments');
  });
});

describe('shadowClient', () => {
  test('returns ok for valid M1 response', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      status: 200,
      text: () => Promise.resolve(JSON.stringify({
        answers: { plugin_fixture_a: { noul: 0.93, score: 0.93 } },
        model: 'test-model',
      })),
    });
    const result = await callSystemOneSilent({
      state: 'task',
      questions: {},
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(result.status).toBe('ok');
    expect(result.answers?.plugin_fixture_a?.score).toBe(0.93);
  });

  test('returns timeout when M1 hangs', async () => {
    const mockFetch = vi.fn().mockImplementation(() => new Promise(() => undefined));
    const result = await callSystemOneSilent({
      state: 'task',
      questions: {},
      fetchFn: mockFetch as unknown as typeof fetch,
      timeoutMs: 100,
    });
    expect(result.status).toBe('timeout');
  });

  test('returns http_error for 4xx/5xx', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ status: 503, text: () => Promise.resolve('') });
    const result = await callSystemOneSilent({
      state: 'task', questions: {}, fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(result.status).toBe('http_error');
    expect(result.httpStatus).toBe(503);
  });

  test('returns invalid_response for bad JSON', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ status: 200, text: () => Promise.resolve('not json') });
    const result = await callSystemOneSilent({
      state: 'task', questions: {}, fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(result.status).toBe('invalid_response');
  });

  test('never throws to caller', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error('network down'));
    const result = await callSystemOneSilent({
      state: 'task', questions: {}, fetchFn: mockFetch as unknown as typeof fetch,
      timeoutMs: 200,
    });
    expect(result.status).toBe('http_error');
  });
});

describe('shadowObserver', () => {
  beforeEach(() => {
    setShadowEnabled(true);
    resetShadowQueueForTest();
  });
  afterEach(() => {
    setShadowEnabled(false);
    resetShadowQueueForTest();
  });

  test('enqueue is a no-op when shadow is disabled', () => {
    setShadowEnabled(false);
    enqueueShadowSnapshot(baseSnapshot);
    expect(getShadowQueueDepthForTest()).toBe(0);
  });

  test('enqueue is a no-op for prewarm turns', () => {
    enqueueShadowSnapshot({
      ...baseSnapshot,
      tags: { ...baseSnapshot.tags, isPrewarmTurn: true },
    });
    expect(getShadowQueueDepthForTest()).toBe(0);
  });

  test('enqueue is a no-op for scheduled task turns', () => {
    enqueueShadowSnapshot({
      ...baseSnapshot,
      tags: { ...baseSnapshot.tags, sessionIsScheduledTask: true },
    });
    expect(getShadowQueueDepthForTest()).toBe(0);
  });

  test('enqueue is a no-op for agentId !== main (first phase)', () => {
    enqueueShadowSnapshot({
      ...baseSnapshot,
      agentId: 'audit-worker',
    });
    expect(getShadowQueueDepthForTest()).toBe(0);
  });

  test('enqueue queues a snapshot when enabled and normal', () => {
    enqueueShadowSnapshot(baseSnapshot);
    expect(getShadowQueueDepthForTest()).toBe(1);
  });

  test('enqueue is non-blocking (no throw, no await)', () => {
    expect(() => enqueueShadowSnapshot(baseSnapshot)).not.toThrow();
    expect(getShadowQueueDepthForTest()).toBe(1);
  });

  test('queue overflow drops oldest (bounded, no memory leak)', () => {
    for (let i = 0; i < 250; i++) {
      enqueueShadowSnapshot({ ...baseSnapshot, runId: `run-${i}` });
    }
    expect(getShadowQueueDepthForTest()).toBeLessThanOrEqual(200);
  });
});
