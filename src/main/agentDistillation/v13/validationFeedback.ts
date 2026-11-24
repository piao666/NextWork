import { z } from 'zod';

import { leafSchema, skillSchema } from '../../../shared/agentDistillation/v13';

const leafArrays = new Set(['notes', 'inputs', 'outputs', 'done_criteria', 'core_truths', 'boundaries', 'good_examples', 'bad_examples',
  'must', 'should', 'must_not', 'tools', 'escalate', 'basic', 'comm', 'context', 'avoid']);

export function validationErrorDetail(error: unknown): string {
  if (!(error instanceof z.ZodError)) return error instanceof Error ? error.message : 'Invalid output';
  return error.issues.map(issue => {
    const pointer = `/${issue.path.map(part => String(part).replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
    let hint = '';
    if (issue.code === 'invalid_type' && issue.expected !== 'object') {
      hint = ` Expected ${issue.expected} at this exact field; do not copy an adjacent field's object structure. Preserve its supported content and source evidence.`;
    }
    if (issue.code === 'invalid_type' && issue.expected === 'object') {
      const parent = issue.path.at(-2);
      if (typeof parent === 'string' && leafArrays.has(parent)) {
        hint = ' Set this entry to a complete object, for example {"value":"supported content","src":"doc","evidence":"exact source id","confidence":"high"}. Replace the example content and evidence with this entry and its actual source; src must match that source and confidence must be high, medium or low. Do not use a plain string or invent a source; preserve the supported content.';
      } else if (parent === 'steps') {
        hint = ' Set this step to {"no":1,"action":"supported action","evidence":"exact source id","confidence":"high"}; use its actual source, confidence, step number and conditions.';
      }
    }
    return `${pointer}: ${issue.message}.${hint}`;
  }).join('\n');
}

export function restoreUnchangedEvidenceLeaves(value: unknown, previous: unknown): unknown {
  if (typeof value === 'string') {
    const leaf = leafSchema.safeParse(previous);
    if (leaf.success && leaf.data.value === value) return structuredClone(leaf.data);
    const step = skillSchema.shape.steps.element.safeParse(previous);
    if (step.success && step.data.action === value) return structuredClone(step.data);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => restoreUnchangedEvidenceLeaves(item, Array.isArray(previous) ? previous[index] : undefined));
  if (!value || typeof value !== 'object') return value;
  const baseline = previous && typeof previous === 'object' ? previous as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreUnchangedEvidenceLeaves(item, baseline[key])]));
}
