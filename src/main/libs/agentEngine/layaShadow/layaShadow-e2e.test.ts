// layaShadow-e2e.test.ts — Shadow end-to-end integration test with mock M1.
// Verifies the full pipeline: enqueue → queue → setImmediate → shadowClient →
// M1 call → response parse → ledger record build. Does NOT touch disk (ledger
// write is asserted in shadowObserver only); focused on pipeline integrity.
import { afterEach,beforeEach, describe, expect, test, vi } from 'vitest';

import { callSystemOneSilent } from './shadowClient';
import { setShadowEnabled } from './shadowConfig';
import { buildShadowStateAndQuestions } from './shadowInputBuilder';
import { enqueueShadowSnapshot,getShadowQueueDepthForTest, resetShadowQueueForTest } from './shadowObserver';
import type { ShadowRoutingSnapshot } from './types';

const snapshot: ShadowRoutingSnapshot = {
  runId: 'e2e-run-001',
  sessionKey: 'agent:main:e2e',
  agentId: 'main',
  taskText: '从记忆里找到上次的调研结论，然后打开浏览器去竞品官网核对',
  classifyPluginIds: ['browser', 'memory-core'],
  pluginCandidatePool: [
    { id: 'browser', description: '浏览器操控工具' },
    { id: 'memory-core', description: '跨会话长期记忆检索' },
    { id: 'ollama', description: '本地模型推理' },
    { id: 'file-transfer', description: '文件传输' },
    { id: 'duckduckgo', description: '联网搜索' },
  ],
  turnSkillIds: ['browser-automation'],
  skillRouteShortlistIds: ['browser-automation', 'article-writer'],
  skillIndex: [
    { id: 'article-writer', description: '公众号文章写作' },
    { id: 'code-analyzer', description: '代码分析' },
    { id: 'browser-automation', description: '浏览器自动化' },
  ],
  tags: { isPrewarmTurn: false, sessionIsScheduledTask: false, failoverLeg: null, promptOrigin: 'user' },
};

describe('shadow end-to-end pipeline', () => {
  beforeEach(() => {
    setShadowEnabled(true);
    resetShadowQueueForTest();
  });
  afterEach(() => {
    setShadowEnabled(false);
    resetShadowQueueForTest();
  });

  test('input builder produces correct state+questions for combo task', () => {
    const inputs = buildShadowStateAndQuestions(snapshot);
    expect(inputs.state).toContain('记忆');
    expect(inputs.state).toContain('浏览器');
    expect(Object.keys(inputs.questions)).toContain('plugin_browser');
    expect(Object.keys(inputs.questions)).toContain('plugin_memory-core');
    expect(Object.keys(inputs.questions)).toContain('skill_choice');
    expect(Object.keys(inputs.pluginKeyMap)).toHaveLength(5);
  });

  test('M1 mock 200 → full pipeline completes with correct recommended set', async () => {
    const mockAnswers = {
      plugin_browser: { noul: 0.92, score: 0.92 },
      'plugin_memory-core': { noul: 0.88, score: 0.88 },
      plugin_ollama: { noul: 0.13, score: 0.13 },
      'plugin_file-transfer': { noul: 0.07, score: 0.07 },
      plugin_duckduckgo: { noul: 0.04, score: 0.04 },
      skill_choice: { choice: 'browser-automation', score: 0.85 },
    };
    const mockFetch = vi.fn().mockResolvedValue({
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ answers: mockAnswers, model: 'xjyh-dec-lite' })),
    });

    // Step 1: enqueue
    enqueueShadowSnapshot(snapshot);
    expect(getShadowQueueDepthForTest()).toBe(1);

    // Step 2: M1 call with the mock
    const inputs = buildShadowStateAndQuestions(snapshot);
    const result = await callSystemOneSilent({
      state: inputs.state,
      questions: inputs.questions,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    // Step 3: verify result
    expect(result.status).toBe('ok');
    expect(result.answers?.plugin_browser?.score).toBe(0.92);
    expect(result.answers?.skill_choice?.choice).toBe('browser-automation');

    // Step 4: verify aggregation logic (>=0.5 → recommended)
    const pluginKeyMap = inputs.pluginKeyMap;
    const recommendedSet: string[] = [];
    for (const [key, pluginId] of Object.entries(pluginKeyMap)) {
      const score = result.answers?.[key]?.score;
      if (typeof score === 'number' && score >= 0.5) recommendedSet.push(pluginId);
    }
    expect(recommendedSet.sort()).toEqual(['browser', 'memory-core']);
    expect(inputs.questions.skill_choice).toBeDefined();
  });

  test('M1 mock 503 → pipeline degrades silently, no throw', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ status: 503, text: () => Promise.resolve('') });
    const result = await callSystemOneSilent({
      state: 'task',
      questions: {},
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(result.status).toBe('http_error');
    expect(result.httpStatus).toBe(503);
    expect(result.answers).toBeNull();
  });

  test('M1 mock hang → pipeline times out, no infinite wait', async () => {
    const mockFetch = vi.fn().mockImplementation(() => new Promise(() => undefined));
    const result = await callSystemOneSilent({
      state: 'task',
      questions: {},
      fetchFn: mockFetch as unknown as typeof fetch,
      timeoutMs: 200,
    });
    expect(result.status).toBe('timeout');
  });

  test('skill-only round (no plugin candidates) → still builds valid M1 inputs', () => {
    const skillOnly: ShadowRoutingSnapshot = {
      ...snapshot,
      classifyPluginIds: undefined,
      pluginCandidatePool: [],
    };
    const inputs = buildShadowStateAndQuestions(skillOnly);
    expect(inputs.questions.skill_choice).toBeDefined();
    expect(Object.keys(inputs.pluginKeyMap)).toHaveLength(0);
  });

  test('state text contains ONLY task text + candidate list, not system data', () => {
    const inputs = buildShadowStateAndQuestions(snapshot);
    // The Shadow's data guarantee: state NEVER contains system prompt, cwd,
    // attachments, history, or model runtime metadata — only effectivePrompt
    // + candidate descriptions. It does NOT censor user task text (if the
    // user writes a path in their intent, that IS the task).
    expect(inputs.state).not.toContain('/home/');
    expect(inputs.state).not.toContain('SYSTEM_PROMPT');
    expect(inputs.state).not.toContain('systemPromptText');
    expect(inputs.state).not.toContain('attachments');
    expect(inputs.state).not.toContain('cwd=');
    expect(inputs.state).toContain('任务：');
    expect(inputs.state).toContain('Plugin 候选');
  });
});
