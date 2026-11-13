import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, DistillationStage, DistillationStatus, ProfileFile } from '../../shared/agentDistillation/contracts';
import type { Agent, CreateAgentRequest, UpdateAgentRequest } from '../coworkStore';
import { buildAgentEntry } from '../libs/openclawAgentModels';
import { SessionProjectionNotifications } from '../libs/sessionProjectionNotifications';
import { scanSkillSecurity } from '../libs/skillSecurity/skillSecurityScanner';
import { renderArtifacts } from './artifacts';
import { makeAgent, makeInput, makePlan } from './fixtures.test.helpers';
import { AgentProfileService } from './profileService';
import { loadDistillationPrompts } from './prompts';
import { publishDistillation } from './publication';
import type { StoredJob } from './store';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.join(os.tmpdir(), 'distillation-test-publish-'))) throw new Error('Unsafe test directory');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-test-publish-'));
  roots.push(root);
  const input = makeInput();
  let agent: Agent | null = null;
  const agents = {
    getAgent: () => agent,
    createAgent: (request: CreateAgentRequest) => { agent = makeAgent(request); return agent; },
    updateAgent: (_id: string, updates: UpdateAgentRequest) => { agent = { ...agent!, ...updates }; return agent; },
  };
  const sync = vi.fn(async () => ({ success: true }));
  const store = { save: vi.fn(), saveProfile: vi.fn() };
  const workspace = () => path.join(root, 'workspace');
  const profiles = new AgentProfileService({ agents, workspace, sync, assertOwner: () => {} }, store);
  const stored: StoredJob = { owner: 'owner', input, prompts: loadDistillationPrompts(), candidates: {}, prepared: true,
    artifacts: renderArtifacts('twin-test', input, makePlan(), []),
    job: { id: 'job', agentId: 'twin-test', name: input.name, status: DistillationStatus.Running, stage: DistillationStage.Publish,
      completed: 0, total: 0, files: [], warnings: [], createdAt: 0, updatedAt: 0, promptVersion: 'v1', model: 'test/model' } };
  const deps = { agents, sync, store, profiles, workspace, owner: () => 'owner', skillRoot: path.join(root, 'skills'), defaultModel: () => 'test/model', transaction: (operation: () => void) => operation() };
  return { root, stored, deps, agents, sync, store };
}

describe('safe and repeatable publication', () => {
  test('supports nested session writes during agent creation and retry after a raw transaction failure', async () => {
    const { stored, deps, agents } = setup();
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE writes (id TEXT PRIMARY KEY)');
      const journal = new SessionProjectionNotifications({
        runTransaction: operation => db.transaction(operation)(),
        isInTransaction: () => db.inTransaction,
        readProjection: () => undefined,
      });
      const originalCreate = agents.createAgent;
      agents.createAgent = request => journal.transaction(() => {
        db.prepare('INSERT INTO writes VALUES (?)').run(request.id);
        return originalCreate(request);
      });
      deps.transaction = operation => db.transaction(operation)();
      await expect(publishDistillation(stored, new AbortController().signal, deps)).rejects.toThrow('Session writes require runSessionTransaction');
      expect(db.prepare('SELECT COUNT(*) AS count FROM writes').get()).toEqual({ count: 0 });
      expect(agents.getAgent()).toBeNull();
      deps.transaction = operation => journal.transaction(operation);
      await publishDistillation(stored, new AbortController().signal, deps);
      expect(stored.published).toBe(true);
      expect(agents.getAgent()).toMatchObject({ id: stored.job.agentId, enabled: true });
      expect(db.prepare('SELECT COUNT(*) AS count FROM writes').get()).toEqual({ count: 1 });
    } finally {
      db.close();
    }
  });

  test('publishes actual skill files and version snapshots only after config sync', async () => {
    const { stored, deps, agents, store } = setup();
    await publishDistillation(stored, new AbortController().signal, deps);
    expect(stored.published).toBe(true);
    expect(stored.publicationPending).toBe(false);
    expect(agents.getAgent()?.skillIds).toEqual(['distilled-twin-test-1']);
    expect(store.saveProfile).toHaveBeenCalledTimes(1);
    const directory = path.join(deps.skillRoot, 'distilled-twin-test-1');
    expect(fs.existsSync(path.join(directory, 'SKILL.md'))).toBe(true);
    expect((await scanSkillSecurity(directory)).riskLevel).toBe('safe');
    await publishDistillation(stored, new AbortController().signal, deps);
    expect(store.saveProfile).toHaveBeenCalledTimes(1);
  });

  test('disables failed publication and reuses its agent ID on retry', async () => {
    const { stored, deps, agents, sync } = setup();
    sync.mockResolvedValueOnce({ success: false });
    await expect(publishDistillation(stored, new AbortController().signal, deps)).rejects.toMatchObject({ code: DistillationErrorCode.PublishFailed });
    expect(agents.getAgent()?.enabled).toBe(false);
    expect(stored.publicationPending).toBe(true);
    await publishDistillation(stored, new AbortController().signal, deps);
    expect(agents.getAgent()).toMatchObject({ id: 'twin-test', enabled: true });
  });

  test('does not overwrite manual edits during a publication retry', async () => {
    const { stored, deps, sync } = setup();
    sync.mockResolvedValueOnce({ success: false });
    await expect(publishDistillation(stored, new AbortController().signal, deps)).rejects.toThrow();
    const userFile = path.join(deps.workspace(), ProfileFile.User);
    fs.writeFileSync(userFile, 'manual owner fact');
    await expect(publishDistillation(stored, new AbortController().signal, deps)).rejects.toMatchObject({ code: DistillationErrorCode.Conflict });
    expect(fs.readFileSync(userFile, 'utf8')).toBe('manual owner fact');
  });

  // 1112 治本（霍佳彤「看上去是存了空串，现在靠后扫描来补 完全是走了兜底了」）：
  // 蒸馏弹窗里不选模型（Auto）时，`distillationInputSchema.model` 的默认值是空串，
  // 空串原样落进 `agents.model` 会让 app 侧 `resolveCurrentModelForSession` 返回
  // `''`，底部模型名只能靠 chat.history 事后回扫兜底。发布时必须回落到平台默认模型。
  test('publishes the platform default model when the twin was created without an explicit pick', async () => {
    const { stored, deps, agents } = setup();
    stored.input.model = '';
    await publishDistillation(stored, new AbortController().signal, deps);
    expect(agents.getAgent()?.model).toBe('test/model');
  });

  test('keeps an explicitly picked model instead of the platform default', async () => {
    const { stored, deps, agents } = setup();
    stored.input.model = 'picked/model';
    await publishDistillation(stored, new AbortController().signal, deps);
    expect(agents.getAgent()?.model).toBe('picked/model');
  });

  test('does not inherit another twin skills through an empty default binding', () => {    const ordinary = buildAgentEntry(makeAgent(), 'test/model', { defaultSkillKeys: ['ordinary-skill'] });
    expect(ordinary.skills).toEqual(['ordinary-skill']);
    const isolated = buildAgentEntry(makeAgent(), 'test/model', { defaultSkillKeys: [] });
    expect(isolated.skills).toEqual([]);
    const twin = buildAgentEntry(makeAgent({ skillIds: ['distilled-twin-test-1'] }), 'test/model', { defaultSkillKeys: ['ordinary-skill'] });
    expect(twin.skills).toEqual(['distilled-twin-test-1']);
  });
});
