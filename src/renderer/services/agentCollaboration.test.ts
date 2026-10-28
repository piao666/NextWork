import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, ProfileFile, type ProfileSaveInput, profileSaveSchema, type ProfileSnapshot } from '../../shared/agentDistillation/contracts';

const hooks = vi.hoisted(() => {
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let states: unknown[] = [];
  let refs: Array<{ current: unknown }> = [];
  let effects: Array<{ dependencies: unknown[]; cleanup?: () => void }> = [];
  let pendingEffects: Array<() => void> = [];
  return {
    reset: () => { states = []; refs = []; effects = []; pendingEffects = []; },
    begin: () => { stateCursor = 0; refCursor = 0; effectCursor = 0; },
    flush: () => { pendingEffects.splice(0).forEach(effect => effect()); },
    unmount: () => { effects.forEach(effect => effect.cleanup?.()); },
    useState: <Value,>(initial: Value) => {
      const index = stateCursor++;
      if (index >= states.length) states.push(initial);
      return [states[index] as Value, (value: Value) => { states[index] = value; }] as const;
    },
    useRef: <Value,>(initial: Value) => {
      const index = refCursor++;
      if (index >= refs.length) refs.push({ current: initial });
      return refs[index] as { current: Value };
    },
    useEffect: (callback: () => (() => void), dependencies: unknown[]) => {
      const index = effectCursor++;
      if (effects[index] && dependencies.every((value, dependencyIndex) => Object.is(value, effects[index].dependencies[dependencyIndex]))) return;
      pendingEffects.push(() => {
        effects[index]?.cleanup?.();
        effects[index] = { dependencies, cleanup: callback() };
      });
    },
  };
});

vi.mock('react', () => ({ useEffect: hooks.useEffect, useRef: hooks.useRef, useState: hooks.useState }));
vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('./agent', () => ({ agentService: { refreshAgentConfiguration: vi.fn(async () => {}) } }));
vi.mock('./agentDistillation', () => ({
  unwrapDistillation: async (request: Promise<{ success: boolean; value?: unknown; errorCode?: string }>) => {
    const result = await request;
    if (!result.success) throw new Error(result.errorCode);
    return result.value;
  },
}));

import { agentService } from './agent';
import { saveAgentCollaboration, useAgentCollaborationAutosave as createController, waitForAgentCollaborationSave } from './agentCollaboration';

const profile: ProfileSnapshot = {
  agentId: 'agent-1', revision: 'revision-1',
  files: {
    [ProfileFile.Agents]: 'Saved role', [ProfileFile.Identity]: 'Saved identity',
    [ProfileFile.Soul]: 'Saved soul', [ProfileFile.User]: 'Saved user',
  },
};
const persisted = {
  id: 'agent-1', name: 'Saved name', description: 'Saved description', model: 'provider/model',
  workingDirectory: '', icon: '', skillIds: ['skill-1'], subagentAllowAgentIds: ['agent-2'],
  dialogMainTitle: 'Saved title', dialogSubTitle: 'Saved subtitle',
};
const saved = { ...profile, revision: 'revision-2' };
const get = vi.fn();
const readProfile = vi.fn();
const saveProfile = vi.fn();
const dispatchEvent = vi.fn();

function setupOptions() {
  return {
    agentId: 'agent-1', revision: profile.revision, selectedAgentIds: ['agent-2'], disabled: false,
    onChange: vi.fn(), onSaved: vi.fn(),
  };
}

function render(options: Parameters<typeof createController>[0]) {
  hooks.begin();
  const result = createController(options);
  hooks.flush();
  return result;
}

function controlSaves() {
  let storedProfile = profile;
  let revision = 1;
  const requests: Array<{ input: ProfileSaveInput; complete: () => void; fail: () => void }> = [];
  readProfile.mockImplementation(async () => ({ success: true, value: storedProfile }));
  saveProfile.mockImplementation((input: ProfileSaveInput) => new Promise(resolve => {
    requests.push({
      input,
      complete: () => {
        revision += 1;
        storedProfile = { ...profile, files: input.files, revision: `revision-${revision}` };
        resolve({ success: true, value: storedProfile });
      },
      fail: () => resolve({ success: false, errorCode: DistillationErrorCode.PublishFailed }),
    });
  }));
  return requests;
}

