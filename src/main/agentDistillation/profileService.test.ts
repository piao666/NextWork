import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { AGENTS_MANAGED_MARKER, DistillationErrorCode, PROFILE_FILES,ProfileFile } from '../../shared/agentDistillation/contracts';
import type { Agent, UpdateAgentRequest } from '../coworkStore';
import { renderArtifacts } from './artifacts';
import { makeAgent, makeInput, makePlan } from './fixtures.test.helpers';
import { AgentProfileService, composeAgentsContent } from './profileService';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.join(os.tmpdir(), 'distillation-test-profile-'))) throw new Error('Unsafe test directory');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-test-profile-'));
  roots.push(root);
  let agent: Agent = makeAgent();
  const agents = { getAgent: () => agent, updateAgent: (_id: string, updates: UpdateAgentRequest) => { agent = { ...agent, ...updates }; return agent; } };
  const sync = vi.fn(async () => ({ success: true }));
  const store = { saveProfile: vi.fn() };
  for (const name of PROFILE_FILES) fs.writeFileSync(path.join(root, name), name === ProfileFile.Agents ? `用户规则\n\n${AGENTS_MANAGED_MARKER}\nmanaged config\n` : '');
  const service = new AgentProfileService({ agents, sync, workspace: () => root, assertOwner: () => {} }, store);
  return { root, agents, sync, store, service };
}

describe('coherent editable profile saving', () => {
  test('preserves distilled responsibilities when saving settings and reopening the profile', async () => {
    const { service, root, agents } = setup();
    const artifacts = renderArtifacts('twin-test', makeInput(), makePlan(), []);
    for (const file of PROFILE_FILES) {
      const content = file === ProfileFile.Agents
        ? composeAgentsContent(artifacts.files[file], `${AGENTS_MANAGED_MARKER}\nmanaged config\n`)
        : artifacts.files[file];
      fs.writeFileSync(path.join(root, file), content);
    }
    const opened = service.read('twin-test');
    expect(opened.files[ProfileFile.Agents]).toBe(artifacts.files[ProfileFile.Agents].trimEnd());
    const agent = agents.getAgent();
    const saved = await service.save({
      ...opened,
      updates: {
        name: agent.name, description: 'Updated description', model: agent.model,
        workingDirectory: agent.workingDirectory ?? '', icon: agent.icon,
        skillIds: agent.skillIds ?? [], subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [],
      },
    });
    const reopened = service.read('twin-test');
    expect(reopened).toEqual(saved);
    expect(reopened.files).toEqual(opened.files);
    expect(reopened.files[ProfileFile.Agents]).toContain(artifacts.skills[0].id);
    expect(reopened.files[ProfileFile.Agents]).not.toContain(AGENTS_MANAGED_MARKER);
    expect(fs.readFileSync(path.join(root, ProfileFile.Agents), 'utf8')).toContain(AGENTS_MANAGED_MARKER);
  });

  test('protects managed AGENTS suffix and saves four files and database mirrors together', async () => {
    const { service, root, agents, store } = setup();
    const before = service.read('twin-test');
    expect(before.files[ProfileFile.Agents]).toBe('用户规则');
    const next = await service.save({ ...before, files: { ...before.files, [ProfileFile.Agents]: '新规则', [ProfileFile.Soul]: '新风格', [ProfileFile.Identity]: '新身份' } });
    expect(next.revision).not.toBe(before.revision);
    expect(fs.readFileSync(path.join(root, ProfileFile.Agents), 'utf8')).toContain(`${AGENTS_MANAGED_MARKER}\nmanaged config`);
    expect(agents.getAgent()).toMatchObject({ systemPrompt: '新风格', identity: '新身份' });
    expect(store.saveProfile).toHaveBeenCalledTimes(1);
    expect(() => composeAgentsContent(AGENTS_MANAGED_MARKER, '')).toThrow();
    await expect(service.save(before)).rejects.toMatchObject({ code: DistillationErrorCode.Conflict });
  });

  test('detects metadata and external file edits instead of overwriting them', async () => {
    const { service, root, agents } = setup();
    const before = service.read('twin-test');
    agents.updateAgent('twin-test', { name: '人工修改' });
    await expect(service.save(before)).rejects.toMatchObject({ code: DistillationErrorCode.Conflict });
    const current = service.read('twin-test');
    fs.writeFileSync(path.join(root, ProfileFile.User), '新的用户事实');
    await expect(service.save(current)).rejects.toMatchObject({ code: DistillationErrorCode.Conflict });
  });

  test('rolls back failed sync and releases the lock for retry', async () => {
    const { service, sync, root, store, agents } = setup();
    const before = service.read('twin-test');
    sync.mockResolvedValueOnce({ success: false });
    const input = { ...before, files: { ...before.files, [ProfileFile.Soul]: 'new soul' } };
    await expect(service.save(input)).rejects.toMatchObject({ code: DistillationErrorCode.PublishFailed });
    expect(service.read('twin-test')).toEqual(before);
    expect(agents.getAgent().systemPrompt).toBe('');
    expect(fs.existsSync(path.join(root, '.nextwork-profile-pending.json'))).toBe(false);
    expect(store.saveProfile).not.toHaveBeenCalled();
    await expect(service.save(input)).resolves.toHaveProperty('revision');
  });

  test('never rolls back a concurrent manual edit after a sync error', async () => {
    const { service, sync, root } = setup();
    const before = service.read('twin-test');
    sync.mockImplementationOnce(async () => {
      fs.writeFileSync(path.join(root, ProfileFile.User), 'concurrent edit');
      return { success: false };
    });
    await expect(service.save({ ...before, files: { ...before.files, [ProfileFile.Soul]: 'new soul' } })).rejects.toMatchObject({ code: DistillationErrorCode.Conflict });
    expect(fs.readFileSync(path.join(root, ProfileFile.User), 'utf8')).toBe('concurrent edit');
    expect(fs.existsSync(path.join(root, '.nextwork-profile-pending.json'))).toBe(true);
  });
});
