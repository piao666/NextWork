import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { setNativeTraceDir } from '../layaNativeTrace';
import { callSystemOneSilent } from './shadowClient';
import { setShadowEnabled, setShadowLedgerDir } from './shadowConfig';
import { buildShadowStateAndQuestions, sanitizeTaskText } from './shadowInputBuilder';
import {
  enqueueShadowSnapshot,
  getShadowQueueDepthForTest,
  getShadowStats,
  resetShadowQueueForTest,
  resetShadowStatsForTest,
} from './shadowObserver';
import type { ShadowRoutingSnapshot } from './types';

const dirs: string[] = [];
const makeDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'laya-b1-'));
  dirs.push(dir);
  return dir;
};

const makeSnapshot = (overrides: Partial<ShadowRoutingSnapshot> = {}): ShadowRoutingSnapshot => ({
  runId: 'run-b1-1',
  sessionKey: 'session-b1',
  agentId: 'main',
  taskText: '把这份虚构订单整理成 Excel',
  classifyPluginIds: [],
  pluginCandidatePool: [],
  turnSkillIds: ['xlsx'],
  skillRouteShortlistIds: ['xlsx', 'docx'],
  skillIndex: [
    { id: 'xlsx', description: '表格' },
    { id: 'docx', description: '文档' },
  ],
  tags: { isPrewarmTurn: false, sessionIsScheduledTask: false, failoverLeg: null, promptOrigin: 'user' },
  ...overrides,
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetShadowQueueForTest();
  resetShadowStatsForTest();
  setShadowEnabled(false);
  setNativeTraceDir(undefined);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('① 超时 Abort（shadowClient）', () => {
  test('timeout aborts the underlying fetch and reports timeout', async () => {
    let aborted = false;
    const fetchFn = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));
    const result = await callSystemOneSilent({
      state: 's', questions: {}, timeoutMs: 40, fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.status).toBe('timeout');
    expect(aborted).toBe(true);
    expect(result.requestBytes).toBeGreaterThan(0);
  });

  test('network error is reported as http_error (not timeout)', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('ECONNREFUSED'); });
    const result = await callSystemOneSilent({
      state: 's', questions: {}, timeoutMs: 500, fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.status).toBe('http_error');
    expect(result.errorClass).toContain('ECONNREFUSED');
  });
});

