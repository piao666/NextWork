import crypto from 'node:crypto';

import { DistillationErrorCode, DistillationStage } from '../../../shared/agentDistillation/contracts';
import { EvidenceSource, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ExtractionContract } from '../../../shared/agentDistillation/v133';
import { checkCancelled, DistillationError, TruncatedModelOutputError } from '../errors';
import type { GenerateText } from '../generation';
import type { DistillationPrompts } from '../prompts';
import { type BusinessRiskReview, changedBusinessBoundaries, reviewBusinessRisk } from '../v131/businessRisk';
import { hasTemporaryContentProvenance } from '../v133/contentProvenance';
import { locatePath } from './decisions';
import { compactEvidenceReferences, type EvidenceInput, evidenceSources, validateExtractionEvidence, validateExtractionReferences } from './evidence';
import { supplementExperience, validateSupplementIdentity } from './experienceSupplement';
import { assertFactLedger, type FactLedger, factLedgerPolicy, registerFacts } from './factLedger';
import { reviewFactLedger } from './factReview';
import { collectIncrementalIssues, IncrementalIssueKind, IncrementalReviewError, type IncrementalReviewIssue, IncrementalReviewLimits, IncrementalReviewRecovery } from './incrementalReview';
import type { LongBatchPlan } from './longBatchPlan';
import { type LongExperienceCheckpoint, LongExperienceLimits, type LongLearning, prepareLongExperience } from './longExperience';
import { type LongCoverageCheckpoint, LongCoverageStatus, reviewLongExperience } from './longExperienceReview';
import type { ValidationFeedback } from './model';
import { packAdjacentNotes, skillCapacity } from './noteOrganization';
import { referenceEligible } from './referenceFacts';
import { assertRenderable } from './rendering';
import { sourceReferences } from './sourceReferences';

export const incrementalExperiencePolicy = 'transactional-long-experience-v1';
const digest = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uniqueSources = (sources: EvidenceInput[]) => [...new Map(sources.map(source => [digest(source), source])).values()];
const smallerBatchRequired = (error: unknown) => error instanceof TruncatedModelOutputError
  || error instanceof DistillationError && error.code === DistillationErrorCode.TooLarge;
interface CoverageState { review: LongCoverageCheckpoint; pathHash: string }
interface LearningGroup {
  key: string; sources: string[]; learnings: Array<{ text: string; evidence: string[] }>; coverage?: CoverageState;
}
interface PendingUpdate {
  key: string; baseHash: string; candidate?: ExtractionV13; feedback?: string;
  coverage: Record<string, CoverageState>; risks: BusinessRiskReview[];
  repairSources?: string[];
  needsRepair?: boolean;
  referenceChecked?: boolean;
  facts?: FactLedger;
}
export interface IncrementalExperienceCheckpoint {
  groupSize?: number;
  policy: string; fingerprint: string; result: ExtractionV13; groups: LearningGroup[];
  catalog: Record<string, EvidenceInput>; requests: number; splits: Record<string, boolean>;
  pending?: PendingUpdate; complete?: boolean;
  facts?: FactLedger;
}

export function coveragePathHash(candidate: ExtractionV13, review: LongCoverageCheckpoint): string | undefined {
  try {
    if (review.result.coverage.some(entry => entry.status === LongCoverageStatus.Superseded && !entry.evidence?.length)) return;
    if (review.result.coverage.some(entry => ![LongCoverageStatus.Covered, LongCoverageStatus.Superseded].some(status => status === entry.status))) return;
    return digest(review.result.coverage.map(entry => entry.paths.map(location => [location, locatePath(candidate, location).value])));
  } catch { return; }
}

export function referencedSources(value: unknown, sources: EvidenceInput[]): EvidenceInput[] {
  if (!value || typeof value !== 'object') return [];
  const selected = 'evidence' in value && typeof value.evidence === 'string' ? evidenceSources(value.evidence, sources) : [];
  return uniqueSources([...selected, ...Object.values(value).flatMap(child => referencedSources(child, sources))]);
}

