import crypto from 'node:crypto';

import { z } from 'zod';

import { type DistillationStage, DistillationWarning } from '../../shared/agentDistillation/contracts';
import {
  type DistillationInput, DistillationLimits, type DistillationPlan, type DocumentBlock,
  type ExperienceCandidate, ExperienceTarget, type ExperienceUnit,
} from '../../shared/agentDistillation/contracts';
import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import type { ExtractionKey } from '../../shared/agentDistillation/v13';
import { checkCancelled, DistillationError } from './errors';
import type { DistillationPrompts } from './prompts';

export interface ModelRequest { system: string; input: string; signal: AbortSignal; image?: string; expectedModel?: string; selectedModel?: string; attempt?: number; extractionKey?: ExtractionKey; stage?: DistillationStage; maxOutputTokens?: number; enableThinking?: boolean; reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high'; timeoutMs?: number; outputTokenCeiling?: number }
export type GenerateText = (request: ModelRequest) => Promise<string>;

export async function generateValidated<Result>(options: {
  generate: GenerateText; prompts: DistillationPrompts; system: string; input: unknown;
  schema: z.ZodType<Result>; signal: AbortSignal; validate?: (value: Result) => void;
}): Promise<Result> {
  let correction = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    checkCancelled(options.signal);
    const output = await options.generate({
      system: options.system,
      input: JSON.stringify(options.input) + correction,
      signal: options.signal,
    });
    try {
      if (Buffer.byteLength(output) > DistillationLimits.ModelResponseBytes) throw new Error('Output exceeds limit');
      const cleaned = output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      const value = options.schema.parse(JSON.parse(cleaned));
      options.validate?.(value);
      return value;
    } catch (error) {
      const detail = error instanceof z.ZodError
        ? error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
        : error instanceof Error ? error.message : 'Invalid JSON';
      correction = `\n${options.prompts.repair}\nValidation errors: ${detail.slice(0, 1800)}`;
    }
  }
  throw new DistillationError(DistillationErrorCode.InvalidOutput);
}

