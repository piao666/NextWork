import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { DistillationErrorCode, DistillationLimits, DistillationStage } from '../../../shared/agentDistillation/contracts';
import { ConflictKind, conflictsSchema, type ExtractionConflict, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { NoticeKind, ResolutionContract, type ResolutionResult, ResolutionStatus } from '../../../shared/agentDistillation/v131';
import { checkCancelled, DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import type { DistillationPrompts } from '../prompts';
import { type EvidenceInput } from '../v13/evidence';
import { reconciliationSchemaForRequest } from '../v13/extractionRequest';
import { runPrompt, type ValidationFeedback } from '../v13/model';
import { pathsOverlap } from './changes';
import { normalizeResolutionMetadata, type ResolutionNormalizationAudit, resolutionNormalizationPolicy } from './normalization';
import { resolutionValidationPolicy, type RestrictionReviewCheck } from './restrictionEvidence';
import { type RestrictionReviewCheckpoint, reviewRestrictions } from './restrictionReview';
import { validateConflictPaths, validateResolutionResult } from './validation';

export interface ResolutionRound {
  normalizations?: ResolutionNormalizationAudit[];
  restrictionReview?: RestrictionReviewCheckpoint;
  restrictionRejections?: Array<{ candidate: ResolutionResult; review: RestrictionReviewCheckpoint }>;
  pendingResult?: ResolutionResult;
  recoveredWithValidationPolicy?: string;
  original: ExtractionV13;
  conflicts: ExtractionConflict[];
  result?: ResolutionResult;
  rejected?: { output: string; detail: string; truncated: boolean };
}

class ResolutionOutputError extends Error {}

export interface ResolutionCheckpoint {
  validationPolicy?: string;
  contract: typeof ResolutionContract.V131;
  fingerprint: string;
  rounds: ResolutionRound[];
  review?: ExtractionConflict[];
}

function fingerprint(original: ExtractionV13, conflicts: ExtractionConflict[], prompts: DistillationPrompts): string {
  return crypto.createHash('sha256').update(JSON.stringify({ original, conflicts, prompts })).digest('hex');
}

export function createResolutionCheckpoint(original: ExtractionV13, conflicts: ExtractionConflict[], prompts: DistillationPrompts): ResolutionCheckpoint {
  return { contract: ResolutionContract.V131, fingerprint: fingerprint(original, conflicts, prompts), rounds: [{ original, conflicts }] };
}

function isRetainedGap(conflict: ExtractionConflict, result: ResolutionResult): boolean {
  if (conflict.type !== ConflictKind.Uncovered) return false;
  return conflict.in.some(location => {
    const match = /^agents\.mission\.tasks\[(\d+)\](?:\.skill_id)?$/.exec(location);
    if (!match || result.resolved_extraction.agents.mission.tasks[Number(match[1])]?.skill_id !== null) return false;
    return result.notices.some(notice => notice.kind === NoticeKind.Unavailable && notice.affected_paths.some(source => pathsOverlap(source, location)));
  });
}

export async function resolveV131(options: {
  checkpoint: ResolutionCheckpoint; original: ExtractionV13; conflicts: ExtractionConflict[]; prompts: DistillationPrompts;
  sources: EvidenceInput[]; generate: GenerateText; signal: AbortSignal; directory: string;
  save: () => void; validate: (resolved: ExtractionV13) => void;
  supplementConflicts: (extraction: ExtractionV13, conflicts: ExtractionConflict[]) => ExtractionConflict[];
  onStage: (stage: DistillationStage) => void; onValidationError?: (feedback: ValidationFeedback) => void;
}): Promise<ExtractionV13> {
  const { checkpoint, original, conflicts, prompts, sources, signal, save } = options;
  const config = prompts.v13;
  if (config?.resolutionContract !== ResolutionContract.V131 || !config.resolve || !config.decisions
    || checkpoint.contract !== ResolutionContract.V131 || checkpoint.fingerprint !== fingerprint(original, conflicts, prompts)) {
    throw new Error('Resolution checkpoint does not match the frozen prompt contract and extraction');
  }
  checkpoint.validationPolicy = resolutionValidationPolicy;
  const validate = (round: ResolutionRound, result: ResolutionResult) => {
    validateResolutionResult(round.original, round.conflicts, result, sources, () => {});
    options.validate(result.resolved_extraction);
    return result;
  };
  const verifyRestrictions = async (round: ResolutionRound, result: ResolutionResult) => {
    const checks: RestrictionReviewCheck[] = [];
    validateResolutionResult(round.original, round.conflicts, result, sources, check => checks.push(check));
    if (!checks.length) {
      delete round.restrictionReview;
      return result;
    }
    await reviewRestrictions({ checks, candidate: result, previous: round.restrictionReview, generate: options.generate, signal,
      history: round.restrictionRejections?.map(rejection => rejection.review),
      onStage: options.onStage, onValidationError: options.onValidationError,
      save: review => { round.restrictionReview = review; save(); } });
    return result;
  };
  const rejectCandidate = (round: ResolutionRound, output: string, error: unknown, candidate?: ResolutionResult) => {
    const detail = error instanceof Error ? error.message : String(error);
    round.rejected = { output: output.slice(0, 20000), truncated: output.length > 20000, detail: detail.slice(0, 1200) };
    if (candidate && round.restrictionReview) {
      round.restrictionRejections ??= [];
      if (!round.restrictionRejections.some(rejection => rejection.review.fingerprint === round.restrictionReview!.fingerprint)) {
        round.restrictionRejections.push({ candidate, review: round.restrictionReview });
      }
    }
    delete round.result;
    delete round.pendingResult;
    if (round === checkpoint.rounds[0]) {
      delete checkpoint.review;
      checkpoint.rounds.splice(1);
    }
    save();
    return new ResolutionOutputError(detail);
  };
  const acceptCandidate = async (round: ResolutionRound, output: string) => {
    let candidate: ResolutionResult;
    try {
      const originalOutput: unknown = JSON.parse(output);
      const normalized = normalizeResolutionMetadata(round.original, originalOutput, sources);
      if (normalized.corrections.length) {
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify(originalOutput)).digest('hex');
        round.normalizations ??= [];
        if (!round.normalizations.some(audit => audit.fingerprint === fingerprint)) {
          round.normalizations.push({ policy: resolutionNormalizationPolicy, fingerprint, original: originalOutput, corrections: normalized.corrections });
          save();
        }
      }
      candidate = validate(round, normalized.result);
    }
    catch (error) { throw rejectCandidate(round, output, error); }
    round.pendingResult = candidate;
    delete round.result;
    save();
    try { await verifyRestrictions(round, candidate); }
    catch (error) {
      if (error instanceof DistillationError && error.code === DistillationErrorCode.UnresolvedConflict) throw rejectCandidate(round, output, error, candidate);
      throw error;
    }
    checkCancelled(signal);
    round.result = candidate;
    delete round.pendingResult;
    save();
    return candidate;
  };
  const runRound = async (round: ResolutionRound) => {
    checkCancelled(signal);
    const cached = round.result ?? round.pendingResult;
    const cachedOutput = cached ? JSON.stringify(cached) : round.rejected && !round.rejected.truncated ? round.rejected.output : undefined;
    if (cachedOutput) {
      try {
        const recovered = await acceptCandidate(round, cachedOutput);
        if (!cached) {
          round.recoveredWithValidationPolicy = resolutionValidationPolicy;
          save();
        }
        return recovered;
      } catch (error) {
        if (!(error instanceof ResolutionOutputError)) throw error;
      }
    }
    return runPrompt({
      generate: request => {
        options.onStage(DistillationStage.Resolve);
        return options.generate({ ...request, stage: DistillationStage.Resolve, maxOutputTokens: request.maxOutputTokens ?? DistillationLimits.ResolvedOutputTokens });
      }, signal,
      prompt: `${config.resolve}\n平台修复约束：若 previousRejected 或 correction 指出限制遗漏，按原 extraction.json 及证据补回全部并列限制到可执行字段，并同步完整 changes 审计。reason 或 evidence 中提到限制不等于执行字段已保留。不得通过删除原文限制、放宽权限或仅宣称已覆盖来消除错误。合并或改写后的 value 若非原文连续摘录，confidence 必须为 medium 或 low；evidence 仍须逐字来自提供的来源。每个 change.path 必须被所在 decision.paths 覆盖，额外修改用 conflict:null 的决定准确留档。conservative、conditional_execution、retained_unavailable、scope_reduction、omission 策略必须有相同 conflict 和 kind 的 notice，哪怕只是删除重复项也不能漏记。`,
      schema: `${config.schema}\n\n${config.decisions}`, onValidationError: options.onValidationError,
      variables: { 'extraction.json': round.original, 'conflicts.json': { conflicts: round.conflicts }, 裁决补充材料: '',
        ...(round.rejected ? { previousRejected: round.rejected } : {}) },
      validate: output => acceptCandidate(round, output), shouldRepair: error => error instanceof ResolutionOutputError,
    });
  };
  const first = checkpoint.rounds[0];
  if (!first || checkpoint.rounds.length > 2) throw new Error('Invalid resolution round checkpoint');
  if (!isDeepStrictEqual(first.original, original) || !isDeepStrictEqual(first.conflicts, conflicts)) throw new Error('Resolution round differs from its frozen input');
  if (!conflicts.length && !first.result) {
    first.result = validate(first, { status: ResolutionStatus.Ready, decisions: [], notices: [], resolved_extraction: original });
    checkpoint.review = [];
    save();
  }
  let result = await runRound(first);
  if (!checkpoint.review) {
    options.onStage(DistillationStage.Verify);
    const reviewed = await runPrompt({
      generate: request => options.generate({ ...request, stage: DistillationStage.Verify }), signal,
      prompt: config.reconcile, schema: reconciliationSchemaForRequest(config.schema),
      variables: { 'extraction.json': result.resolved_extraction }, onValidationError: options.onValidationError,
      validate: output => {
        const parsed = conflictsSchema.parse(JSON.parse(output));
        validateConflictPaths(result.resolved_extraction, parsed.conflicts);
        return parsed;
      },
    });
    checkpoint.review = options.supplementConflicts(result.resolved_extraction, reviewed.conflicts);
    save();
  }
  const remaining = checkpoint.review.filter(conflict => !isRetainedGap(conflict, result));
  if (remaining.length) {
    checkpoint.rounds[1] ??= { original: result.resolved_extraction, conflicts: remaining };
    if (!isDeepStrictEqual(checkpoint.rounds[1].original, result.resolved_extraction)
      || !isDeepStrictEqual(checkpoint.rounds[1].conflicts, remaining)) throw new Error('Correction round differs from its reviewed input');
    save();
    result = await runRound(checkpoint.rounds[1]);
  }
  checkCancelled(signal);
  const auditDirectory = path.join(options.directory, 'resolution-v1.3.1');
  await fs.mkdir(auditDirectory, { recursive: true, mode: 0o700 });
  const write = async (name: string, value: unknown) => {
    checkCancelled(signal);
    const target = path.join(auditDirectory, name);
    await fs.writeFile(`${target}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(`${target}.tmp`, target);
  };
  for (const [index, round] of checkpoint.rounds.entries()) {
    if (!round.result) throw new Error('Incomplete resolution audit');
    const { resolved_extraction, ...decisions } = round.result;
    await write(`round-${index + 1}.json`, { original: round.original, conflicts: round.conflicts, ...decisions, resolved_extraction,
      restrictionReview: round.restrictionReview, restrictionRejections: round.restrictionRejections, normalizations: round.normalizations });
  }
  const { resolved_extraction, ...decisions } = result;
  await write('decisions.json', decisions);
  await write('extraction.resolved.json', resolved_extraction);
  await write('review.json', checkpoint.review);
  checkCancelled(signal);
  return resolved_extraction;
}
