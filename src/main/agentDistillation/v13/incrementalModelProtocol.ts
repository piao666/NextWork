import { z } from 'zod';

import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { resolveEditPath, stripEditMetadata } from './incrementalContext';
import { noteOrganizationSchema, organizeNotes } from './noteOrganization';
import { applyStructuredRepair } from './structuredRepair';

export const incrementalPatchInstructions = '本次增量补丁协议优先：在已有数组末尾新增条目时使用 {"op":"append","path":"/skills/0/notes","value":完整条目}，由程序计算数组下标，不要猜测新增位置。新增 Skill 使用 append 到 /skills；保持已有 ID。set 仅用于替换明确存在的字段，remove 用于明确删除；修改旧规则仍需保留条件与证据。新增互补事实优先append独立条款，不要重写整组notes或steps；确需修改旧条款时，逐项保留其中未冲突的事实、范围和例外，不能以更笼统的总结替换具体事实。最多16条补丁。';
const appendSchema = z.object({ op: z.literal('append'), path: z.string(), value: z.unknown().refine(value => value !== undefined) }).strict();
const repairStructureSchema = z.object({
  agents: z.object({ mission: z.object({}).passthrough() }).passthrough(),
  skills: z.array(z.object({ id: z.string().regex(/^skill-\d{2}$/), scope: z.object({}).passthrough(),
    steps: z.array(z.unknown()), notes: z.array(z.unknown()) }).passthrough()),
}).passthrough();

export function applyIncrementalRepair(candidate: unknown, response: unknown, scoped = false): unknown {
  const envelope = noteOrganizationSchema.extend({ patches: z.array(z.unknown()).max(16) }).strict().parse(stripEditMetadata(response));
  if (scoped && (envelope.noteMerges?.length || envelope.noteTransfers?.length)) throw new Error('Capacity organization belongs in its separate full-view maintenance transaction, not this partial update');
  envelope.patches = envelope.patches.map(raw => {
    if (!raw || typeof raw !== 'object' || !('path' in raw) || typeof raw.path !== 'string') return raw;
    if (scoped && (/^\/skills\/\d/.test(raw.path) || /^\/@skill\/skill-\d{2}(?:\/notes(?:\/.*)?)?$/.test(raw.path)
      && (!('op' in raw) || raw.op !== 'append') || raw.path === '/skills' && (!('op' in raw) || raw.op !== 'append'))) {
      throw new Error('Partial view indexes are not writable. Use the existing clause _editPath or append to /@skill/skill-XX/notes; never replace hidden notes');
    }
    return { ...raw, path: resolveEditPath(candidate as ExtractionV13, raw.path) };
  });
  if (scoped) envelope.patches.sort((left, right) => {
    const removal = (value: unknown): value is { op: 'remove'; path: string } => Boolean(value && typeof value === 'object'
      && 'op' in value && value.op === 'remove' && 'path' in value && typeof value.path === 'string');
    if (removal(left) && removal(right)) return right.path.localeCompare(left.path, 'en', { numeric: true });
    return Number(removal(left)) - Number(removal(right));
  });
  const original = candidate as { skills?: Array<{ id: string; notes: unknown[] }> };
  for (const raw of envelope.patches) {
    if (!raw || typeof raw !== 'object' || !('path' in raw) || typeof raw.path !== 'string') continue;
    const match = /^\/skills\/(\d+)\/notes$/.exec(raw.path);
    const notes = match && original.skills?.[Number(match[1])]?.notes;
    if (notes && notes.length >= 70 && 'op' in raw && raw.op !== 'append') {
      if (raw.op === 'set' && 'value' in raw && Array.isArray(raw.value)) {
        const retained = new Set(raw.value.map(value => JSON.stringify(value)));
        if (notes.every(note => retained.has(JSON.stringify(note)))) continue;
      }
      throw new Error('Do not replace or remove a full notes array near capacity. Use noteMerges/noteTransfers to preserve original clauses, or repair one explicit leaf only. Create a grounded target Skill and its routing before transferring notes.');
    }
  }
  let current = structuredClone(candidate);
  const normalized: unknown[] = [];
  for (const raw of envelope.patches) {
    let patch = raw;
    if (raw && typeof raw === 'object' && 'op' in raw && raw.op === 'append') {
      const append = appendSchema.parse(raw);
      const parts = append.path.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
      if (!append.path.startsWith('/') || parts.some(part => ['__proto__', 'prototype', 'constructor'].includes(part))) throw new Error('Unsafe append path');
      let array = current;
      for (const part of parts) {
        if (!array || typeof array !== 'object' || !Object.hasOwn(array, part)) throw new Error(`Unknown append array: ${append.path}`);
        array = (array as Record<string, unknown>)[part];
      }
      if (!Array.isArray(array)) throw new Error(`Append requires an existing array: ${append.path}`);
      patch = { op: 'set', path: `${append.path}/${array.length}`, value: append.value };
    }
    current = applyStructuredRepair(current, { patches: [patch] });
    normalized.push(patch);
  }
  const patched = applyStructuredRepair(candidate, { patches: normalized });
  for (const [index, skill] of (original.skills ?? []).entries()) {
    if (skill.notes.length < 70) continue;
    const broad = envelope.patches.some(raw => raw && typeof raw === 'object' && 'path' in raw
      && (raw.path === '/skills' || raw.path === `/skills/${index}`) && 'op' in raw && raw.op !== 'append');
    if (!broad) continue;
    const next = (patched as typeof original).skills?.find(item => item.id === skill.id);
    const retained = new Set(next?.notes.map(note => JSON.stringify(note)));
    if (!skill.notes.every(note => retained.has(JSON.stringify(note)))) throw new Error('Do not replace a full Skill to bypass note capacity protection; use noteMerges/noteTransfers instead');
  }
  const result = organizeNotes(candidate, patched, envelope);
  if (repairStructureSchema.safeParse(candidate).success) repairStructureSchema.parse(result);
  return result;
}

export function coverageFieldCatalog(candidate: unknown) {
  const paths = new Map<string, string>();
  const visit = (value: unknown, path: string): unknown => {
    if (Array.isArray(value)) return value.map((item, index) => visit(item, `${path}[${index}]`));
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    const result: Record<string, unknown> = Object.fromEntries(Object.entries(record).map(([key, child]) => [key, visit(child, path ? `${path}.${key}` : key)]));
    if (typeof record.evidence === 'string') {
      const id = `field_${paths.size + 1}`;
      paths.set(id, path);
      result._coverageField = id;
    }
    return result;
  };
  return { candidate: visit(candidate, ''), paths };
}