beforeEach(() => {
  hooks.reset();
  vi.resetAllMocks();
  get.mockResolvedValue(persisted);
  readProfile.mockResolvedValue({ success: true, value: profile });
  saveProfile.mockResolvedValue({ success: true, value: saved });
  vi.stubGlobal('window', { electron: { agents: { get, distillation: { readProfile, saveProfile } } }, dispatchEvent });
});
afterEach(() => { hooks.unmount(); vi.unstubAllGlobals(); });

describe('collaboration persistence', () => {
  test('saves only the collaboration change with persisted files and metadata', async () => {
    expect(await saveAgentCollaboration('agent-1', profile.revision, ['agent-2', 'agent-3'])).toEqual(saved);
    const request = profileSaveSchema.parse(saveProfile.mock.calls[0][0]);
    expect(request.files).toEqual(profile.files);
    expect(request.updates).toEqual({
      name: persisted.name, description: persisted.description, model: persisted.model,
      workingDirectory: '', icon: '', skillIds: ['skill-1'], subagentAllowAgentIds: ['agent-2', 'agent-3'],
      dialogMainTitle: persisted.dialogMainTitle, dialogSubTitle: persisted.dialogSubTitle,
    });
  });

  test('persists deselection including an empty collaboration list', async () => {
    await saveAgentCollaboration('agent-1', profile.revision, []);
    expect(saveProfile.mock.calls[0][0].updates.subagentAllowAgentIds).toEqual([]);
  });

  test('rejects stale revisions without saving or overwriting newer settings', async () => {
    await expect(saveAgentCollaboration('agent-1', 'old-revision', [])).rejects.toThrow('distillation.error.conflict');
    expect(saveProfile).not.toHaveBeenCalled();
  });

  test('reports missing agents without attempting to save', async () => {
    get.mockResolvedValue(null);
    await expect(saveAgentCollaboration('agent-1', profile.revision, [])).rejects.toThrow('distillation.error.not_found');
    expect(saveProfile).not.toHaveBeenCalled();
  });

  test('waits for an in-flight save before a reopened page loads settings', async () => {
    let finish!: (value: unknown) => void;
    saveProfile.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = saveAgentCollaboration('agent-1', profile.revision, []);
    const loaded = vi.fn();
    const reopening = waitForAgentCollaborationSave('agent-1').then(loaded);
    await vi.waitFor(() => expect(saveProfile).toHaveBeenCalledTimes(1));
    expect(loaded).not.toHaveBeenCalled();
    finish({ success: true, value: saved });
    await Promise.all([pending, reopening]);
    expect(loaded).toHaveBeenCalledTimes(1);
  });
});

