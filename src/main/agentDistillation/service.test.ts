import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, DistillationStage, DistillationStatus, ExperienceTarget, type ParsedDocument, ProfileFile } from '../../shared/agentDistillation/contracts';
import { scanPromptInjection } from '../libs/skillSecurity/skillSecurityPromptAudit';
import { DistillationError } from './errors';
import { makeInput, makePlan } from './fixtures.test.helpers';
import type { GenerateText } from './generation';
import { legacyDistillationPrompts } from './prompts';
import { DistillationService } from './service';
import { DistillationStore, type StoredJob } from './store';

const resources: Array<{ root: string; db: Database.Database }> = [];
afterEach(() => {
  for (const { root, db } of resources.splice(0)) {
    db.close();
    if (!path.resolve(root).startsWith(path.join(os.tmpdir(), 'distillation-test-service-'))) throw new Error('Unsafe test directory');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-test-service-'));
  const db = new Database(':memory:');
  db.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, enabled INTEGER)');
  resources.push({ root, db });
  const store = new DistillationStore(db);
  const prompts = legacyDistillationPrompts;
  const events: string[] = [];
  const generate = vi.fn<GenerateText>(async request => {
    if (request.system === prompts.plan) { events.push('plan'); return JSON.stringify(makePlan()); }
    if (request.system === prompts.extract) {
      events.push('extract');
      const input = JSON.parse(request.input);
      return JSON.stringify({ units: [{ key: '售后审批', text: input.blocks[0].text, target: ExperienceTarget.Rule,
        taskIndex: 0, effectiveFrom: null, blockId: input.blocks[0].id, quote: input.blocks[0].text }] });
    }
    return JSON.stringify({ decision: 'append', existingId: null });
  });
  const parse = vi.fn(async (filePath: string): Promise<ParsedDocument> => {
    events.push('parse');
    return { blocks: [{ id: 'block-1', locator: 'paragraph 1', text: fs.readFileSync(filePath, 'utf8') }] };
  });
  const publish = vi.fn(async (_stored: StoredJob, _signal: AbortSignal) => { events.push('publish'); });
  let owner = 'owner-one';
  const deps = { root, owner: () => owner, prompts: () => prompts, generate, parse, publish, imageText: vi.fn(async () => '') };
  const service = new DistillationService(store, deps);
  const source = (name: string, content = '超过7天必须人工审批') => {
    const filePath = path.join(root, name);
    fs.writeFileSync(filePath, content);
    return { path: filePath, name, note: '' };
  };
  const terminal = async (id: string, status = DistillationStatus.Succeeded) => {
    await vi.waitFor(() => expect(store.get(id, 'owner-one')?.job.status).toBe(status), { timeout: 5000, interval: 10 });
    return store.get(id, 'owner-one')!;
  };
  return { service, store, root, db, deps, events, generate, parse, publish, source, terminal, setOwner: (value: string) => { owner = value; } };
}

describe('persisted distillation orchestration', () => {
  test('freezes the selected model and resumes reconciliation without repeating completed calls', async () => {
    const context = setup();
    const original = context.generate.getMockImplementation()!;
    let reconciliationCalls = 0;
    let fail = true;
    context.generate.mockImplementation(async request => {
      expect(request.selectedModel).toBe('openai/chosen-model');
      if (request.system === context.deps.prompts().reconcile) {
        reconciliationCalls += 1;
        if (reconciliationCalls === 2 && fail) throw new DistillationError(DistillationErrorCode.ModelFailed);
      }
      return original(request);
    });
    const job = context.service.start(makeInput({ model: 'openai/chosen-model', files: [context.source('first.md', '超过7天必须人工审批'), context.source('second.md', '材料不足请补充订单号')] }));
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.reconciledCount).toBe(1);
    expect(failed.runtimeModel).toBe('openai/chosen-model');
    expect(failed.job.modelStartedAt).toBeUndefined();
    expect(failed.job.modelCalls).toBe(5);
    fail = false;
    context.service.retry(job.id);
    const result = await context.terminal(job.id);
    expect(reconciliationCalls).toBe(3);
    expect(result.accepted).toHaveLength(2);
    expect(result.job.modelCalls).toBe(6);
    expect(result.job.modelDurationMs).toBeGreaterThanOrEqual(0);
  });

  test('reports unexpected publication errors as publication failures, not model failures', async () => {
    const context = setup();
    context.publish.mockRejectedValueOnce(new Error('Session writes require runSessionTransaction for the outer transaction'));
    const job = context.service.start(makeInput());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.job.errorCode).toBe(DistillationErrorCode.PublishFailed);
    const calls = context.generate.mock.calls.length;
    context.service.retry(job.id);
    await context.terminal(job.id);
    expect(context.generate).toHaveBeenCalledTimes(calls);
  });

  test('retries legacy default profile failures without calling the model again', async () => {
    const context = setup();
    context.publish.mockRejectedValueOnce(new DistillationError(DistillationErrorCode.Security));
    const job = context.service.start(makeInput({ files: [context.source('rules.md')] }));
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    failed.artifacts!.files[ProfileFile.User] = '# USER.md - User Model\n\n<!-- 暂无已确认的使用者信息；待后续会话补充 -->\n';
    context.store.save(failed);
    const calls = context.generate.mock.calls.length;
    const originalArtifacts = structuredClone(failed.artifacts!);
    context.publish.mockImplementation(async stored => {
      for (const [name, content] of Object.entries(stored.artifacts!.files)) {
        expect(scanPromptInjection(content, name)).toEqual([]);
      }
    });
    context.service.retry(job.id);
    const result = await context.terminal(job.id);
    expect(context.generate).toHaveBeenCalledTimes(calls);
    expect(context.parse).toHaveBeenCalledTimes(1);
    expect(result.job.agentId).toBe(job.agentId);
    expect(result.accepted).toEqual(failed.accepted);
    expect(result.artifacts!.skills).toEqual(originalArtifacts.skills);
    expect(result.artifacts!.files[ProfileFile.Agents]).toBe(originalArtifacts.files[ProfileFile.Agents]);
    expect(result.artifacts!.files[ProfileFile.User]).not.toContain('<!--');
  });

  test('does not change profile snapshots once a publication has started writing files', async () => {
    const context = setup();
    context.publish.mockRejectedValueOnce(new DistillationError(DistillationErrorCode.PublishFailed));
    const job = context.service.start(makeInput());
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    const legacy = '# USER.md - User Model\n\n<!-- 暂无已确认的使用者信息；待后续会话补充 -->\n';
    failed.artifacts!.files[ProfileFile.User] = legacy;
    failed.publicationPending = true;
    context.store.save(failed);
    context.publish.mockImplementation(async stored => {
      expect(stored.artifacts!.files[ProfileFile.User]).toBe(legacy);
      throw new DistillationError(DistillationErrorCode.Security);
    });
    context.service.retry(job.id);
    const result = await context.terminal(job.id, DistillationStatus.Failed);
    expect(result.artifacts!.files[ProfileFile.User]).toBe(legacy);
  });

  test('plans before reading content, publishes once, and makes starts idempotent', async () => {
    const context = setup();
    const input = makeInput({ files: [context.source('rules.md')] });
    const first = context.service.start(input);
    expect(context.service.start(input).id).toBe(first.id);
    const stored = await context.terminal(first.id);
    expect(context.events).toEqual(['plan', 'parse', 'extract', 'publish']);
    expect(context.publish).toHaveBeenCalledTimes(1);
    expect(context.store.ownerForAgent(first.agentId)).toBe('owner-one');
    expect(context.store.ownerForAgent('main')).toBeUndefined();
    expect(stored.accepted).toHaveLength(1);
    expect(stored.job.files[0].unitCount).toBe(1);
    expect(stored.job.stage).toBe(DistillationStage.Complete);
    expect(context.generate.mock.calls[0][0].input).not.toContain('rules.md');
  });

  test('does not silently publish failed documents and resumes only unfinished parsing', async () => {
    const context = setup();
    const normal = context.parse.getMockImplementation()!;
    let fail = true;
    context.parse.mockImplementation(async filePath => {
      if (filePath.endsWith('file-2.md') && fail) throw new DistillationError(DistillationErrorCode.ParseFailed);
      return normal(filePath);
    });
    const job = context.service.start(makeInput({ files: [context.source('one.md'), context.source('two.md')] }));
    await context.terminal(job.id, DistillationStatus.Failed);
    expect(context.publish).not.toHaveBeenCalled();
    expect(context.parse).toHaveBeenCalledTimes(2);
    fail = false;
    context.service.retry(job.id);
    await context.terminal(job.id);
    expect(context.parse).toHaveBeenCalledTimes(3);
    expect(context.events.filter(event => event === 'plan')).toHaveLength(1);
  });

  test('rejects changed staged files rather than learning a different document', async () => {
    const context = setup();
    context.parse.mockRejectedValueOnce(new DistillationError(DistillationErrorCode.ParseFailed));
    const job = context.service.start(makeInput({ files: [context.source('rules.md')] }));
    await context.terminal(job.id, DistillationStatus.Failed);
    fs.writeFileSync(path.join(context.root, job.id, 'file-1.md'), 'changed');
    context.service.retry(job.id);
    const failed = await context.terminal(job.id, DistillationStatus.Failed);
    expect(failed.job.errorCode).toBe(DistillationErrorCode.SourceMismatch);
    expect(context.publish).not.toHaveBeenCalled();
  });

  test('cancels before publication and prevents cross-account access', async () => {
    const context = setup();
    const job = context.service.start(makeInput());
    context.service.cancel(job.id);
    await context.terminal(job.id, DistillationStatus.Cancelled);
    expect(context.publish).not.toHaveBeenCalled();
    context.setOwner('owner-two');
    expect(context.service.list()).toEqual([]);
    expect(() => context.service.retry(job.id)).toThrow();
  });

  test('quarantined conflicts do not return through later duplicate material', async () => {
    const context = setup();
    const original = context.generate.getMockImplementation()!;
    context.generate.mockImplementation(async request => {
      if (request.system !== context.deps.prompts().reconcile) return original(request);
      const input = JSON.parse(request.input).context;
      const existing = input.existing[0];
      return JSON.stringify({ decision: existing ? 'conflict' : 'append', existingId: existing?.id ?? null });
    });
    const job = context.service.start(makeInput({ files: [context.source('a.md', '超过7天需审批'), context.source('b.md', '超过3天需审批'), context.source('c.md', '超过7天需审批')] }));
    const stored = await context.terminal(job.id);
    expect(stored.accepted).toHaveLength(0);
    expect(stored.quarantined).toHaveLength(3);
    expect(stored.job.warnings).toContain('unresolved_conflict');
  });

  test('startup marks unfinished jobs interrupted and disables pending publications', async () => {
    const context = setup();
    const job = context.service.start(makeInput());
    context.service.cancel(job.id);
    const stored = await context.terminal(job.id, DistillationStatus.Cancelled);
    stored.job.status = DistillationStatus.Running;
    stored.publicationPending = true;
    context.store.save(stored);
    context.db.prepare('INSERT INTO agents VALUES (?, 1)').run(job.agentId);
    const restarted = new DistillationStore(context.db);
    expect(restarted.get(job.id, 'owner-one')?.job.status).toBe(DistillationStatus.Interrupted);
    expect(context.db.prepare('SELECT enabled FROM agents WHERE id=?').get(job.agentId)).toEqual({ enabled: 0 });
  });
});
