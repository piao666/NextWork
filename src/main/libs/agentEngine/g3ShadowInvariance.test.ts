import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import { setShadowEnabled, setShadowLedgerDir } from './layaShadow/shadowConfig';
import { enqueueShadowSnapshot, getShadowQueueDepthForTest, resetShadowQueueForTest } from './layaShadow/shadowObserver';
import type { ShadowRoutingSnapshot } from './layaShadow/types';

const dirs: string[] = [];
const makeDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'laya-shadow-inv-'));
  dirs.push(dir);
  return dir;
};

const makeSnapshot = (): ShadowRoutingSnapshot => ({
  runId: 'run-invariance-1',
  sessionKey: 'session-invariance',
  agentId: 'main',
  taskText: '把这份记录整理成 Word 文档',
  classifyPluginIds: undefined,
  pluginCandidatePool: [],
  turnSkillIds: ['docx'],
  skillRouteShortlistIds: ['docx', 'xlsx'],
  skillIndex: [
    { id: 'docx', description: 'Word' },
    { id: 'xlsx', description: 'Excel' },
  ],
  tags: { isPrewarmTurn: false, sessionIsScheduledTask: false, failoverLeg: null, promptOrigin: 'user' },
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetShadowQueueForTest();
  setShadowEnabled(false);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Shadow ON/OFF 的 Native 不变性（G3）', () => {
  test('Shadow OFF：入队是 no-op，不产生任何队列副作用', () => {
    setShadowEnabled(false);
    const snapshot = makeSnapshot();
    const before = JSON.stringify(snapshot);
    enqueueShadowSnapshot(snapshot);
    expect(getShadowQueueDepthForTest()).toBe(0);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(() => readFileSync(join(makeDir(), 'shadow-ledger.jsonl'))).toThrow();
  });

  test('Shadow ON：冻结快照原样入队，调用方对象逐字节不变', async () => {
    const dir = makeDir();
    setShadowLedgerDir(dir);
    setShadowEnabled(true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      model: 'mock-m1',
      answers: { skill_choice: { type: 'choice', choice: 'docx' } },
    }), { status: 200 })));

    const snapshot = Object.freeze(makeSnapshot());
    const before = JSON.stringify(snapshot);
    expect(() => enqueueShadowSnapshot(snapshot)).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 80));

    expect(JSON.stringify(snapshot)).toBe(before);
    const ledger = readFileSync(join(dir, 'shadow-ledger.jsonl'), 'utf8').trim().split('\n');
    expect(ledger).toHaveLength(1);
    const record = JSON.parse(ledger[0]);
    expect(record.native.turn_skill_ids).toEqual(['docx']);
    expect(record.native.skill_shortlist_ids).toEqual(['docx', 'xlsx']);
    expect(record.m1.status).toBe('ok');
    expect(record.m1.skill_choice).toBe('docx');
  });

  test('Shadow 开启与否，Router 返回值一致（互不侵入）', async () => {
    const { routeTurnSkill } = await import('./turnSkillRouter');
    const options = {
      prompt: '整理成 Word',
      candidates: [{ id: 'docx', name: 'docx', description: 'Word' }],
      port: 1,
      model: 'm',
      fallbackModels: [] as string[],
      timeoutMs: 500,
      fetchFn: (async () => new Response(JSON.stringify({
        choices: [{ message: { content: '{"skillId":"docx"}' } }],
      }), { status: 200 })) as unknown as typeof fetch,
    };
    setShadowEnabled(false);
    const off = await routeTurnSkill(options);
    setShadowEnabled(true);
    const on = await routeTurnSkill(options);
    expect(off).toBe('docx');
    expect(on).toBe(off);
  });
});