describe('collaboration autosave interaction', () => {
  test('selecting immediately persists and updates the saved revision and baseline', async () => {
    const options = setupOptions();
    const controller = render(options);
    const pending = controller.change(['agent-2', 'agent-3']);
    expect(options.onChange).toHaveBeenCalledWith(['agent-2', 'agent-3']);
    expect(render(options).saving).toBe(true);
    await pending;
    expect(options.onSaved).toHaveBeenCalledWith(saved, ['agent-2', 'agent-3']);
    expect(render(options).saving).toBe(false);
  });

  test('rolls back the checkbox and reports errors when configuration sync fails', async () => {
    saveProfile.mockResolvedValue({ success: false, errorCode: DistillationErrorCode.PublishFailed });
    const options = setupOptions();
    await render(options).change([]);
    expect(options.onChange.mock.calls).toEqual([[[]], [['agent-2']]]);
    expect(options.onSaved).not.toHaveBeenCalled();
    expect(dispatchEvent.mock.calls[0][0].detail).toBe(DistillationErrorCode.PublishFailed);
    expect(render(options).saving).toBe(false);
  });

  test('accumulates rapid clicks before rerender and serializes saves with fresh revisions', async () => {
    const requests = controlSaves();
    const options = setupOptions();
    const controller = render(options);
    const first = controller.toggle('agent-3');
    const second = controller.toggle('agent-4');
    const third = controller.toggle('agent-2');
    expect(options.onChange.mock.calls).toEqual([
      [['agent-2', 'agent-3']], [['agent-2', 'agent-3', 'agent-4']], [['agent-3', 'agent-4']],
    ]);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].input.updates?.subagentAllowAgentIds).toEqual(['agent-2', 'agent-3']);
    requests[0].complete();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].input.revision).toBe('revision-2');
    expect(requests[1].input.updates?.subagentAllowAgentIds).toEqual(['agent-3', 'agent-4']);
    expect(options.onChange).toHaveBeenCalledTimes(3);
    requests[1].complete();
    await Promise.all([first, second, third]);
    expect(options.onSaved).toHaveBeenLastCalledWith({ ...profile, revision: 'revision-3' }, ['agent-3', 'agent-4']);
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  test('persists deselection clicked while the initial selection is still saving', async () => {
    const requests = controlSaves();
    const options = { ...setupOptions(), selectedAgentIds: [] };
    const controller = render(options);
    const selecting = controller.toggle('agent-3');
    const deselecting = controller.toggle('agent-3');
    expect(options.onChange.mock.calls).toEqual([[['agent-3']], [[]]]);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0].complete();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].input.updates?.subagentAllowAgentIds).toEqual([]);
    requests[1].complete();
    await Promise.all([selecting, deselecting]);
    expect(options.onSaved).toHaveBeenLastCalledWith({ ...profile, revision: 'revision-3' }, []);
  });

  test('coalesces repeated on-off-on clicks without dropping the final selection', async () => {
    const requests = controlSaves();
    const options = { ...setupOptions(), selectedAgentIds: [] };
    const controller = render(options);
    const pending = [controller.toggle('agent-3'), controller.toggle('agent-3'), controller.toggle('agent-3')];
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0].complete();
    await Promise.all(pending);
    expect(requests).toHaveLength(1);
    expect(options.onChange).toHaveBeenLastCalledWith(['agent-3']);
    expect(options.onSaved).toHaveBeenCalledWith(saved, ['agent-3']);
  });

  test('restores the most recently saved selection if a later queued save fails and allows retry', async () => {
    const requests = controlSaves();
    const options = setupOptions();
    const controller = render(options);
    const first = controller.toggle('agent-3');
    const second = controller.toggle('agent-4');
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0].complete();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    requests[1].fail();
    await Promise.all([first, second]);
    expect(options.onChange).toHaveBeenLastCalledWith(['agent-2', 'agent-3']);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    const retry = controller.toggle('agent-4');
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[2].input.revision).toBe('revision-2');
    expect(requests[2].input.updates?.subagentAllowAgentIds).toEqual(['agent-2', 'agent-3', 'agent-4']);
    requests[2].complete();
    await retry;
  });

  test('finishes all queued selections after leaving and waits for the final save before reopening', async () => {
    const requests = controlSaves();
    const options = setupOptions();
    const controller = render(options);
    const first = controller.toggle('agent-3');
    const second = controller.toggle('agent-4');
    hooks.unmount();
    const loaded = vi.fn();
    const reopening = waitForAgentCollaborationSave('agent-1').then(loaded);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0].complete();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(loaded).not.toHaveBeenCalled();
    expect(agentService.refreshAgentConfiguration).not.toHaveBeenCalled();
    requests[1].complete();
    await Promise.all([first, second, reopening]);
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(options.onSaved).not.toHaveBeenCalled();
    expect(agentService.refreshAgentConfiguration).toHaveBeenCalledTimes(1);
  });

  test('continues persistence after leaving without updating an unmounted page', async () => {
    const options = setupOptions();
    const pending = render(options).change(['agent-3']);
    hooks.unmount();
    await pending;
    expect(saveProfile).toHaveBeenCalledTimes(1);
    expect(options.onSaved).not.toHaveBeenCalled();
    expect(agentService.refreshAgentConfiguration).toHaveBeenCalledWith('agent-1');
  });

  test('refreshes shared state only after leaving so other unsaved fields are preserved', async () => {
    const options = setupOptions();
    await render(options).change(['agent-3']);
    expect(agentService.refreshAgentConfiguration).not.toHaveBeenCalled();
    hooks.unmount();
    expect(agentService.refreshAgentConfiguration).toHaveBeenCalledWith('agent-1');
  });

  test('does not apply the previous agents response after switching agents', async () => {
    const previous = setupOptions();
    const pending = render(previous).change(['agent-3']);
    const next = { ...setupOptions(), agentId: 'agent-4' };
    render(next);
    await pending;
    expect(previous.onSaved).not.toHaveBeenCalled();
    expect(next.onSaved).not.toHaveBeenCalled();
    expect(render(next).saving).toBe(false);
  });

  test('does not save before profile loading or during another settings save', async () => {
    await render({ ...setupOptions(), revision: '' }).change([]);
    await render({ ...setupOptions(), disabled: true }).change([]);
    expect(saveProfile).not.toHaveBeenCalled();
  });
});