describe('② 外发策略（shadowInputBuilder）', () => {
  test('digest_only：默认（real 输入）不发原文', () => {
    vi.stubEnv('LAYA_SHADOW_EGRESS_POLICY', 'digest_only');
    vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'real');
    const inputs = buildShadowStateAndQuestions(makeSnapshot());
    expect(inputs.egress.taskTextIncluded).toBe(false);
    expect(inputs.egress.taskTextMode).toBe('digest');
    expect(inputs.state).not.toContain('虚构订单');
    expect(inputs.state).toMatch(/sha256:[0-9a-f]{16}/);
  });

  test('synthetic_only：real 输入降级摘要，synthetic 才发原文', () => {
    vi.stubEnv('LAYA_SHADOW_EGRESS_POLICY', 'synthetic_only');
    vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'real');
    const asReal = buildShadowStateAndQuestions(makeSnapshot());
    expect(asReal.egress.taskTextMode).toBe('digest');
    expect(asReal.state).not.toContain('虚构订单');

    vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'synthetic');
    const asSynthetic = buildShadowStateAndQuestions(makeSnapshot());
    expect(asSynthetic.egress.taskTextMode).toBe('raw');
    expect(asSynthetic.state).toContain('虚构订单');
  });

  test('sanitized_authorized：脱敏路径/邮箱/手机号后外发', () => {
    vi.stubEnv('LAYA_SHADOW_EGRESS_POLICY', 'sanitized_authorized');
    vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'sanitized');
    const inputs = buildShadowStateAndQuestions(makeSnapshot({
      taskText: '读 E:\\Nextwork\\secret\\a.csv，发到 a@b.com，电话 13812345678',
    }));
    expect(inputs.egress.taskTextMode).toBe('sanitized');
    expect(inputs.state).toContain('[路径已脱敏]');
    expect(inputs.state).toContain('[邮箱已脱敏]');
    expect(inputs.state).toContain('[手机号已脱敏]');
    expect(inputs.state).not.toContain('a@b.com');
    expect(inputs.state).not.toContain('13812345678');
  });

  test('sanitizeTaskText 同时处理密钥/证件号', () => {
    const out = sanitizeTaskText('token sk-abcdefgh12345678 身份证 110101199001011234');
    expect(out).toContain('[密钥已脱敏]');
    expect(out).toContain('[证件号已脱敏]');
  });

  /**
   * 2026-11-16 审计 D1：`[A-Za-z]:\\[^\s]+` 遇到空格就停，含空格的路径只脱敏
   * 前一段，剩下的目录名与文件名原样外发。这批用例锁住「路径里的空格要吞掉」，
   * 同时锁住「不能吞掉路径之后的正常文本」——后者会让 Laya 判定失真。
   */
  describe('D1 · 含空格的路径必须整段脱敏', () => {
    test('Windows 路径含空格', () => {
      const out = sanitizeTaskText('ENOENT: open E:\\Program Files\\NextWork\\config.ini');
      expect(out).toBe('ENOENT: open [路径已脱敏]');
    });

    test('路径含括号（Program Files (x86)）', () => {
      const out = sanitizeTaskText('open E:\\Program Files (x86)\\App\\data.db failed');
      expect(out).toBe('open [路径已脱敏] failed');
    });

    test('正斜杠路径含空格', () => {
      expect(sanitizeTaskText('open C:/Program Files/app.ini'))
        .toBe('open [路径已脱敏]');
    });

    test('POSIX 路径含空格', () => {
      expect(sanitizeTaskText('open /Users/zhang san/Documents/x.pdf'))
        .toBe('open [路径已脱敏]');
    });

    test('不吞掉路径之后的正常文本（判定依赖它）', () => {
      const out = sanitizeTaskText('failed to read E:\\data\\a.txt permission denied');
      expect(out).toBe('failed to read [路径已脱敏] permission denied');
    });

    test('同行多条路径都脱敏', () => {
      expect(sanitizeTaskText('copy E:\\a b.txt to E:\\c d.txt failed'))
        .toBe('copy [路径已脱敏] to [路径已脱敏] failed');
    });

    test('两条路径之间的普通词不被并进路径（D1 回归）', () => {
      // 宽松的「往后看几个 token 有分隔符」判据会把 `error in` 一起吞掉。
      expect(sanitizeTaskText('E:\\a.txt error in C:\\b.txt'))
        .toBe('[路径已脱敏] error in [路径已脱敏]');
    });

    test('中文标点终止路径（不吞「，失败」）', () => {
      expect(sanitizeTaskText('打开 E:\\目录\\文件.txt，失败'))
        .toBe('打开 [路径已脱敏]，失败');
    });

    test('URL 不被当成盘符路径', () => {
      expect(sanitizeTaskText('fetch https://example.com/a/b failed'))
        .toBe('fetch https://example.com/a/b failed');
    });

    test('非路径的盘符样式不误伤', () => {
      expect(sanitizeTaskText('error code C:1')).toBe('error code C:1');
    });
  });

  test('必要性题目始终存在（即使 shortlist 为空）', () => {
    vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'synthetic');
    const inputs = buildShadowStateAndQuestions(makeSnapshot({
      skillRouteShortlistIds: [], turnSkillIds: [],
    }));
    expect(inputs.questions.task_skill_worthy).toMatchObject({ type: 'noul' });
    expect(inputs.questions.skill_choice).toBeUndefined();
  });
});