export function chunkBlocks(blocks: DocumentBlock[], maxChars = DistillationLimits.ChunkCharacters): DocumentBlock[][] {
  const chunks: DocumentBlock[][] = [];
  let current: DocumentBlock[] = [];
  let length = 0;
  for (const block of blocks) {
    for (let offset = 0; offset < block.text.length; offset += maxChars) {
      const text = block.text.slice(Math.max(0, offset - 200), offset + maxChars);
      if (current.length && length + text.length > maxChars) {
        chunks.push(current);
        current = [];
        length = 0;
      }
      current.push({ ...block, id: `${block.id}:${offset}`, text });
      length += text.length;
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export function validateEvidence(units: ExperienceCandidate[], blocks: DocumentBlock[], taskCount: number): void {
  for (const unit of units) {
    const block = blocks.find(item => item.id === unit.blockId);
    if (!block || !block.text.includes(unit.quote) || unit.taskIndex >= taskCount) {
      throw new Error('Every quote must occur verbatim in its supplied block; taskIndex must exist');
    }
    if (unit.effectiveFrom && (!/^\d{4}-\d{2}-\d{2}$/.test(unit.effectiveFrom)
      || new Date(unit.effectiveFrom).toISOString().slice(0, 10) !== unit.effectiveFrom)) {
      throw new Error('Invalid effectiveFrom date');
    }
    if (unit.effectiveFrom) {
      const [year, month, day] = unit.effectiveFrom.split('-');
      const datePattern = new RegExp(`${year}\\s*[-/.年]\\s*0?${Number(month)}\\s*[-/.月]\\s*0?${Number(day)}(?:日|\\b)`);
      if (!datePattern.test(block.text)) throw new Error('The effective date must be explicitly present in the source block');
    }
  }
}

export function materializeExperience(candidate: ExperienceCandidate, block: DocumentBlock, fileId: string, fileName: string): ExperienceUnit {
  const id = crypto.createHash('sha256').update(JSON.stringify([candidate.key, candidate.text, candidate.target, candidate.taskIndex, candidate.effectiveFrom])).digest('hex').slice(0, 20);
  return { ...candidate, id, sources: [{ fileId, fileName, locator: block.locator, quote: candidate.quote }] };
}

export const MergeDecision = { Append: 'append', Duplicate: 'duplicate', Conflict: 'conflict', Reject: 'reject' } as const;
export const mergeDecisionSchema = z.object({
  decision: z.enum(Object.values(MergeDecision)), existingId: z.string().nullable(),
}).strict();
export type MergeDecisionResult = z.infer<typeof mergeDecisionSchema>;

export function validateMergeDecision(decision: MergeDecisionResult, existing: ExperienceUnit[]): void {
  const needsMatch = decision.decision === MergeDecision.Duplicate || decision.decision === MergeDecision.Conflict;
  if (needsMatch ? !existing.some(unit => unit.id === decision.existingId) : decision.existingId !== null) {
    throw new Error('Duplicate/conflict must identify a supplied existingId; append/reject must use null');
  }
}

export function applyExperienceDecision(existing: ExperienceUnit[], candidate: ExperienceUnit, decision: MergeDecisionResult, observedDate: string): {
  units: ExperienceUnit[]; warning?: string;
} {
  const units = structuredClone(existing);
  validateMergeDecision(decision, existing);
  if (candidate.effectiveFrom && candidate.effectiveFrom > observedDate) return { units, warning: DistillationWarning.FutureRule };
  const match = units.find(unit => unit.id === decision.existingId);
  if (decision.decision === MergeDecision.Reject) return { units, warning: DistillationWarning.RejectedRule };
  if (decision.decision === MergeDecision.Duplicate && match) {
    for (const source of candidate.sources) {
      if (!match.sources.some(item => JSON.stringify(item) === JSON.stringify(source))) match.sources.push(source);
    }
    return { units };
  }
  if (decision.decision === MergeDecision.Conflict) {
    if (match && candidate.effectiveFrom && match.effectiveFrom && candidate.effectiveFrom > match.effectiveFrom) {
      return { units: [...units.filter(unit => unit.id !== match.id), candidate], warning: DistillationWarning.SupersededRule };
    }
    if (match && match.effectiveFrom && candidate.effectiveFrom && match.effectiveFrom > candidate.effectiveFrom) {
      return { units, warning: DistillationWarning.SupersededRule };
    }
    return { units: match ? units.filter(unit => unit.id !== match.id) : units, warning: DistillationWarning.UnresolvedConflict };
  }
  if (decision.decision !== MergeDecision.Append) throw new DistillationError(DistillationErrorCode.InvalidOutput);
  const same = units.find(unit => unit.id === candidate.id);
  if (same) return applyExperienceDecision(units, candidate, { decision: MergeDecision.Duplicate, existingId: same.id }, observedDate);
  return { units: [...units, candidate] };
}

export function planModelInput(input: DistillationInput): Pick<DistillationInput, 'name' | 'goal' | 'taskPlan' | 'initialProfile'> {
  return { name: input.name, goal: input.goal, taskPlan: input.taskPlan,
    ...(input.initialProfile ? { initialProfile: input.initialProfile } : {}) };
}

export function scopedExperience(units: ExperienceUnit[], target: ExperienceTarget, taskIndex?: number): ExperienceUnit[] {
  return units.filter(unit => unit.target === target && (taskIndex === undefined || unit.taskIndex === taskIndex));
}

export function reconciliationInput(plan: DistillationPlan, existing: ExperienceUnit[], candidate: ExperienceUnit): unknown {
  return { basePlan: plan, existing: existing.map(({ id, key, text, target, taskIndex, effectiveFrom }) => ({ id, key, text, target, taskIndex, effectiveFrom })), candidate };
}
