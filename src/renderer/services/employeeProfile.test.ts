import { beforeEach, describe, expect, test, vi } from 'vitest';

import { AGENTS_MANAGED_MARKER, ProfileFile } from '../../shared/agentDistillation/contracts';
import type { Agent } from '../types/agent';
import type { Employee } from './employees';

const mocks = vi.hoisted(() => ({ get: vi.fn(), read: vi.fn(), save: vi.fn(), refresh: vi.fn(), wait: vi.fn() }));
vi.mock('./agent', () => ({ agentService: { refreshAgentConfiguration: mocks.refresh } }));
vi.mock('./agentCollaboration', () => ({ waitForAgentCollaborationSave: mocks.wait }));
vi.mock('./agentDistillation', () => ({ unwrapDistillation: async (request: Promise<{ success: boolean; value?: unknown }>) => {
  const result = await request;
  if (!result.success) throw new Error('Profile save failed');
  return result.value;
} }));
vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));

import { getEmployeeInitialProfile, updateEmployeeProfile } from './employeeProfile';

const employee = { id: 1001, employeeRole: 'market role', employeeUserInfo: 'market user' } as Employee;
const agent: Agent = { id: 'local-1', presetId: 'market-1001', name: 'Name', description: '', model: '', icon: '',
  workingDirectory: '/work', skillIds: [], subagentAllowAgentIds: ['other'], identity: 'old identity', systemPrompt: 'old soul',
  enabled: true, pinned: false, isDefault: false, source: 'preset', createdAt: 0, updatedAt: 0 };
const profile = { agentId: agent.id, revision: 'revision-1', files: {
  [ProfileFile.Agents]: 'local role', [ProfileFile.Identity]: 'local identity', [ProfileFile.Soul]: 'local soul', [ProfileFile.User]: 'local user',
} };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(agent);
  mocks.read.mockResolvedValue({ success: true, value: profile });
  mocks.save.mockResolvedValue({ success: true, value: profile });
  vi.stubGlobal('window', { electron: { agents: { get: mocks.get, distillation: { readProfile: mocks.read, saveProfile: mocks.save } } } });
});

describe('market employee profile mapping', () => {
  test('maps responsibilities and user context without applying new limits to legacy soul or identity', () => {
    expect(getEmployeeInitialProfile(employee)).toEqual({ [ProfileFile.Agents]: 'market role', [ProfileFile.User]: 'market user' });
    expect(getEmployeeInitialProfile({ employeeRole: '', employeeUserInfo: '' })).toEqual({ [ProfileFile.Agents]: '', [ProfileFile.User]: '' });
    expect(getEmployeeInitialProfile({ employeeRole: null })).toEqual({});
    expect(() => getEmployeeInitialProfile({ employeeRole: AGENTS_MANAGED_MARKER })).toThrow();
    expect(() => getEmployeeInitialProfile({ employeeUserInfo: '\0' })).toThrow();
    expect(() => getEmployeeInitialProfile({ employeeRole: 'a'.repeat(8001) })).toThrow();
  });

  test('saves four files and update markers in one profile operation using the local id', async () => {
    await updateEmployeeProfile(agent.id, employee, { identity: 'new identity', systemPrompt: 'new soul', marketUpdateTime: 'version-2', quickCommands: [] });
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      agentId: agent.id, revision: profile.revision, marketEmployeeId: employee.id,
      files: { [ProfileFile.Agents]: 'market role', [ProfileFile.User]: 'market user', [ProfileFile.Identity]: 'new identity', [ProfileFile.Soul]: 'new soul' },
      updates: expect.objectContaining({ marketUpdateTime: 'version-2', workingDirectory: '/work', subagentAllowAgentIds: ['other'], quickCommands: [] }),
    }));
    expect(mocks.refresh).toHaveBeenCalledWith(agent.id);
  });

  test('preserves missing remote fields but applies explicit clearing', async () => {
    await updateEmployeeProfile(agent.id, { id: 1001, employeeUserInfo: '' } as Employee, {});
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ files: { ...profile.files, [ProfileFile.User]: '' } }));
  });

  test('rejects a mismatched market id before writing', async () => {
    await expect(updateEmployeeProfile(agent.id, { ...employee, id: 1002 }, {})).rejects.toThrow();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  test('propagates save failures without marking the renderer updated', async () => {
    mocks.save.mockResolvedValueOnce({ success: false });
    await expect(updateEmployeeProfile(agent.id, employee, {})).rejects.toThrow();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
