import { useEffect, useRef, useState } from 'react';

import { DistillationErrorCode, type ProfileSnapshot } from '../../shared/agentDistillation/contracts';
import { agentService, getMarketEmployeeId } from './agent';
import { unwrapDistillation } from './agentDistillation';
import { i18nService } from './i18n';

const pendingSaves = new Map<string, Promise<unknown>>();

export async function waitForAgentCollaborationSave(agentId: string): Promise<void> {
  while (pendingSaves.has(agentId)) {
    await pendingSaves.get(agentId)?.catch(() => undefined);
  }
}

function trackCollaborationSave<Result>(agentId: string, pending: Promise<Result>): Promise<Result> {
  pendingSaves.set(agentId, pending);
  const clear = () => {
    if (pendingSaves.get(agentId) === pending) pendingSaves.delete(agentId);
  };
  void pending.then(clear, clear);
  return pending;
}

export function saveAgentCollaboration(agentId: string, revision: string, agentIds: string[]): Promise<ProfileSnapshot> {
  return trackCollaborationSave(agentId, persistAgentCollaboration(agentId, revision, agentIds));
}

async function persistAgentCollaboration(agentId: string, revision: string, agentIds: string[]): Promise<ProfileSnapshot> {
  const agent = await window.electron.agents.get(agentId);
  if (!agent) throw new Error(i18nService.t(`distillation.error.${DistillationErrorCode.NotFound}`));
  const profile = await unwrapDistillation(window.electron.agents.distillation.readProfile(agentId));
  if (profile.revision !== revision) throw new Error(i18nService.t(`distillation.error.${DistillationErrorCode.Conflict}`));
  const marketEmployeeId = getMarketEmployeeId(agent.presetId);
  return unwrapDistillation(window.electron.agents.distillation.saveProfile({
    ...profile,
    ...(marketEmployeeId === null ? {} : { marketEmployeeId }),
    updates: {
      name: agent.name, description: agent.description, model: agent.model,
      workingDirectory: agent.workingDirectory ?? '', icon: agent.icon,
      skillIds: agent.skillIds ?? [], subagentAllowAgentIds: agentIds,
      dialogMainTitle: agent.dialogMainTitle, dialogSubTitle: agent.dialogSubTitle,
    },
  }));
}

interface CollaborationAutosaveOptions {
  agentId: string | null;
  revision: string;
  selectedAgentIds: string[];
  disabled: boolean;
  onChange: (agentIds: string[]) => void;
  onSaved: (profile: ProfileSnapshot, agentIds: string[]) => void;
}

const sameAgentIds = (left: string[], right: string[]): boolean => (
  left.length === right.length && left.every((id, index) => id === right[index])
);

function createAutosaveContext(options: CollaborationAutosaveOptions) {
  return {
    agentId: options.agentId, active: true, saving: false, changed: false,
    revision: options.revision,
    confirmed: [...options.selectedAgentIds], desired: [...options.selectedAgentIds],
    inputRevision: options.revision, inputSelection: options.selectedAgentIds,
    pending: undefined as Promise<void> | undefined,
  };
}

export function useAgentCollaborationAutosave(options: CollaborationAutosaveOptions) {
  const [saving, setSaving] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const context = useRef(createAutosaveContext(options));
  const rendered = context.current;
  if (rendered.agentId === options.agentId) {
    if (!rendered.saving && (rendered.inputRevision !== options.revision || !sameAgentIds(rendered.inputSelection, options.selectedAgentIds))) {
      rendered.revision = options.revision;
      rendered.confirmed = [...options.selectedAgentIds];
      rendered.desired = [...options.selectedAgentIds];
    }
    rendered.inputRevision = options.revision;
    rendered.inputSelection = options.selectedAgentIds;
  }
  useEffect(() => {
    const current = createAutosaveContext(optionsRef.current);
    const agentId = optionsRef.current.agentId;
    context.current = current;
    setSaving(false);
    return () => {
      current.active = false;
      if (current.changed && !current.saving && agentId) void agentService.refreshAgentConfiguration(agentId);
    };
  }, [options.agentId]);

  const change = (agentIds: string[]): Promise<void> => {
    const current = context.current;
    const agentId = options.agentId;
    if (options.disabled || !agentId || !current.active || current.agentId !== agentId || !current.revision) return Promise.resolve();
    current.desired = [...agentIds];
    options.onChange(current.desired);
    if (current.saving) return current.pending!;
    if (sameAgentIds(current.confirmed, current.desired)) return Promise.resolve();
    current.saving = true;
    setSaving(true);
    const pending = (async () => {
      try {
        while (!sameAgentIds(current.confirmed, current.desired)) {
          const selected = [...current.desired];
          const profile = await persistAgentCollaboration(agentId, current.revision, selected);
          current.revision = profile.revision;
          current.confirmed = selected;
          current.changed = true;
          if (current.active) options.onSaved(profile, selected);
        }
      } catch (reason) {
        current.desired = [...current.confirmed];
        if (current.active) options.onChange(current.desired);
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: reason instanceof Error ? reason.message : i18nService.t('agentSaveFailed'),
        }));
      } finally {
        current.saving = false;
        if (current.active) setSaving(false);
        else if (current.changed) void agentService.refreshAgentConfiguration(agentId);
      }
    })();
    current.pending = trackCollaborationSave(agentId, pending);
    return current.pending;
  };

  const toggle = (agentId: string): Promise<void> => {
    const selected = context.current.desired;
    return change(selected.includes(agentId) ? selected.filter(id => id !== agentId) : [...selected, agentId]);
  };

  return { saving, change, toggle };
}
