import { z } from 'zod';

import { DistillationCapacity } from './capacity';

export const ExtractionKey = { Identity: 'identity', Soul: 'soul', User: 'user', Agents: 'agents', Skills: 'skills' } as const;
export type ExtractionKey = typeof ExtractionKey[keyof typeof ExtractionKey];
export const EvidenceSource = { Form: 'form', Doc: 'doc', Account: 'account', Platform: 'platform' } as const;
export const EvidenceConfidence = { High: 'high', Medium: 'medium', Low: 'low' } as const;
export const ConflictKind = { Duplicate: 'duplicate_fact', Contradiction: 'contradiction', Misplaced: 'misplaced', Dangling: 'dangling_ref', Uncovered: 'uncovered_task', Sensitive: 'sensitive_restriction' } as const;
export const DecisionOp = { Set: 'set', Delete: 'delete', Move: 'move', Keep: 'keep' } as const;
export const V13Limits = { SourceCharacters: 48000, Items: 100, Skills: DistillationCapacity.Skills, Attempts: 3 } as const;
const text = z.string().trim().min(1).max(4000);
const confidence = z.enum(Object.values(EvidenceConfidence));
export const leafSchema = z.object({ value: text, src: z.enum(Object.values(EvidenceSource)), evidence: text, confidence }).strict();
const leaf = leafSchema.nullable();
const leaves = z.array(leafSchema).max(V13Limits.Items);
const skillRef = z.string().regex(/^skill-\d{2}$/).nullable();
export const identitySchema = z.object({ name: leaf, creature: leaf, vibe: leaf, emoji: leaf, avatar: leaf }).strict();
export const soulSchema = z.object({ core_truths: leaves, boundaries: leaves, vibe: z.object({ tone: leaf, good_examples: leaves, bad_examples: leaves }).strict() }).strict();
export const userSchema = z.object({
  observed: leaf, basic: leaves, comm: leaves, context: leaves, avoid: leaves,
  rel: z.array(z.object({ who: leafSchema, relation: leafSchema }).strict()).max(V13Limits.Items),
  active: z.array(z.object({ item: leafSchema, deadline: leaf }).strict()).max(V13Limits.Items),
}).strict();
export const agentsSchema = z.object({
  mission: z.object({ responsible: leaf, excluded: leaf, tasks: z.array(z.object({ skill_id: skillRef, name: text, evidence: text.optional() }).strict()).max(V13Limits.Items) }).strict(),
  routing: z.array(z.object({ when: leafSchema, skill_id: skillRef, priority: leaf }).strict()).max(V13Limits.Items),
  fallback: leaf, rules: z.object({ must: leaves, should: leaves, must_not: leaves }).strict(),
  tools: leaves, memory: leaf, output: z.object({ format: leaf, naming: leaf, signature: leaf }).strict(), escalate: leaves,
}).strict();
export const skillSchema = z.object({
  id: z.string().regex(/^skill-\d{2}$/), name: leaf, description: leaf,
  scope: z.object({ applies: leaf, excludes: leaf }).strict(), inputs: leaves,
  steps: z.array(z.object({ no: z.number().int().positive(), action: text, evidence: text, confidence }).strict()).max(V13Limits.Items),
  done_criteria: leaves, outputs: leaves, notes: z.array(leafSchema).max(DistillationCapacity.SkillNotes),
  assets: z.array(z.object({ file: z.string().min(1).max(255).refine(value => !/[\\/:\x00-\x1f]/.test(value) && value !== '.' && value !== '..'), role: z.enum(['checklist', 'template', 'example']), evidence: text }).strict()).max(10),
  cross_task_candidates: z.array(z.object({ text, evidence: text }).strict()).max(V13Limits.Items),
}).strict();
export const sliceSchemas = {
  identity: z.object({ identity: identitySchema }).strict(),
  soul: z.object({ soul: soulSchema }).strict(),
  user: z.object({ user: userSchema }).strict(),
  agents: z.object({ agents: agentsSchema }).strict(),
  skills: z.object({ skills: z.array(skillSchema).max(V13Limits.Skills) }).strict(),
};
export const extractionSchemaV13 = z.object({ identity: identitySchema, soul: soulSchema, user: userSchema, agents: agentsSchema, skills: z.array(skillSchema).max(V13Limits.Skills) }).strict();
export type ExtractionV13 = z.infer<typeof extractionSchemaV13>;
export const conflictSchema = z.object({ type: z.enum(Object.values(ConflictKind)), detail: text, in: z.array(text).min(1).max(20), resolution_hint: z.string().max(4000) }).strict();
export const conflictsSchema = z.object({ conflicts: z.array(conflictSchema).max(100) }).strict();
export type ExtractionConflict = z.infer<typeof conflictSchema>;
export const decisionsSchema = z.object({ decisions: z.array(z.object({ conflict: z.number().int().min(0).optional(), op: z.enum(Object.values(DecisionOp)), path: text.optional(), to: text.optional(), value: z.unknown().optional(), note: z.string().max(4000).optional() }).strict()).max(200) }).strict();
export type ExtractionDecisions = z.infer<typeof decisionsSchema>;
