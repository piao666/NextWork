import { DistillationErrorCode, DistillationWarning } from '../../../shared/agentDistillation/contracts';
import { SkillReuseCoverage, SkillReuseMatchingRevision, SkillReuseMode, SkillReusePolicy, type SkillReuseReport, SkillReuseStatus } from '../../../shared/agentDistillation/skillReuse';
import { checkCancelled, DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import type { StoredJob } from '../store';
import { type ReusableSkill, reuseHash } from './catalog';
import { matchReusableSkills } from './matcher';

export interface SkillReuseSnapshot {
  policy: string;
  matchingRevision?: number;
  artifactHash: string;
  manualSkillIds: string[];
  replacedIds: string[];
  report: SkillReuseReport;
}

export const reuseArtifactHash = (stored: StoredJob): string => reuseHash(JSON.stringify([stored.input, stored.artifacts]));

function updateReport(stored: StoredJob): void {
  const snapshot = stored.skillReuse!;
  const reused = snapshot.report.matches.filter(match => match.mode === SkillReuseMode.Reuse);
  snapshot.replacedIds = snapshot.replacedIds.filter(id => {
    const task = stored.artifacts?.skills.find(skill => skill.id === id);
    return task && !task.knowledge && !task.assets?.length && !stored.accepted?.length
      && reused.some(match => match.coverage === SkillReuseCoverage.Full && match.taskIds.includes(id));
  });
  snapshot.report.generatedCount = (stored.artifacts?.skills.length ?? 0) - snapshot.replacedIds.length;
  snapshot.report.replacedCount = snapshot.replacedIds.length;
  stored.job.skillReuse = structuredClone(snapshot.report);
  stored.job.warnings = stored.job.warnings.filter(warning => warning !== DistillationWarning.SkillReuseDeferred && warning !== DistillationWarning.SkillReuseReview);
  if (snapshot.report.status === SkillReuseStatus.Deferred || snapshot.report.incompleteCatalog) stored.job.warnings.push(DistillationWarning.SkillReuseDeferred);
  if (snapshot.report.matches.some(match => match.mode === SkillReuseMode.Recommend || match.prerequisites.length)) stored.job.warnings.push(DistillationWarning.SkillReuseReview);
}

export async function prepareSkillReuse(options: {
  stored: StoredJob; signal: AbortSignal; generate: GenerateText;
  load: (signal: AbortSignal) => Promise<{ skills: ReusableSkill[]; incomplete: boolean }>;
  assertActive: () => void; save: () => void;
}): Promise<void> {
  const { stored, signal, assertActive, save } = options;
  assertActive();
  if (stored.published || stored.publicationPending) return;
  const artifactHash = reuseArtifactHash(stored);
  if (stored.skillReuse?.policy === SkillReusePolicy && stored.skillReuse.matchingRevision === SkillReuseMatchingRevision
    && stored.skillReuse.artifactHash === artifactHash) return;
  const snapshot: SkillReuseSnapshot = { policy: SkillReusePolicy, matchingRevision: SkillReuseMatchingRevision,
    artifactHash, manualSkillIds: [...stored.input.skillIds], replacedIds: [],
    report: { status: SkillReuseStatus.Unmatched, matches: [], generatedCount: stored.artifacts?.skills.length ?? 0, replacedCount: 0 } };
  try {
    const library = await options.load(signal);
    assertActive();
    snapshot.manualSkillIds = [...new Set(stored.input.skillIds.map(id => library.skills.find(skill => skill.id === id || skill.aliases?.includes(id))?.id ?? id))];
    const result = await matchReusableSkills({ ...options, skills: library.skills });
    assertActive();
    let slots = Math.max(0, 100 - snapshot.manualSkillIds.length - (stored.artifacts?.skills.length ?? 0));
    snapshot.report.matches = result.matches.map(match => {
      if (match.mode !== SkillReuseMode.Reuse || snapshot.manualSkillIds.includes(match.id)) return match;
      if (slots > 0) { slots -= 1; return match; }
      return { ...match, mode: SkillReuseMode.Recommend };
    });
    snapshot.replacedIds = result.completeTaskIds.filter(id => snapshot.report.matches.some(match => match.mode === SkillReuseMode.Reuse
      && match.coverage === SkillReuseCoverage.Full && match.taskIds.includes(id)));
    snapshot.report.status = result.deferred ? SkillReuseStatus.Deferred : result.matches.length ? SkillReuseStatus.Matched : SkillReuseStatus.Unmatched;
    snapshot.report.incompleteCatalog = library.incomplete || undefined;
  } catch (error) {
    checkCancelled(signal);
    assertActive();
    snapshot.report.status = SkillReuseStatus.Deferred;
    console.warn('[DistillationSkillReuse] Matching unavailable; retaining validated employee artifacts.', error);
  }
  assertActive();
  stored.skillReuse = snapshot;
  updateReport(stored);
  save();
  console.log('[DistillationSkillReuse] Matching completed', { jobId: stored.job.id, status: snapshot.report.status,
    reused: snapshot.report.matches.filter(match => match.mode === SkillReuseMode.Reuse).map(match => match.id),
    recommended: snapshot.report.matches.filter(match => match.mode === SkillReuseMode.Recommend).map(match => match.id),
    replaced: snapshot.replacedIds.length, generated: snapshot.report.generatedCount });
}

export function revalidateSkillReuse(stored: StoredJob, available: readonly ReusableSkill[]): void {
  const snapshot = stored.skillReuse;
  if (!snapshot) return;
  if (snapshot.policy !== SkillReusePolicy || snapshot.artifactHash !== reuseArtifactHash(stored)) {
    throw new DistillationError(DistillationErrorCode.Conflict, 'Skill reuse snapshot no longer matches employee artifacts');
  }
  for (const match of snapshot.report.matches) {
    if (match.mode !== SkillReuseMode.Reuse) continue;
    if (available.some(skill => skill.id === match.id && skill.hash === match.hash && skill.version === match.version)) continue;
    if (stored.publicationPending) throw new DistillationError(DistillationErrorCode.Conflict, 'A reused skill changed during publication');
    match.mode = SkillReuseMode.Recommend;
    snapshot.report.status = SkillReuseStatus.Deferred;
  }
  updateReport(stored);
}

export function publicationSkills(stored: StoredJob) {
  const replaced = new Set(stored.skillReuse?.replacedIds ?? []);
  return stored.artifacts!.skills.filter(skill => !replaced.has(skill.id) || skill.knowledge || skill.assets?.length || stored.accepted?.length);
}

export function publicationSkillIds(stored: StoredJob): string[] {
  return [...new Set([...(stored.skillReuse?.manualSkillIds ?? stored.input.skillIds),
    ...(stored.skillReuse?.report.matches.filter(match => match.mode === SkillReuseMode.Reuse).map(match => match.id) ?? []),
    ...publicationSkills(stored).map(skill => skill.id)])];
}
