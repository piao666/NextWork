import { ConflictKind, EvidenceConfidence, type ExtractionConflict, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, NoticeKind, type ResolutionResult } from '../../../shared/agentDistillation/v131';
import { locatePath } from '../v13/decisions';
import { type EvidenceInput, evidenceSources, validateExtractionEvidence, validateExtractionReferences } from '../v13/evidence';
import { assertChangesMatch, pathsOverlap } from './changes';
import { assertRestrictionEvidence, type RestrictionReviewCheck } from './restrictionEvidence';

interface Fact { text: string; evidence: string; confidence?: string; path: string }

function facts(value: unknown, path = ''): Fact[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap((item, index) => facts(item, `${path}[${index}]`));
  const item = value as Record<string, unknown>;
  const text = item.value ?? item.action ?? item.text;
  const found = typeof text === 'string' && typeof item.evidence === 'string'
    ? [{ text, evidence: item.evidence, confidence: typeof item.confidence === 'string' ? item.confidence : undefined, path }] : [];
  return [...found, ...Object.entries(item).flatMap(([key, child]) => facts(child, path ? `${path}.${key}` : key))];
}

export function derivedConfidenceIssues(original: ExtractionV13, resolved: ExtractionV13, sources: EvidenceInput[]): Fact[] {
  const known = facts(original);
  return facts(resolved).filter(fact => fact.confidence !== EvidenceConfidence.Medium && fact.confidence !== EvidenceConfidence.Low
    && !known.some(item => item.text === fact.text) && !sources.some(source => source.text.includes(fact.text)));
}

export function validateConflictPaths(extraction: ExtractionV13, conflicts: ExtractionConflict[]): void {
  for (const conflict of conflicts) {
    const values = conflict.in.map(location => locatePath(extraction, location).value);
    if (conflict.in.length >= 2 || conflict.type === ConflictKind.Misplaced) continue;
    if (conflict.type === ConflictKind.Contradiction && facts(values[0]).some(fact => fact.evidence.includes('｜另见：'))) continue;
    throw new Error('Conflict requires two paths, except misplaced or a contradiction with multiple sources in one field');
  }
}

export function validateResolutionResult(original: ExtractionV13, conflicts: ExtractionConflict[], result: ResolutionResult, sources: EvidenceInput[], requestReview?: (check: RestrictionReviewCheck) => void): void {
  const resolved = result.resolved_extraction;
  if (conflicts.some((_conflict, index) => result.decisions.filter(decision => decision.conflict === index).length !== 1)) {
    throw new Error('Each input conflict requires exactly one resolved decision');
  }
  for (const decision of result.decisions) {
    if (decision.conflict !== null && decision.conflict >= conflicts.length) throw new Error('Unknown conflict index');
    decision.paths.forEach(location => locatePath(original, location));
    if (decision.conflict !== null && !decision.paths.some(location => conflicts[decision.conflict!].in.some(inputPath => pathsOverlap(inputPath, location)))) {
      throw new Error(`Decision paths do not address conflict ${decision.conflict}`);
    }
    decision.evidence.forEach(evidence => evidenceSources(evidence, sources));
    for (const change of decision.changes) {
      if (change.op === ChangeOp.Keep) continue;
      if (!decision.evidence.length) throw new Error('Changes require original evidence');
      if (!decision.paths.some(location => pathsOverlap(location, change.path))) throw new Error(`Change is unrelated to decision paths: ${change.path}`);
    }
    if (Object.values(NoticeKind).some(kind => kind === decision.strategy) && !result.notices.some(notice => notice.conflict === decision.conflict && notice.kind === decision.strategy)) {
      throw new Error(`Strategy requires a non-blocking notice: ${decision.strategy}`);
    }
  }
  for (const notice of result.notices) {
    if (notice.conflict !== null && !result.decisions.some(decision => decision.conflict === notice.conflict)) throw new Error('Notice refers to an unknown decision');
    notice.affected_paths.forEach(location => locatePath(original, location));
  }
  assertChangesMatch(original, resolved, result.decisions.flatMap(decision => decision.changes));
  validateExtractionEvidence(resolved, sources);
  validateExtractionReferences(resolved);
  if (resolved.identity.name?.value !== original.identity.name?.value) throw new Error('The submitted identity name must be retained');
  if (resolved.user.observed?.value !== original.user.observed?.value) throw new Error('The observation date must be retained');
  for (const task of original.agents.mission.tasks) {
    if (!resolved.agents.mission.tasks.some(candidate => candidate.name === task.name)) throw new Error(`Original task must be retained: ${task.name}`);
  }
  if (resolved.agents.mission.tasks.some(task => !original.agents.mission.tasks.some(candidate => candidate.name === task.name))) throw new Error('Resolution cannot invent new tasks');
  for (const skill of resolved.skills) {
    if (!original.skills.some(candidate => candidate.id === skill.id)) throw new Error('Resolution must preserve existing skill IDs');
    if (skill.steps.some((step, index) => step.no !== index + 1)) throw new Error('Resolved steps require consecutive numbering');
  }
  const known = facts(original);
  const current = facts(resolved);
  const confidenceIssues = derivedConfidenceIssues(original, resolved, sources);
  if (confidenceIssues.length) throw new Error(`Derived text requires medium or low confidence: ${confidenceIssues.map(fact => fact.path).join('; ')}`);
  assertRestrictionEvidence(known, current, result, sources, requestReview);
  for (const [index, task] of resolved.agents.mission.tasks.entries()) {
    if (task.skill_id !== null) continue;
    const originalIndex = original.agents.mission.tasks.findIndex(candidate => candidate.name === task.name);
    if (!result.notices.some(notice => notice.kind === NoticeKind.Unavailable && notice.affected_paths.some(location => pathsOverlap(location, `agents.mission.tasks[${originalIndex}]`)))) {
      throw new Error(`Unconfigured task requires a retained_unavailable notice: agents.mission.tasks[${index}]`);
    }
  }
}