describe('③ 强校验与必要性（shadowObserver）', () => {
  const runWith = async (answers: Record<string, unknown>, snapshot = makeSnapshot()) => {
    const dir = makeDir();
    setShadowLedgerDir(dir);
    setShadowEnabled(true);
    vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'synthetic');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ model: 'mock', answers }), { status: 200 })));
    enqueueShadowSnapshot(snapshot);
    await new Promise(resolve => setTimeout(resolve, 80));
    const line = readFileSync(join(dir, 'shadow-ledger.jsonl'), 'utf8').trim();
    return JSON.parse(line);
  };

  test('合法技能 → valid_skill/true；必要性 yes', async () => {
    const record = await runWith({
      task_skill_worthy: { type: 'noul', noul: 0.9 },
      skill_choice: { type: 'choice', choice: 'xlsx' },
    });
    expect(record.m1.skill_choice_status).toBe('valid_skill');
    expect(record.m1.skill_valid).toBe(true);
    expect(record.m1.skill_needed).toBe('yes');
    expect(record.m1.skill_needed_score).toBeCloseTo(0.9);
  });

  test('none → none/true；必要性 no', async () => {
    const record = await runWith({
      task_skill_worthy: { type: 'noul', noul: 0.1 },
      skill_choice: { type: 'choice', choice: 'none' },
    });
    expect(record.m1.skill_choice_status).toBe('none');
    expect(record.m1.skill_valid).toBe(true);
    expect(record.m1.skill_needed).toBe('no');
  });

  test('越界 ID → invalid/false（不再弱校验放过）', async () => {
    const record = await runWith({
      task_skill_worthy: { type: 'noul', noul: 0.9 },
      skill_choice: { type: 'choice', choice: 'browser-automation' },
    });
    expect(record.m1.skill_choice_status).toBe('invalid');
    expect(record.m1.skill_valid).toBe(false);
  });

  test('只有 score 无 choice → invalid/false', async () => {
    const record = await runWith({ skill_choice: { type: 'score', score: 0.8 } });
    expect(record.m1.skill_choice_status).toBe('invalid');
    expect(record.m1.skill_valid).toBe(false);
  });

  test('空 shortlist → not_asked，必要性仍可回答', async () => {
    const record = await runWith(
      { task_skill_worthy: { type: 'noul', noul: 0.7 } },
      makeSnapshot({ skillRouteShortlistIds: [], turnSkillIds: [] }),
    );
    expect(record.m1.skill_choice_status).toBe('not_asked');
    expect(record.m1.skill_valid).toBeNull();
    expect(record.m1.skill_needed).toBe('yes');
  });

  test('必要性缺失 → unknown（不猜）', async () => {
    const record = await runWith({ skill_choice: { type: 'choice', choice: 'xlsx' } });
    expect(record.m1.skill_needed).toBe('unknown');
    expect(record.m1.skill_needed_score).toBeNull();
  });

  test('外发策略写入账本', async () => {
    const record = await runWith({ skill_choice: { type: 'choice', choice: 'xlsx' } });
    expect(record.egress.inputClass).toBe('synthetic');
    expect(record.egress.taskTextMode).toBe('raw');
  });
});

describe('④ 队列丢弃与计数', () => {
  test('超过 200 丢弃最旧并计数', () => {
    setShadowEnabled(true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ answers: {} }), { status: 200 })));
    for (let i = 0; i < 201; i += 1) enqueueShadowSnapshot(makeSnapshot({ runId: `run-drop-${i}` }));
    const stats = getShadowStats();
    expect(getShadowQueueDepthForTest()).toBe(200);
    expect(stats.enqueueCount).toBe(201);
    expect(stats.droppedCount).toBe(1);
  });

  test('门控跳过计数（prewarm / scheduled / 非 main）', () => {
    setShadowEnabled(true);
    enqueueShadowSnapshot(makeSnapshot({ tags: { ...makeSnapshot().tags, isPrewarmTurn: true } }));
    enqueueShadowSnapshot(makeSnapshot({ tags: { ...makeSnapshot().tags, sessionIsScheduledTask: true } }));
    enqueueShadowSnapshot(makeSnapshot({ agentId: 'writer' }));
    expect(getShadowStats().skippedCount).toBe(3);
    expect(getShadowStats().enqueueCount).toBe(0);
  });
});

describe('⑤ B1 trace 闭环与不变性', () => {
  test('开启 trace 时写出 native.turn.laya，且 snapshot 不被改写', async () => {
    const ledgerDir = makeDir();
    const traceDir = makeDir();
    setShadowLedgerDir(ledgerDir);
    setNativeTraceDir(traceDir);
    vi.stubEnv('LAYA_NATIVE_TRACE_ENABLED', '1');
    vi.stubEnv('LAYA_NATIVE_TRACE_BATCH', 'b1-unit');
    vi.stubEnv('LAYA_SHADOW_INPUT_CLASS', 'synthetic');
    setShadowEnabled(true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      model: 'mock-laya',
      answers: {
        task_skill_worthy: { type: 'noul', noul: 0.8 },
        skill_choice: { type: 'choice', choice: 'xlsx' },
      },
    }), { status: 200 })));

    const snapshot = Object.freeze(makeSnapshot());
    const before = JSON.stringify(snapshot);
    enqueueShadowSnapshot(snapshot);
    await new Promise(resolve => setTimeout(resolve, 100));

    expect(JSON.stringify(snapshot)).toBe(before);
    const lines = readFileSync(join(traceDir, 'native-trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const laya = lines.find(line => line.event === 'native.turn.laya');
    expect(laya).toBeTruthy();
    expect(laya.native_run_id).toBe('run-b1-1');
    expect(laya.test_batch_id).toBe('b1-unit');
    expect(laya.m1.skill_choice_status).toBe('valid_skill');
    expect(laya.m1.skill_needed).toBe('yes');
    expect(laya.egress.policy).toBe('synthetic_only');
    expect(laya.shadow_stats.m1CallCount).toBeGreaterThan(0);
  });
});
