import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, DistillationLimits, DistillationStage, DistillationStatus, DistillationWarning, ProfileFile } from '../../../shared/agentDistillation/contracts';
import { ConflictKind, DecisionOp, type ExtractionConflict, ExtractionKey, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { NoticeKind, ResolutionStrategy } from '../../../shared/agentDistillation/v131';
import { DistillationError } from '../errors';
import { makeInput } from '../fixtures.test.helpers';
import type { GenerateText } from '../generation';
import { loadDistillationPrompts } from '../prompts';
import { DistillationService } from '../service';
import { DistillationStore, type StoredJob } from '../store';
import { makeResult } from '../v131/fixtures.test.helpers';
import { ResolutionOutcome } from './automaticResolution';
import { fixtureGoal, fixtureName, fixturePlan, leaf, makeExtraction, profileOutputs, skillOutput } from './fixtures.test.helpers';
import { v13Prompts } from './prompts';

const resources: Array<{ root: string; db: Database.Database }> = [];
afterEach(() => {
  for (const { root, db } of resources.splice(0)) {
    db.close();
    if (!path.resolve(root).startsWith(path.join(os.tmpdir(), 'distillation-v13-test-'))) throw new Error('Unsafe cleanup');
    fs.rmSync(root, { force: true, recursive: true });
  }
});

function setup(useV131 = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-v13-test-'));
  const db = new Database(':memory:');
  db.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, enabled INTEGER)');
  resources.push({ root, db });
  const store = new DistillationStore(db);
  const prompts = useV131 ? loadDistillationPrompts() : { ...loadDistillationPrompts(), version: 'engineer-v1.3-adapter.7', v13: v13Prompts };
  const conflicts: ExtractionConflict[] = [];
  let mutate = (_extraction: ExtractionV13) => {};
  let owner = 'owner';
  const events: string[] = [];
  let active = 0;
  let maximum = 0;
  let verification = true;
  let outcome: typeof ResolutionOutcome[keyof typeof ResolutionOutcome] = ResolutionOutcome.Resolved;
  const generate = vi.fn<GenerateText>(async request => {
    expect(request.selectedModel).toBe('chosen/model');
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active -= 1;
    const { inputs } = JSON.parse(request.input);
    if (useV131 && request.stage === DistillationStage.Verify) {
      events.push('verify');
      return JSON.stringify({ conflicts: [] });
    }
    if (useV131 && request.stage === DistillationStage.Resolve) {
      events.push('resolve');
      const result = makeResult(inputs['extraction.json'], inputs['conflicts.json'].conflicts);
      for (const decision of result.decisions) {
        if (inputs['conflicts.json'].conflicts[decision.conflict!].type === ConflictKind.Uncovered) {
          decision.strategy = ResolutionStrategy.Unavailable;
          result.notices.push({ conflict: decision.conflict, kind: NoticeKind.Unavailable, summary: '任务保留，当前无可执行实现', affected_paths: decision.paths });
        }
      }
      return JSON.stringify(result);
    }
    if (request.system.includes('# 岗位蒸馏自动处理复核 v1')) {
      events.push('verify');
      return JSON.stringify({ approved: verification, reason: '复核岗位职责和原文证据' });
    }
    if (request.system.includes('# 岗位蒸馏自动处理 v1')) {
      events.push('resolve');
      expect(inputs['岗位目标']).toBe(fixtureGoal);
      return JSON.stringify({
        decisions: (inputs.conflicts as ExtractionConflict[]).map((conflict, index) => conflict.in[0].includes('cross_task_candidates')
          ? { conflict: index, op: DecisionOp.Move, path: conflict.in[0], to: 'agents.escalate', value: leaf('人工确认') }
          : { conflict: index, op: DecisionOp.Keep }),
        analysis: (inputs.conflicts as ExtractionConflict[]).map((_conflict, index) => ({ conflict: index, outcome, reason: '核对适用范围和岗位职责', evidence: [`希望帮你做什么：${fixtureGoal}`] })),
      });
    }
    const extraction = makeExtraction(inputs['观察日期']);
    mutate(extraction);
    for (const [key, prompt] of Object.entries(prompts.v13!.extract)) {
      if (request.system.includes(prompt.split('\n\n').slice(0, 2).join('\n\n'))) {
        events.push(`extract:${key}`);
        if (key === 'agents') expect(inputs['已提取Skill清单']).toEqual(extraction.skills.map(skill => ({ id: skill.id, name: skill.name!.value })));
        return JSON.stringify({ [key]: extraction[key as keyof ExtractionV13] });
      }
    }
    if (request.system.includes(prompts.v13!.reconcile.split('\n\n')[0])) { events.push('reconcile'); return JSON.stringify({ conflicts }); }
    for (const [key, prompt] of Object.entries(prompts.v13!.render)) {
      if (request.system.includes(prompt.split('\n\n').slice(0, 2).join('\n\n'))) {
        events.push(`render:${key}`);
        expect(inputs['文档正文']).toBeUndefined();
        if (key === 'agents' && inputs.agents_extract_slice.agents.escalate.length) return profileOutputs.agents.replace('- [A-ESC-01] (暂无)', `- [A-ESC-01] ${inputs.agents_extract_slice.agents.escalate.map((item: { value: string }) => item.value).join('；')}`);
        if (key === 'agents') return profileOutputs.agents.replace('主要任务：售后核对', `主要任务：${inputs.agents_extract_slice.agents.mission.tasks.map((item: { name: string }) => item.name).join('、')}`);
        return key === 'skills' ? skillOutput : profileOutputs[key as keyof typeof profileOutputs];
      }
    }
    throw new Error('Unexpected prompt');
  });
  const publish = vi.fn(async (_stored: StoredJob, _signal: AbortSignal) => { events.push('publish'); });
  const parse = vi.fn(async (filePath: string) => ({ blocks: [{ id: 'p1', locator: 'p1', text: fs.readFileSync(filePath, 'utf8') }] }));
  const service = new DistillationService(store, { root, owner: () => owner, prompts: () => prompts, generate, parse, publish, imageText: async () => '' });
  const input = () => makeInput({ name: fixtureName, goal: fixtureGoal, taskPlan: fixturePlan, model: 'chosen/model' });
  const terminal = async (id: string, status = DistillationStatus.Succeeded) => {
    await vi.waitFor(() => expect(store.get(id, 'owner')?.job.status).toBe(status), { timeout: 5000, interval: 10 });
    return store.get(id, 'owner')!;
  };
  return { root, db, store, service, generate, parse, publish, input, terminal, conflicts, events,
    setVerification: (value: boolean) => { verification = value; }, setOutcome:(value: typeof outcome) => { outcome = value; },
    setOwner: (value: string) => { owner = value; }, mutate: (operation: typeof mutate) => { mutate = operation; }, maximum: () => maximum };
}

