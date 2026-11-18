import path from 'node:path';

import { DistillationErrorCode, DistillationPhase, PROFILE_FILES } from '../../../shared/agentDistillation/contracts';
import type { DistillationArtifacts } from '../artifacts';
import { DistillationError } from '../errors';
import { writeProfileText } from '../safeFiles';
import type { StoredJob } from '../store';
import { experienceSupplementPolicy } from './experienceSupplement';
import { runV13Pipeline, type V13Checkpoint } from './pipeline';
import { initialProfileSources, settingsPriorityPolicy } from './settingsPriority';

export interface TwoPhaseCheckpoint {
  settingsPriorityPolicy?: string;
  base: V13Checkpoint;
  artifacts?: DistillationArtifacts;
  warnings?: string[];
  pendingCapabilities?: string[];
}

export async function runTwoPhasePipeline(options: Parameters<typeof runV13Pipeline>[0]): Promise<boolean> {
  const { stored, save, assertActive } = options;
  assertActive();
  if (initialProfileSources(stored.input.initialProfile).length && !stored.published && !stored.publicationPending
    && stored.twoPhase?.settingsPriorityPolicy !== settingsPriorityPolicy) {
    stored.twoPhase = { base: { slices: {}, profiles: {}, skills: {} }, settingsPriorityPolicy };
    stored.v13 = stored.v13 ? { documents: stored.v13.documents, slices: {}, profiles: {}, skills: {} } : undefined;
    stored.artifacts = undefined;
    stored.job.pendingCapabilities = undefined;
    save();
  }
  const checkpoint = stored.twoPhase ??= { base: { slices: {}, profiles: {}, skills: {} } };
  if (!checkpoint.artifacts) {
    stored.job.phase = DistillationPhase.Base;
    if (stored.job.files.length && !stored.v13?.sources) {
      await runV13Pipeline({ ...options, preflightOnly: true });
      assertActive();
    }
    const draft: StoredJob = { ...stored, input: { ...stored.input, files: [] },
      job: { ...stored.job, files: [], warnings: [] }, v13: checkpoint.base, artifacts: undefined };
    const saveBase = () => {
      checkpoint.base = draft.v13!;
      stored.job.validationIssues = draft.job.validationIssues;
      stored.job.validationCounts = draft.job.validationCounts;
      save();
    };
    save();
    const ready = await runV13Pipeline({ ...options, stored: draft, directory: path.join(options.directory, 'base'), save: saveBase,
      deferModelRendering: stored.job.files.length > 0,
      stage: (stage, completed, total) => {
        draft.job.stage = stage;
        options.stage(stage, completed, total);
      } });
    if (!ready) return false;
    assertActive();
    checkpoint.artifacts = draft.artifacts;
    checkpoint.warnings = draft.job.warnings;
    checkpoint.pendingCapabilities = draft.job.pendingCapabilities;
    saveBase();
  }
  const base = checkpoint.base.resolved;
  if (!base || !checkpoint.artifacts) throw new DistillationError(DistillationErrorCode.InvalidOutput, 'Missing completed base distillation');
  for (const file of PROFILE_FILES) {
    assertActive();
    writeProfileText(path.join(options.directory, 'base', 'draft', file), checkpoint.artifacts.files[file]);
  }
  for (const skill of checkpoint.artifacts.skills) {
    assertActive();
    writeProfileText(path.join(options.directory, 'base', 'draft', 'skills', skill.id, 'SKILL.md'), skill.content);
  }
  if (!stored.job.files.length) {
    stored.v13 = checkpoint.base;
    stored.artifacts = checkpoint.artifacts;
    stored.job.warnings = checkpoint.warnings ?? [];
    stored.job.pendingCapabilities = checkpoint.pendingCapabilities;
  } else {
    if (stored.v13?.experience && stored.v13.experience.policy !== experienceSupplementPolicy && !stored.publicationPending) {
      stored.v13 = { sources: stored.v13.sources, documents: stored.v13.documents, slices: {}, profiles: {}, skills: {} };
      stored.artifacts = undefined;
    }
    stored.job.phase = DistillationPhase.Experience;
    save();
    const ready = await runV13Pipeline({ ...options, experienceBase: base });
    if (!ready) return false;
  }
  assertActive();
  stored.job.phase = DistillationPhase.Publication;
  save();
  return true;
}