export async function incrementLongExperience(options: {
  base: ExtractionV13; sources: EvidenceInput[]; identity: unknown; prompts: DistillationPrompts;
  generate: GenerateText; signal: AbortSignal; checkpoint?: IncrementalExperienceCheckpoint;
  extractionCheckpoint?: LongExperienceCheckpoint;
  save: (checkpoint: IncrementalExperienceCheckpoint) => void;
  saveExtraction: (checkpoint: LongExperienceCheckpoint) => void;
  progress: (stage: DistillationStage, completed: number, total: number) => void;
  onValidationError?: (feedback: ValidationFeedback) => void;
  validateCandidate?: (candidate: ExtractionV13, sources: EvidenceInput[]) => void;
  validateCoverage?: (candidate: ExtractionV13, ledger: FactLedger, sources: EvidenceInput[]) => void;
  availableFiles?: Array<{ id: string; name: string }>;
  useFactLedger?: boolean;
  referenceArchive?: EvidenceInput[];
  batchPlan?: LongBatchPlan;
}): Promise<{ result: ExtractionV13; sources: EvidenceInput[]; batches: number; ignored: number }> {
  checkCancelled(options.signal);
  const fingerprint = digest([incrementalExperiencePolicy, options.identity, options.base, options.sources]);
  const context = options.sources.filter(source => source.src !== EvidenceSource.Doc);
  const state: IncrementalExperienceCheckpoint = options.checkpoint ? structuredClone(options.checkpoint) : { policy: incrementalExperiencePolicy, fingerprint, result: structuredClone(options.base),
    groups: [], catalog: {}, requests: 0, splits: {},
    ...(options.useFactLedger ? { facts: { policy: factLedgerPolicy, facts: {} } } : {}) };
  if (state.fingerprint !== fingerprint || state.policy !== incrementalExperiencePolicy) throw new DistillationError(DistillationErrorCode.SourceMismatch);
  if (hasTemporaryContentProvenance(state.result)) {
    console.info('[Distillation] Replaying incremental updates with stale request-local provenance; extracted material and request budget are retained');
    state.result = structuredClone(options.base);
    state.groups = [];
    state.catalog = {};
    state.splits = {};
    if (state.facts) state.facts = { policy: factLedgerPolicy, facts: {} };
    delete state.complete;
    delete state.pending;
  } else if (hasTemporaryContentProvenance(state.pending?.candidate)) {
    console.info('[Distillation] Rebuilding the pending update with stale request-local provenance from the committed draft');
    delete state.pending;
  }
  const save = () => { checkCancelled(options.signal); options.save(structuredClone(state)); };
  state.groupSize ??= options.checkpoint ? 8 : options.referenceArchive ? 24 : 8;
  if (!Number.isInteger(state.groupSize) || state.groupSize < 1 || state.groupSize > 24) throw new DistillationError(DistillationErrorCode.SourceMismatch, 'Invalid persisted learning group size');
  const allSources = (additional: EvidenceInput[] = []) => uniqueSources([...context, ...Object.values(state.catalog), ...additional]);
  const validate = (candidate: ExtractionV13, sources: EvidenceInput[]) => {
    validateSupplementIdentity(options.base, candidate);
    validateExtractionEvidence(candidate, sources, '', Boolean(options.prompts.v13?.extractionContract));
    validateExtractionReferences(candidate, true);
    assertRenderable(candidate, true);
    options.validateCandidate?.(candidate, sources);
  };
  const generate: GenerateText = async request => {
    checkCancelled(options.signal);
    if (state.requests >= LongExperienceLimits.Calls) throw new DistillationError(DistillationErrorCode.ProcessingBudget, 'Incremental experience exhausted its persisted request budget; committed results retained');
    state.requests += 1;
    save();
    return options.generate(request);
  };
  save();
  const update = async (key: string, items: LongLearning[]): Promise<void> => {
    checkCancelled(options.signal);
    if (state.groups.some(group => group.key === key)) return;
    const split = async () => {
      if (items.length < 2) throw new DistillationError(DistillationErrorCode.MaterialTooDense, 'One incremental learning and the current candidate exceed the model capacity');
      const middle = Math.ceil(items.length / 2);
      await update(`${key}:0`, items.slice(0, middle));
      await update(`${key}:1`, items.slice(middle));
    };
    if (state.splits[key] && items.length > 1) return split();
    if (state.splits[key]) { delete state.splits[key]; save(); }
    const currentSources = uniqueSources(items.flatMap(item => item.evidence));
    const sources = allSources(currentSources);
    const group: LearningGroup = { key, sources: currentSources.map(digest), learnings: items.map(item => ({ text: item.text,
      evidence: [...new Set(sourceReferences(item.evidence).map(reference => reference.id))] })) };
    if (!items.length) { state.groups.push(group); save(); return; }
    if (state.pending && (state.pending.key !== key || state.pending.baseHash !== digest(state.result))) {
      throw new DistillationError(DistillationErrorCode.SourceMismatch, 'Incremental transaction does not match the committed candidate');
    }
    const pending = state.pending ??= { key, baseHash: digest(state.result), coverage: {}, risks: [] };
    if (state.facts) {
      pending.facts ??= structuredClone(state.facts);
      registerFacts(pending.facts, items);
    }
    save();
    let updatingFacts = false;
    const recovery = new IncrementalReviewRecovery();
    try {
      if (options.referenceArchive && pending.facts && !pending.candidate && !pending.referenceChecked
        && Object.values(pending.facts.facts).some(fact => !fact.binding && !fact.reference && referenceEligible(fact, options.referenceArchive!))) {
        await reviewFactLedger({ ledger: pending.facts, candidate: state.result, context, sources,
          referenceArchive: options.referenceArchive, preflight: true, generate, signal: options.signal, save,
          progress: () => options.progress(DistillationStage.Verify, state.groups.length, state.groups.length + 1),
          onValidationError: options.onValidationError });
        pending.referenceChecked = true;
        if (Object.values(pending.facts.facts).every(fact => fact.binding || fact.reference)) pending.candidate = structuredClone(state.result);
        save();
      }
      for (let attempt = 0; attempt < IncrementalReviewLimits.Rounds; attempt += 1) {
        checkCancelled(options.signal);
        if (!pending.candidate || pending.needsRepair) {
          options.progress(DistillationStage.Reconcile, state.groups.length, state.groups.length + 1);
          const repairSources = sources.filter(source => pending.repairSources?.includes(digest(source)));
          let base = pending.facts ? packAdjacentNotes(state.result) : state.result;
          if (!pending.candidate && skillCapacity(base).some(skill => skill.needsOrganization)) {
            try {
              base = await supplementExperience({ base, sources, prompts: options.prompts, generate, signal: options.signal,
                save: () => {}, onValidationError: options.onValidationError, retryTruncatedOutput: false,
                repairCandidate: base, modelSources: sources, capacityOnly: true, availableFiles: options.availableFiles,
                reviewFeedback: `Capacity maintenance only: ${JSON.stringify(skillCapacity(base))}. Reorganize existing content before learning more. ${skillCapacity(base).some(skill => skill.characters >= 12000)
                  ? 'Text volume is full: noteMerges cannot solve this. This round create a grounded independent subtask Skill with complete required fields and notes=[], add its mission task and routing, then use noteTransfers to move related original notes into it. Leave each source skill below 12000 content characters and <=70 notes. Do not spend this round on noteMerges.'
                  : 'Note count is full: use noteMerges on compatible same-topic entries; leave <=70 notes.'} Never reprint or summarize long notes arrays. Preserve all facts, permissions, prerequisites and evidence; no new workflow without source support.`,
                validateCandidate: candidate => {
                  validate(candidate, sources);
                  if (pending.facts) return;
                  const before = skillCapacity(state.result).filter(skill => skill.needsOrganization);
                  const after = skillCapacity(candidate);
                  if (before.some(skill => { const next = after.find(item => item.id === skill.id)!;
                    return skill.notes >= 80 && next.notes > 70 && next.notes > skill.notes - 10
                      || skill.characters >= 12000 && next.characters >= 12000 && next.characters > skill.characters - 1000; })) {
                    throw new Error(`Current capacity: ${JSON.stringify(after)}. Capacity maintenance must make meaningful room: aim for <=70 notes and <12000 content characters; otherwise free at least 10 notes or 1000 characters respectively in each full dimension. Merging notes does not reduce text volume. If text is full, create a grounded independent subtask Skill with all required fields and routing, then noteTransfers the relevant original entries; no summary/deletion of facts. Read indexes from the CURRENT candidate and noteIndexes, never reuse previous-turn indexes.`);
                  }
                } });
            } catch (error) {
              if (pending.facts && error instanceof DistillationError && error.code === DistillationErrorCode.InvalidOutput) {
                console.warn('[Distillation] Proactive capacity organization did not validate; keeping the committed candidate and enforcing all hard limits on the actual update');
              } else {
                if (smallerBatchRequired(error)) throw new DistillationError(DistillationErrorCode.MaterialTooDense, 'Existing Skill capacity maintenance could not fit its response budget; splitting new input cannot make room in an existing Skill');
                throw error;
              }
            }
          }
          updatingFacts = Boolean(pending.facts);
          pending.candidate = await supplementExperience({ base, sources, prompts: options.prompts, generate,
            scopedUpdates: Boolean(pending.facts),
            signal: options.signal, save: () => {}, onValidationError: options.onValidationError, retryTruncatedOutput: false,
            repairCandidate: pending.candidate,
            availableFiles: options.availableFiles,
            modelSources: uniqueSources([...context, ...currentSources, ...repairSources]),
            learnings: pending.facts ? [...new Set([...(pending.candidate ? [] : registerFacts(pending.facts, items)),
              ...(pending.feedback?.match(/fact_[a-f0-9]{24}/g) ?? [])])].filter(id => { const fact = pending.facts!.facts[id]; return fact && !fact.reference && (!pending.referenceChecked || pending.feedback || !fact.binding); }).flatMap(id => {
                const fact = pending.facts!.facts[id];
                return fact ? [{ factId: fact.id, text: fact.text, evidence: fact.evidence }] : [];
              }) : group.learnings,
            reviewFeedback: pending.feedback ? `${pending.feedback}\nPreserve all previously committed rules; repair only the listed omissions or conflicts.` : undefined,
            validateCandidate: candidate => validate(candidate, sources) });
          updatingFacts = false;
          pending.candidate = compactEvidenceReferences(pending.candidate, sources);
          pending.needsRepair = false;
          save();
        }
        const candidate = pending.candidate;
        const repeatedIssues = recovery.previousIssues(candidate);
        if (repeatedIssues) {
          pending.feedback = repeatedIssues.map(issue => issue.detail).join('\n').slice(0, 6000);
          pending.needsRepair = true;
          save();
          throw new IncrementalReviewError(repeatedIssues, 'Repair made no progress; reusing the exact candidate review instead of calling the reviewers again');
        }
        const affected = changedBusinessBoundaries(state.result, candidate);
        pending.repairSources = [...new Set([...(pending.repairSources ?? []), ...referencedSources(affected, sources).map(digest)])];
        const issues = await collectIncrementalIssues({ signal: options.signal,
          boundary: () => reviewBusinessRisk({ original: state.result, candidate, sources: uniqueSources([...context, ...referencedSources(affected, sources)]),
            generate, signal: options.signal, history: pending.risks, save, compactSources: true,
            allowDerivations: Boolean(options.prompts.v13?.extractionContract),
            deferProfileCompletion: options.prompts.v13?.extractionContract === ExtractionContract.V140,
            onStage: stage => options.progress(stage, state.groups.length, state.groups.length + 1), onValidationError: options.onValidationError }),
          coverage: async () => {
            const omissions: IncrementalReviewIssue[] = [];
            if (pending.facts) {
              const missing = await reviewFactLedger({ ledger: pending.facts, candidate, context, sources,
                referenceArchive: options.referenceArchive,
                generate, signal: options.signal, save,
                progress: () => options.progress(DistillationStage.Verify, state.groups.length, state.groups.length + 1),
                onValidationError: options.onValidationError });
              for (const issue of missing) {
                const fact = pending.facts.facts[issue.factId];
                pending.repairSources = [...new Set([...(pending.repairSources ?? []), ...fact.sources.map(digest)])];
                omissions.push({ kind: IncrementalIssueKind.Coverage, key: issue.factId, detail: `[${issue.factId}] ${issue.reason}` });
              }
            }
            for (const previous of pending.facts ? [] : [...state.groups, group]) {
              const cached = pending.coverage[previous.key] ?? previous.coverage;
              if (cached && coveragePathHash(candidate, cached.review) === cached.pathHash) continue;
              const reviewSources = previous === group ? currentSources : previous.sources.map(id => state.catalog[id]);
              options.progress(DistillationStage.Verify, state.groups.length, state.groups.length + 1);
              const missing = await reviewLongExperience({ candidate, learnings: previous.learnings,
                sources: uniqueSources([...context, ...reviewSources, ...referencedSources(changedBusinessBoundaries(state.result, candidate), sources)]),
                generate, signal: options.signal, compactSources: true, onValidationError: options.onValidationError,
                checkpoint: cached?.review, save: review => {
                  const pathHash = coveragePathHash(candidate, review);
                  if (pathHash) pending.coverage[previous.key] = { review, pathHash };
                  save();
                } });
              if (missing.length) {
                pending.repairSources = [...new Set([...(pending.repairSources ?? []), ...previous.sources])];
                omissions.push({ kind: IncrementalIssueKind.Coverage, key: previous.key, detail: `Batch ${previous.key}: ${missing.join('\n')}` });
              }
            }
            if (!omissions.length && pending.facts) {
              try { options.validateCoverage?.(candidate, pending.facts, sources); }
              catch (error) {
                if (error instanceof DistillationError) throw error;
                omissions.push({ kind: IncrementalIssueKind.Coverage, key: 'coverage-contract', detail: error instanceof Error ? error.message : String(error) });
              }
            }
            return omissions;
          },
        });
        if (issues.length) {
          pending.feedback = issues.map(issue => issue.detail).join('\n').slice(0, 6000);
          pending.needsRepair = true;
          save();
          options.onValidationError?.({ attempt: attempt + 1, detail: `[Incremental review] ${pending.feedback}` });
          const decision = recovery.record(candidate, issues);
          if (!decision.retry) throw new IncrementalReviewError(issues, decision.reason);
          continue;
        }
        validate(candidate, sources);
        for (const previous of state.groups) previous.coverage = pending.coverage[previous.key] ?? previous.coverage;
        group.coverage = pending.coverage[key];
        for (const source of currentSources) state.catalog[digest(source)] = source;
        state.groups.push(group);
        state.result = candidate;
        if (pending.facts) { assertFactLedger(pending.facts, candidate); state.facts = pending.facts; }
        delete state.pending;
        save();
        return;
      }
      throw new DistillationError(DistillationErrorCode.InvalidOutput, state.pending?.feedback ?? 'Incremental coverage did not pass');
    } catch (error) {
      const invalidUpdate = updatingFacts && error instanceof DistillationError && error.code === DistillationErrorCode.InvalidOutput;
      const invalidReview = error instanceof IncrementalReviewError;
      if (!smallerBatchRequired(error) && !invalidUpdate && !invalidReview) throw error;
      if (invalidReview && items.length < 2) throw error;
      if (invalidReview) console.warn(`[Distillation] Review repair did not converge; splitting ${items.length} learnings while retaining committed knowledge`);
      if (invalidUpdate && items.length < 2) throw error;
      if (items.length < 2) throw new DistillationError(DistillationErrorCode.MaterialTooDense, 'One incremental update still exceeds its budget after bounded repair; committed results are preserved');
      delete state.pending;
      state.splits[key] = true;
      save();
      return split();
    }
  };
  const prepared = await prepareLongExperience({ sources: options.sources, identity: options.identity, generate,
    batchPlan: options.batchPlan,
    referenceSummaries: Boolean(options.referenceArchive?.length),
    signal: options.signal, checkpoint: options.extractionCheckpoint, save: options.saveExtraction,
    progress: options.progress, onValidationError: options.onValidationError,
    consumeBatch: async batch => {
      options.progress(DistillationStage.Reconcile, batch.index, batch.total);
      const groupSize = state.groupSize!;
      if (state.facts && batch.items.length > groupSize) {
        for (let start = 0; start < batch.items.length; start += groupSize) await update(`${batch.key}:facts:${start}`, batch.items.slice(start, start + groupSize));
      } else await update(batch.key, batch.items);
    } });
  validate(state.result, allSources());
  if (state.facts) assertFactLedger(state.facts, state.result);
  if (state.pending || !state.facts && state.groups.some(group => group.learnings.length && (!group.coverage
    || coveragePathHash(state.result, group.coverage.review) !== group.coverage.pathHash))) {
    throw new DistillationError(DistillationErrorCode.InvalidOutput, 'Incremental coverage checkpoints are incomplete');
  }
  state.complete = true;
  save();
  return { result: state.result, sources: allSources(), batches: prepared.batches, ignored: prepared.ignored };
}
