import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import { containsAgentsManagedMarker, findAgentsManagedMarkerIndex } from '../../shared/agent/agentsMd';
import {
  DistillationErrorCode, DISTILLED_SKILL_PREFIX, marketProfileSaveSchema,
  PROFILE_FILES, ProfileFile, type ProfileSaveInput, profileSaveSchema, type ProfileSnapshot,
} from '../../shared/agentDistillation/contracts';
import { getEmptyProfileFile } from '../../shared/agentDistillation/profileValidation';
import { readableDistilledSkillReferences } from '../../shared/skills/distilledNames';
import type { AgentManager } from '../agentManager';
import type { Agent, UpdateAgentRequest } from '../coworkStore';
import { DistillationError } from './errors';
import { assertSafePath, writeProfileText } from './safeFiles';
import type { DistillationStore } from './store';

interface ProfileDependencies {
  agents: Pick<AgentManager, 'getAgent' | 'updateAgent'>;
  workspace: (agentId: string) => string;
  sync: () => Promise<{ success: boolean }>;
  assertOwner: (agentId: string) => void;
  skillNames?: () => Array<{ skillKey: string; nameZh?: string }>;
}

const JOURNAL_NAME = '.nextwork-profile-pending.json';
const journalFilesSchema = z.object({ 'AGENTS.md': z.string(), 'IDENTITY.md': z.string(), 'SOUL.md': z.string(), 'USER.md': z.string() }).strict();
const journalUpdatesSchema = profileSaveSchema.shape.updates.unwrap().extend({ systemPrompt: z.string(), identity: z.string() });
const journalSchema = z.object({ agentId: z.string(), before: journalFilesSchema, next: journalFilesSchema, updates: journalUpdatesSchema, nextUpdates: journalUpdatesSchema }).strict();

function profileMetadata(agent: Agent): UpdateAgentRequest {
  return {
    name: agent.name, description: agent.description, systemPrompt: agent.systemPrompt, identity: agent.identity,
    model: agent.model, workingDirectory: agent.workingDirectory ?? '', icon: agent.icon, skillIds: agent.skillIds ?? [],
    subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [], dialogMainTitle: agent.dialogMainTitle, dialogSubTitle: agent.dialogSubTitle,
    usageExample: agent.usageExample ?? '', quickCommands: agent.quickCommands ?? [],
    marketUpdateTime: agent.marketUpdateTime ?? '', marketContentUpdateTime: agent.marketContentUpdateTime ?? '',
  };
}

export function profileRevision(files: Record<ProfileFile, string>, metadata?: UpdateAgentRequest): string {
  return crypto.createHash('sha256').update(JSON.stringify([PROFILE_FILES.map(file => [file, files[file]]), metadata])).digest('hex');
}

export function editableAgentsContent(content: string): string {
  const marker = findAgentsManagedMarkerIndex(content);
  return (marker >= 0 ? content.slice(0, marker) : content).trimEnd();
}

export function composeAgentsContent(editable: string, previous: string): string {
  if (containsAgentsManagedMarker(editable)) throw new DistillationError(DistillationErrorCode.Security);
  const marker = findAgentsManagedMarkerIndex(previous);
  return `${editable.trimEnd()}${marker >= 0 ? `\n\n${previous.slice(marker).trimEnd()}` : ''}\n`;
}

export class AgentProfileService {
  private readonly locks = new Set<string>();
  private readonly pendingSync = new Set<string>();

  constructor(private readonly deps: ProfileDependencies, private readonly store: Pick<DistillationStore, 'saveProfile'>) {}

  read(agentId: string): ProfileSnapshot {
    this.deps.assertOwner(agentId);
    if (!this.locks.has(agentId)) this.recover(agentId);
    const files = this.readRaw(agentId);
    files[ProfileFile.Agents] = editableAgentsContent(files[ProfileFile.Agents]);
    const agent = this.deps.agents.getAgent(agentId);
    if (!agent) throw new DistillationError(DistillationErrorCode.NotFound);
    if (this.deps.skillNames && files[ProfileFile.Agents].includes(`「${DISTILLED_SKILL_PREFIX}`)) {
      files[ProfileFile.Agents] = readableDistilledSkillReferences(files[ProfileFile.Agents], this.deps.skillNames());
    }
    return { agentId, revision: profileRevision(files, profileMetadata(agent)), files };
  }

