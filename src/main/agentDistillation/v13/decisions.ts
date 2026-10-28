import crypto from 'node:crypto';

import { DecisionOp, decisionsSchema, type ExtractionConflict, type ExtractionDecisions, extractionSchemaV13, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import type { EvidenceInput } from './evidence';

export function reviewRevision(extraction: ExtractionV13, conflicts: ExtractionConflict[]): string {
  return crypto.createHash('sha256').update(JSON.stringify({ extraction, conflicts })).digest('hex');
}

export function locatePath(root: unknown, path: string): { parent: Record<string, unknown>; key: string; value: unknown } {
  if (!/^[a-z_]+(?:\[\d+\]|\.[a-z_]+)*$/.test(path)) throw new Error('Invalid decision path');
  const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  let parent = { root } as Record<string, unknown>;
  let key = 'root';
  for (const part of parts) {
    const current = parent[key];
    if (!current || typeof current !== 'object' || ['__proto__', 'prototype', 'constructor'].includes(part)
      || !Object.prototype.hasOwnProperty.call(current, part)) throw new Error(`Unknown decision path: ${path}`);
    parent = current as Record<string, unknown>;
    key = part;
  }
  return { parent, key, value: parent[key] };
}

export function applyDecisions(extraction: ExtractionV13, conflicts: ExtractionConflict[], raw: ExtractionDecisions): ExtractionV13 {
  const { decisions } = decisionsSchema.parse(raw);
  if (conflicts.some((_conflict, index) => !decisions.some(decision => decision.conflict === index))) throw new Error('Every conflict requires a decision');
  if (decisions.some(decision => decision.conflict !== undefined && decision.conflict >= conflicts.length)) throw new Error('Unknown conflict index');
  const output = structuredClone(extraction);
  const changed: string[] = [];
  const operations = decisions.map(decision => {
    if (decision.op === DecisionOp.Keep) return { decision };
    if (!decision.path) throw new Error('Decision path is required');
    if (changed.some(path => path === decision.path || path.startsWith(`${decision.path}.`) || path.startsWith(`${decision.path}[`)
      || decision.path!.startsWith(`${path}.`) || decision.path!.startsWith(`${path}[`))) throw new Error('Overlapping decisions');
    changed.push(decision.path);
    const target = locatePath(output, decision.path);
    const destination = decision.op === DecisionOp.Move && decision.to ? locatePath(output, decision.to) : undefined;
    if (decision.op === DecisionOp.Set && decision.value === undefined) throw new Error('Set requires value');
    if (decision.op === DecisionOp.Move && (!destination || !Array.isArray(destination.value))) throw new Error('Move requires destination array');
    return { decision, target, destination };
  });
  const removals: Array<{ parent: Record<string, unknown>; key: string; value: unknown }> = [];
  for (const { decision, target, destination } of operations) {
    if (!target) continue;
    if (destination && changed.some(path => decision.to === path || decision.to!.startsWith(`${path}.`) || decision.to!.startsWith(`${path}[`))) throw new Error('Move destination overlaps another edit');
    if (decision.op === DecisionOp.Set) target.parent[target.key] = structuredClone(decision.value);
    else {
      if (destination) (destination.value as unknown[]).push(structuredClone(decision.value === undefined ? target.value : decision.value));
      removals.push(target);
    }
  }
  const parents = new Set(removals.map(removal => removal.parent));
  for (const parent of parents) {
    const group = removals.filter(removal => removal.parent === parent).sort((first, second) => Number(second.key) - Number(first.key));
    for (const { key, value } of group) {
      if (Array.isArray(parent)) parent.splice(Number(key), 1);
      else parent[key] = Array.isArray(value) ? [] : null;
    }
  }
  return extractionSchemaV13.parse(output);
}

export function validateDecisionFacts(original: ExtractionV13, resolved: ExtractionV13, sources: EvidenceInput[]): void {
  const claims = (value: unknown): string[] => {
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, item]) => {
      if (typeof item === 'string' && ['value', 'text', 'action', 'name'].includes(key)) return [item];
      return claims(item);
    });
  };
  const known = new Set(claims(original));
  for (const claim of claims(resolved)) {
    if (!known.has(claim) && !sources.some(source => source.text.includes(claim))) throw new Error('Decisions may only preserve existing claims or quote supplied evidence; add new facts through a new distillation');
  }
}
