import { z } from 'zod';

import { extractionSchemaV13 } from './v13';

export const ResolutionContract = { V131: 'v1.3.1' } as const;
export const ResolutionStatus = { Ready: 'ready', Resolved: 'resolved' } as const;
export const ResolutionStrategy = {
  EvidencePriority: 'evidence_priority', Merge: 'merge', Relocate: 'relocate', Conservative: 'conservative',
  Conditional: 'conditional_execution', Unavailable: 'retained_unavailable', ScopeReduction: 'scope_reduction',
  Omission: 'omission', Keep: 'keep',
} as const;
export const NoticeKind = {
  Conservative: ResolutionStrategy.Conservative, Conditional: ResolutionStrategy.Conditional,
  Unavailable: ResolutionStrategy.Unavailable, ScopeReduction: ResolutionStrategy.ScopeReduction, Omission: ResolutionStrategy.Omission,
} as const;
export const ChangeOp = { Set: 'set', Delete: 'delete', Move: 'move', Append: 'append', Keep: 'keep' } as const;
const text = z.string().trim().min(1).max(4000);
const conflictIndex = z.number().int().min(0).nullable();
const paths = z.array(text).min(1).max(100);
const requiredValue = z.unknown().refine(value => value !== undefined, 'Change value is required');
export const changeSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal(ChangeOp.Set), path: text, value: requiredValue }).strict(),
  z.object({ op: z.literal(ChangeOp.Delete), path: text }).strict(),
  z.object({ op: z.literal(ChangeOp.Move), path: text, to: text, value: z.unknown().optional() }).strict(),
  z.object({ op: z.literal(ChangeOp.Append), path: text, value: requiredValue }).strict(),
  z.object({ op: z.literal(ChangeOp.Keep) }).strict(),
]);
export const resolutionResultSchema = z.object({
  status: z.literal(ResolutionStatus.Ready),
  decisions: z.array(z.object({
    conflict: conflictIndex, status: z.literal(ResolutionStatus.Resolved), paths,
    strategy: z.enum(Object.values(ResolutionStrategy)), reason: text, evidence: z.array(text).max(100),
    changes: z.array(changeSchema).max(200),
  }).strict().superRefine((decision, context) => {
    if (!decision.changes.length && decision.strategy !== ResolutionStrategy.Keep) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['changes'], message: 'Only a keep decision may have no changes' });
    }
  })).max(200),
  notices: z.array(z.object({ conflict: conflictIndex, kind: z.enum(Object.values(NoticeKind)), summary: text, affected_paths: paths }).strict()).max(200),
  resolved_extraction: extractionSchemaV13,
}).strict();
export type ResolutionResult = z.infer<typeof resolutionResultSchema>;
export type ResolutionChange = z.infer<typeof changeSchema>;