  async save(raw: ProfileSaveInput): Promise<ProfileSnapshot> {
    const marketProfile = typeof raw === 'object' && raw !== null && 'marketEmployeeId' in raw;
    const parsed = (marketProfile ? marketProfileSaveSchema : profileSaveSchema).safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map(issue => {
        let value: unknown = raw;
        for (const segment of issue.path) {
          value = value !== null && typeof value === 'object'
            ? (value as Record<PropertyKey, unknown>)[segment]
            : undefined;
        }
        return {
          path: issue.path.map(String).join('.') || '<request>',
          code: issue.code,
          ...(typeof value === 'string' || Array.isArray(value) ? { length: value.length } : {}),
          ...('maximum' in issue ? { maximum: String(issue.maximum) } : {}),
          ...('minimum' in issue ? { minimum: String(issue.minimum) } : {}),
        };
      });
      console.warn('[Distillation] Profile save validation failed', { marketProfile, issues });
      throw new DistillationError(DistillationErrorCode.InvalidInput, JSON.stringify(issues));
    }
    const input = parsed.data;
    this.deps.assertOwner(input.agentId);
    if (!('marketEmployeeId' in input) && getEmptyProfileFile(input.files)) {
      throw new DistillationError(DistillationErrorCode.ProfileEmpty);
    }
    if (this.locks.has(input.agentId)) throw new DistillationError(DistillationErrorCode.Conflict);
    const current = this.read(input.agentId);
    if (current.revision !== input.revision) throw new DistillationError(DistillationErrorCode.Conflict);
    if (containsAgentsManagedMarker(input.files[ProfileFile.Agents])) throw new DistillationError(DistillationErrorCode.Security);
    const agent = this.deps.agents.getAgent(input.agentId);
    if (!agent) throw new DistillationError(DistillationErrorCode.NotFound);
    if ('marketEmployeeId' in input && agent.presetId !== `market-${input.marketEmployeeId}`) {
      throw new DistillationError(DistillationErrorCode.InvalidInput);
    }
    const before = this.readRaw(input.agentId);
    const directory = this.deps.workspace(input.agentId);
    const journalPath = path.join(directory, JOURNAL_NAME);
    if (fs.existsSync(journalPath)) throw new DistillationError(DistillationErrorCode.Conflict);
    const updates = profileMetadata(agent);
    const next = { ...input.files, [ProfileFile.Agents]: composeAgentsContent(input.files[ProfileFile.Agents], before[ProfileFile.Agents]) };
    const nextUpdates = { ...updates, ...input.updates, systemPrompt: input.files[ProfileFile.Soul].trim(), identity: input.files[ProfileFile.Identity].trim() };
    // Only a fully unchanged, validated save can skip delivery. A recovered journal
    // still needs a sync to reconcile the gateway with the restored local state.
    if (!this.pendingSync.has(input.agentId) && PROFILE_FILES.every(file => before[file] === next[file])
      && isDeepStrictEqual(updates, nextUpdates)) return current;
    this.locks.add(input.agentId);
    let journalWritten = false;
    try {
      writeProfileText(journalPath, JSON.stringify({ agentId: input.agentId, before, next, updates, nextUpdates }));
      journalWritten = true;
      this.deps.agents.updateAgent(input.agentId, nextUpdates);
      for (const file of PROFILE_FILES) {
        if (before[file] !== next[file]) writeProfileText(path.join(directory, file), next[file]);
      }
      if (!(await this.deps.sync()).success) throw new DistillationError(DistillationErrorCode.PublishFailed);
      this.deps.assertOwner(input.agentId);
      const snapshot = this.read(input.agentId);
      if (PROFILE_FILES.some(file => snapshot.files[file].trim() !== input.files[file].trim())) throw new DistillationError(DistillationErrorCode.Conflict);
      this.store.saveProfile(input.agentId, snapshot.revision, snapshot);
      fs.unlinkSync(journalPath);
      this.pendingSync.delete(input.agentId);
      // [2026-11-20] agent 目录热更新不再刷 IM 会话 cwd（单向泵拆除，方案 A）。
      return snapshot;
    } catch (error) {
      if (journalWritten) {
        const recovery = this.recover(input.agentId);
        if (recovery === 'preserved') throw new DistillationError(DistillationErrorCode.Conflict, undefined, error);
        const result = await this.deps.sync().catch(() => ({ success: false }));
        if (result.success) this.pendingSync.delete(input.agentId);
      }
      throw error;
    } finally { this.locks.delete(input.agentId); }
  }

  recover(agentId: string): 'none' | 'rolled-back' | 'preserved' {
    this.deps.assertOwner(agentId);
    const directory = this.deps.workspace(agentId);
    const journalPath = path.join(directory, JOURNAL_NAME);
    assertSafePath(journalPath);
    if (!fs.existsSync(journalPath)) return 'none';
    if (fs.statSync(journalPath).size > 20 * 1024 * 1024) throw new DistillationError(DistillationErrorCode.Security);
    const journal = journalSchema.parse(JSON.parse(fs.readFileSync(journalPath, 'utf8')));
    if (journal.agentId !== agentId) throw new DistillationError(DistillationErrorCode.Security);
    // read() may recover before save(); retain reconciliation work across both entry points.
    this.pendingSync.add(agentId);
    const current = this.readRaw(agentId);
    const conflicts: string[] = [];
    for (const file of PROFILE_FILES) {
      const normalize = file === ProfileFile.Agents ? editableAgentsContent
        : file === ProfileFile.Soul || file === ProfileFile.Identity ? (content: string) => content.trim() : (content: string) => content;
      const text = normalize(current[file]);
      if (text !== normalize(journal.before[file]) && text !== normalize(journal.next[file])) conflicts.push(file);
    }
    const agent = this.deps.agents.getAgent(agentId);
    if (!agent) throw new DistillationError(DistillationErrorCode.NotFound);
    const metadata = profileMetadata(agent);
    for (const key of Object.keys(metadata) as Array<keyof typeof journal.updates>) {
      const value = JSON.stringify(metadata[key]);
      if (value !== JSON.stringify(journal.updates[key]) && value !== JSON.stringify(journal.nextUpdates[key])) conflicts.push(`metadata.${key}`);
    }
    if (conflicts.length) {
      const backup = `.nextwork-profile-recovery-${crypto.randomUUID()}.json`;
      writeProfileText(path.join(directory, backup), JSON.stringify({ version: 1, recoveredAt: Date.now(),
        conflicts, journal, current: { files: current, updates: metadata } }));
      fs.unlinkSync(journalPath);
      console.warn('[Distillation] Preserved newer profile and archived stale recovery journal', { agentId, conflicts, backup });
      return 'preserved';
    }
    for (const file of PROFILE_FILES) writeProfileText(path.join(directory, file), file === ProfileFile.Agents
      ? composeAgentsContent(editableAgentsContent(journal.before[file]), current[file]) : journal.before[file]);
    this.deps.agents.updateAgent(agentId, journal.updates);
    fs.unlinkSync(journalPath);
    return 'rolled-back';
  }

  private readRaw(agentId: string): Record<ProfileFile, string> {
    const directory = this.deps.workspace(agentId);
    return Object.fromEntries(PROFILE_FILES.map(file => {
      const filePath = path.join(directory, file);
      assertSafePath(filePath);
      if (!fs.existsSync(filePath)) return [file, ''];
      if (fs.statSync(filePath).size > 1024 * 1024) throw new DistillationError(DistillationErrorCode.TooLarge);
      return [file, fs.readFileSync(filePath, 'utf8')];
    })) as Record<ProfileFile, string>;
  }
}