describe('v1.3 orchestration', () => {
  test('v1.3.1 default creates all artifacts with the chosen model and nine no-conflict requests', async () => {
    const context = setup(true);
    const job = context.service.start(context.input());
    const stored = await context.terminal(job.id);
    expect(stored.prompts.version).toBe('engineer-v1.3.1-adapter.4');
    expect(context.generate).toHaveBeenCalledTimes(9);
    expect(context.publish).toHaveBeenCalledOnce();
    expect(stored.v13!.automatic).toBeUndefined();
    expect(stored.v13!.resolutionV131!.rounds[0].result!.decisions).toEqual([]);
    expect(Object.keys(stored.artifacts!.files)).toHaveLength(4);
    expect(stored.artifacts!.skills).toHaveLength(1);
  });

  test('v1.3.1 publishes retained unavailable tasks without fake skills or manual confirmation', async () => {
    const context = setup(true);
    context.mutate(extraction => {
      extraction.skills = [];
      extraction.agents.routing = [];
      extraction.agents.mission.tasks = [{ name: '售后核对', skill_id: null, evidence: '任务安排：售后核对' }];
    });
    const originalGenerate = context.generate.getMockImplementation()!;
    context.generate.mockImplementation(async request => (await originalGenerate(request)).replace('收到售后请求时使用「售后核对」。', '售后核对（尚无可执行 Skill）。'));
    const stored = await context.terminal(context.service.start(context.input()).id);
    expect(context.events.filter(event => event === 'resolve')).toHaveLength(1);
    expect(context.events.filter(event => event === 'verify')).toHaveLength(1);
    expect(stored.job.pendingCapabilities).toEqual(['售后核对']);
    expect(stored.job.reviewCount).toBe(0);
    expect(stored.artifacts!.skills).toEqual([]);
    expect(stored.artifacts!.files[ProfileFile.Agents]).toContain('尚无可执行 Skill');
    expect(stored.artifacts!.files[ProfileFile.Agents]).toContain('[A-COVERAGE-01]');
    expect(context.publish).toHaveBeenCalledOnce();
  });

  test('resumes rejected automatic decisions without repeating extraction or reconciliation', async () => {
    const context = setup();
    context.conflicts.push({ type: ConflictKind.Misplaced, detail: '分类检查', in: ['agents.mission.responsible'], resolution_hint: '保留有据职责' });
    const original = context.generate.getMockImplementation()!;
    let fail = true;
    context.generate.mockImplementation(async request => {
      const output = await original(request);
      if (fail && request.stage === DistillationStage.Resolve) {
        const result = JSON.parse(output);
        result.decisions[0] = { conflict: 0, op: DecisionOp.Set, path: 'agents.mission', value: JSON.parse(request.input).inputs.original.agents.mission };
        return JSON.stringify(result);
      }
      return output;
    });
    const job = context.service.start(context.input());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.job.errorCode).toBe(DistillationErrorCode.InvalidOutput);
    expect(failed.v13!.automatic!.lastRejectedResponse!.detail).toContain('decisions[0]');
    expect(failed.v13!.automatic!.lastRejectedResponse!.detail).toContain('agents.mission.responsible');
    expect(context.publish).not.toHaveBeenCalled();
    const previousCalls = context.generate.mock.calls.length;
    fail = false;
    context.service.retry(job.id);
    const result = await context.terminal(job.id);
    const requests = context.generate.mock.calls.slice(previousCalls).map(([request]) => request);
    expect(requests[0].stage).toBe(DistillationStage.Resolve);
    expect(JSON.parse(requests[0].input).inputs.priorRejectedResponse.output).toBe(failed.v13!.automatic!.lastRejectedResponse!.output);
    expect(requests.some(request => request.stage === DistillationStage.Extract || request.stage === DistillationStage.Reconcile)).toBe(false);
    expect(result.v13!.extraction).toEqual(failed.v13!.extraction);
    expect(result.prompts).toEqual(failed.prompts);
    expect(context.publish).toHaveBeenCalledOnce();
  });

  test('retries reconciliation from saved extraction with a smaller contract and the original evidence intact', async () => {
    const context = setup();
    const filePath = path.join(context.root, 'rules.md');
    fs.writeFileSync(filePath, '不得真实退款；待审批时不能承诺已批准。');
    const original = context.generate.getMockImplementation()!;
    let fail = true;
    context.generate.mockImplementation(async request => {
      if (request.stage === DistillationStage.Reconcile) {
        expect(request.system).not.toContain('### identity（');
        expect(request.system).not.toContain('## 5. 调用顺序');
        expect(request.system).toContain('contradiction');
        if (fail) throw new DistillationError(DistillationErrorCode.Timeout);
      }
      return original(request);
    });
    const job = context.service.start({ ...context.input(), files: [{ path: filePath, name: 'rules.md', note: '' }] });
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    const snapshot = JSON.stringify(failed.prompts);
    expect(failed.v13!.extraction).toBeTruthy();
    expect(failed.job.failedModelRequest).toEqual({ stage: DistillationStage.Reconcile, timeoutMs: DistillationLimits.StructuredExtractionTimeoutMs });
    expect(failed.job.files[0].extractionComplete).toBe(true);
    const beforeRetry = context.generate.mock.calls.length;
    fail = false;
    context.service.retry(job.id);
    const result = await context.terminal(job.id);
    expect(context.generate.mock.calls.slice(beforeRetry).some(([request]) => request.extractionKey)).toBe(false);
    expect(JSON.parse(context.generate.mock.calls[beforeRetry][0].input).inputs['extraction.json']).toEqual(failed.v13!.extraction);
    expect(result.v13!.sources).toEqual(failed.v13!.sources);
    expect(JSON.stringify(result.prompts)).toBe(snapshot);
    expect(context.parse).toHaveBeenCalledOnce();
    expect(context.publish).toHaveBeenCalledOnce();
  });

  test('resumes only role extraction after a timeout with compact schema, original sources and frozen prompts', async () => {
    const context = setup();
    const original = context.generate.getMockImplementation()!;
    let fail = true;
    context.generate.mockImplementation(async request => {
      if (fail && request.extractionKey === ExtractionKey.Agents) {
        await vi.waitFor(() => expect(context.events).toContain('extract:soul'));
        throw new DistillationError(DistillationErrorCode.Timeout);
      }
      return original(request);
    });
    const job = context.service.start(context.input());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(Object.keys(failed.v13!.slices).sort()).toEqual([ExtractionKey.Identity, ExtractionKey.Skills, ExtractionKey.Soul, ExtractionKey.User].sort());
    expect(failed.job.failedModelRequest).toEqual({ extractionKey: ExtractionKey.Agents, stage: DistillationStage.Extract, timeoutMs: DistillationLimits.StructuredExtractionTimeoutMs });
    expect(failed.job.activeModelRequests).toEqual([]);
    const snapshot = JSON.stringify(failed.prompts);
    const previousCalls = context.generate.mock.calls.length;
    fail = false;
    context.service.retry(job.id);
    const result = await context.terminal(job.id);
    const extractionCalls = context.generate.mock.calls.slice(previousCalls).map(([request]) => request).filter(request => request.extractionKey);
    expect(extractionCalls).toHaveLength(1);
    expect(extractionCalls[0].extractionKey).toBe(ExtractionKey.Agents);
    expect(extractionCalls[0].system).not.toContain('### skills');
    const inputs = JSON.parse(extractionCalls[0].input).inputs;
    expect(inputs['任务安排']).toBe(fixturePlan);
    expect(inputs['希望帮你做什么']).toBe(fixtureGoal);
    expect(inputs['已提取Skill清单']).toEqual([{ id: 'skill-01', name: '售后核对' }]);
    expect(JSON.stringify(result.prompts)).toBe(snapshot);
    expect(result.job.failedModelRequest).toBeUndefined();
    expect(result.job.activeModelRequests).toEqual([]);
    expect(context.publish).toHaveBeenCalledOnce();
  });

  test('publishes grounded skills with enforced pending capability boundaries and resumes without re-extraction', async () => {
    const context = setup();
    context.mutate(extraction => extraction.agents.mission.tasks.push({ name: '配送费用查询', skill_id: null, evidence: '任务安排：配送费用查询' }));
    context.setOutcome(ResolutionOutcome.Unresolved);
    const original = context.generate.getMockImplementation()!;
    let fail = true;
    context.generate.mockImplementation(async request => {
      if (fail && request.system.includes('# 岗位蒸馏自动处理复核 v1')) throw new DistillationError(DistillationErrorCode.Timeout);
      return original(request);
    });
    const job = context.service.start({ ...context.input(), taskPlan: `${fixturePlan}；配送费用查询` });
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    const snapshot = JSON.stringify(failed.prompts);
    expect(failed.v13!.automatic!.result!.analysis[0].outcome).toBe(ResolutionOutcome.Unresolved);
    fail = false;
    context.service.retry(job.id);
    const result = await context.terminal(job.id);
    expect(JSON.stringify(result.prompts)).toBe(snapshot);
    expect(result.job.pendingCapabilities).toEqual(['配送费用查询']);
    expect(result.job.warnings).toContain(DistillationWarning.PendingCapabilities);
    expect(result.artifacts!.skills).toHaveLength(1);
    expect(result.artifacts!.files[ProfileFile.Agents]).toContain('配送费用查询');
    expect(result.artifacts!.files[ProfileFile.Agents]).toContain('不得提供无依据的价格');
    expect(result.v13!.resolved!.agents.mission.tasks[1].skill_id).toBeNull();
    expect(context.events.filter(event => event.startsWith('extract:'))).toHaveLength(5);
    expect(context.events.filter(event => event === 'resolve')).toHaveLength(1);
    expect(context.publish).toHaveBeenCalledOnce();
  });

  test('uses every extractor and skips only fixed rendering calls while preserving profile contents', async () => {
    const context = setup();
    const job = context.service.start(context.input());
    const result = await context.terminal(job.id);
    expect(result.job.modelCalls).toBe(9);
    expect(result.v13!.fixedProfiles).toEqual(expect.arrayContaining([ProfileFile.Identity, ProfileFile.User]));
    expect(result.artifacts!.files[ProfileFile.Identity]).toBe(profileOutputs.identity);
    expect(result.artifacts!.files[ProfileFile.User]).toBe(profileOutputs.user);
    expect(result.job.promptVersion).toContain('engineer-v1.3');
    expect(context.maximum()).toBe(2);
    expect(context.events.indexOf('extract:agents')).toBeGreaterThan(context.events.indexOf('extract:skills'));
    expect(context.events.indexOf('render:agents')).toBeGreaterThan(context.events.indexOf('render:skills'));
    expect(result.artifacts!.files[ProfileFile.Agents]).toContain('[A-MISSION-01] 负责：核对售后材料');
    expect(result.artifacts!.skills[0].content).toContain(`name: distilled-${job.agentId}-skill-01`);
    expect(result.artifacts!.skills[0].content).toContain('nameZh: "售后核对"');
    expect(context.publish).toHaveBeenCalledOnce();
  });

  test('automatically resolves and verifies conflicts before rendering, without entering manual review', async () => {
    const context = setup();
    context.conflicts.push({ type: ConflictKind.Duplicate, detail: '人工核对同义事实', in: ['agents.mission.responsible', 'skills[0].scope.applies'], resolution_hint: '确认是否保留' });
    const job = context.service.start(context.input());
    const result = await context.terminal(job.id);
    expect(result.v13!.automatic!.result!.analysis).toHaveLength(1);
    expect(result.v13!.automatic!.verification!.approved).toBe(true);
    expect(context.generate).toHaveBeenCalledTimes(11);
    expect(context.events.indexOf('resolve')).toBeGreaterThan(context.events.indexOf('reconcile'));
    expect(context.events.indexOf('verify')).toBeLessThan(context.events.indexOf('render:soul'));
    expect(context.publish).toHaveBeenCalledOnce();
  });

  test('does not publish fabricated evidence; supplies bad output and errors for bounded repairs', async () => {
    const context = setup();
    context.mutate(extraction => { extraction.identity.name!.evidence = '数字分身名称：编造'; });
    const job = context.service.start(context.input());
    const result = await context.terminal(job.id, DistillationStatus.Failed);
    expect(result.job.errorCode).toBe(DistillationErrorCode.InvalidOutput);
    expect(result.job.diagnostic).toContain('Evidence');
    expect(result.job.validationIssues).toHaveLength(3);
    expect(result.job.validationIssues![0]).toMatchObject({ stage: DistillationStage.Extract, extractionKey: ExtractionKey.Identity, attempt: 1 });
    expect(result.job.validationIssues![0].detail).toContain('Evidence');
    expect(context.events.filter(event => event === 'extract:identity')).toHaveLength(3);
    expect(context.generate.mock.calls.some(([request]) => JSON.parse(request.input).correction?.previousOutput)).toBe(true);
    expect(context.publish).not.toHaveBeenCalled();
  });

  test('missing skill facts stop before rendering, rather than inventing procedures', async () => {
    const context = setup();
    context.mutate(extraction => { extraction.skills[0].steps = []; });
    const job = context.service.start(context.input());
    const result = await context.terminal(job.id, DistillationStatus.Failed);
    expect(result.job.errorCode).toBe(DistillationErrorCode.MissingFacts);
    expect(context.events.some(event => event.startsWith('render:'))).toBe(false);
    expect(context.publish).not.toHaveBeenCalled();
  });

  test('render retries reuse successful slices and never repeat extraction', async () => {
    const context = setup();
    const original = context.generate.getMockImplementation()!;
    let fail = true;
    context.generate.mockImplementation(async request => {
      if (fail && request.system.includes('# Skill 生成提示词 v1.3')) throw new DistillationError(DistillationErrorCode.Timeout);
      return original(request);
    });
    const job = context.service.start(context.input());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.v13?.profiles[ProfileFile.Identity]).toBeTruthy();
    fail = false;
    context.service.retry(job.id);
    await context.terminal(job.id);
    expect(context.events.filter(event => event.startsWith('extract:'))).toHaveLength(5);
    expect(context.events.filter(event => event === 'render:identity')).toHaveLength(0);
  });

  test('excludes reference-only uploads and rejects changed cached originals before resume', async () => {
    const context = setup();
    const filePath = path.join(context.root, 'reference.md');
    fs.writeFileSync(filePath, '不允许作为事实');
    context.conflicts.push({ type: ConflictKind.Misplaced, detail: '人工确认', in: ['agents.mission.responsible'], resolution_hint: '检查' });
    context.setOutcome(ResolutionOutcome.Unresolved);
    const job = context.service.start({ ...context.input(), files: [{ path: filePath, name: 'reference.md', note: '仅供参考' }] });
    await context.terminal(job.id, DistillationStatus.Failed);
    expect(context.parse).not.toHaveBeenCalled();
    fs.writeFileSync(path.join(context.root, job.id, 'file-1.md'), 'changed');
    context.service.retry(job.id);
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.job.errorCode).toBe(DistillationErrorCode.SourceMismatch);
    expect(context.publish).not.toHaveBeenCalled();
  });

  test('detects an omitted cross-task gate even when the model reports no conflicts', async () => {
    const context = setup();
    context.mutate(extraction => extraction.skills[0].cross_task_candidates.push({ text: '人工确认', evidence: '任务安排：人工确认' }));
    const job = context.service.start({ ...context.input(), taskPlan: `${fixturePlan}；人工确认` });
    const result = await context.terminal(job.id);
    expect(result.v13!.conflicts).toHaveLength(1);
    expect(result.v13!.resolved!.agents.escalate).toEqual([leaf('人工确认')]);
    expect(result.v13!.extraction!.skills[0].cross_task_candidates).toHaveLength(1);
  });

  test('unresolved business conflicts stop safely instead of asking for manual decisions', async () => {
    const context = setup();
    context.conflicts.push({ type: ConflictKind.Misplaced, detail: '人工确认', in: ['agents.mission.responsible'], resolution_hint: '检查' });
    context.setOutcome(ResolutionOutcome.Unresolved);
    const job = context.service.start(context.input());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.job.errorCode).toBe(DistillationErrorCode.UnresolvedConflict);
    expect(context.events).not.toContain('verify');
    expect(context.publish).not.toHaveBeenCalled();
  });

  test('rejects self-declared success when the independent verifier finds a remaining conflict', async () => {
    const context = setup();
    context.conflicts.push({ type: ConflictKind.Misplaced, detail: '分类问题', in: ['agents.mission.responsible'], resolution_hint: '检查' });
    context.setVerification(false);
    const job = context.service.start(context.input());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.job.errorCode).toBe(DistillationErrorCode.UnresolvedConflict);
    expect(failed.v13!.resolved).toBeUndefined();
    expect(context.publish).not.toHaveBeenCalled();
  });

  test('resumes old waiting jobs without replacing original prompt snapshots or repeating extraction', async () => {
    const context = setup();
    context.conflicts.push({ type: ConflictKind.Misplaced, detail: '分类问题', in: ['agents.mission.responsible'], resolution_hint: '检查' });
    context.setOutcome(ResolutionOutcome.Unresolved);
    const job = context.service.start(context.input());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    failed.job.status = DistillationStatus.AwaitingReview;
    failed.v13!.automatic = undefined;
    delete failed.prompts.v13!.resolve;
    delete failed.prompts.v13!.verify;
    const snapshot = JSON.stringify(failed.prompts);
    context.store.save(failed);
    expect(new DistillationStore(context.db).get(job.id, 'owner')!.job.status).toBe(DistillationStatus.Interrupted);
    context.setOwner('another');
    expect(() => context.service.retry(job.id)).toThrow();
    context.setOwner('owner');
    context.setOutcome(ResolutionOutcome.Resolved);
    context.service.retry(job.id);
    const result = await context.terminal(job.id);
    expect(JSON.stringify(result.prompts)).toBe(snapshot);
    expect(result.v13!.automatic!.version).toContain('auto-v1:');
    expect(context.events.filter(event => event.startsWith('extract:'))).toHaveLength(5);
  });

  test('retries a failed verification without repeating successful automatic resolution', async () => {
    const context = setup();
    context.conflicts.push({ type: ConflictKind.Misplaced, detail: '分类问题', in: ['agents.mission.responsible'], resolution_hint: '检查' });
    const original = context.generate.getMockImplementation()!;
    let fail = true;
    context.generate.mockImplementation(async request => {
      if (fail && request.system.includes('# 岗位蒸馏自动处理复核 v1')) throw new DistillationError(DistillationErrorCode.Timeout);
      return original(request);
    });
    const job = context.service.start(context.input());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.v13!.automatic!.result).toBeDefined();
    fail = false;
    context.service.retry(job.id);
    await context.terminal(job.id);
    expect(context.events.filter(event => event === 'resolve')).toHaveLength(1);
    expect(context.events.filter(event => event.startsWith('extract:'))).toHaveLength(5);
  });

  test('oversized material fails explicitly rather than silently truncating evidence', async () => {
    const context = setup();
    const filePath = path.join(context.root, 'large.md');
    fs.writeFileSync(filePath, '正文'.repeat(25000));
    const job = context.service.start({ ...context.input(), files: [{ path: filePath, name: 'large.md', note: '' }] });
    const result = await context.terminal(job.id, DistillationStatus.Failed);
    expect(result.job.errorCode).toBe(DistillationErrorCode.TooLarge);
    expect(result.job.diagnostic).toContain('48000');
    expect(context.generate).not.toHaveBeenCalled();
  });

  test('cancels automatic processing before it can publish a result', async () => {
    const context = setup();
    context.conflicts.push({ type: ConflictKind.Misplaced, detail: '分类问题', in: ['agents.mission.responsible'], resolution_hint: '检查' });
    const original = context.generate.getMockImplementation()!;
    context.generate.mockImplementation(async request => {
      if (request.system.includes('# 岗位蒸馏自动处理 v1')) return new Promise<string>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(new DistillationError(DistillationErrorCode.Cancelled)), { once: true });
      });
      return original(request);
    });
    const job = context.service.start(context.input());
    await vi.waitFor(() => expect(context.generate.mock.calls.some(([request]) => request.system.includes('# 岗位蒸馏自动处理 v1'))).toBe(true));
    context.service.cancel(job.id);
    await vi.waitFor(() => expect(context.store.get(job.id, 'owner')!.job.errorCode).toBe(DistillationErrorCode.Cancelled));
    const cancelled = await context.terminal(job.id, DistillationStatus.Cancelled);
    expect(cancelled.v13!.resolved).toBeUndefined();
    expect(context.publish).not.toHaveBeenCalled();
  });
});
