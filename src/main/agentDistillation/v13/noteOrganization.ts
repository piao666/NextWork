import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import { DistillationCapacity } from '../../../shared/agentDistillation/capacity';
import { type ExtractionV13, leafSchema, skillSchema, V13Limits } from '../../../shared/agentDistillation/v13';
import { missingSkillFields } from '../v131/partialSkills';
import { splitDerivation, withDerivation } from '../v133/derivation';

const skillId = z.string().regex(/^skill-\d{2}$/);
const indexes = z.array(z.number().int().min(0)).min(1).max(V13Limits.Items);
export const noteOrganizationSchema = z.object({
  noteTransfers: z.array(z.object({ from: skillId, to: skillId, indexes }).strict()).max(16).optional(),
  noteMerges: z.array(z.object({ skillId, indexes: indexes.min(2) }).strict()).max(50).optional(),
});
type NoteOrganization = z.infer<typeof noteOrganizationSchema>;
type Notes = ExtractionV13['skills'][number]['notes'];

export function packAdjacentNotes(candidate: ExtractionV13, targetCount = 70): ExtractionV13 {
  const result = structuredClone(candidate);
  for (const skill of result.skills) {
    if (skill.notes.length < 80) continue;
    let index = 0;
    while (skill.notes.length > targetCount && index < skill.notes.length - 1) {
      const first = skill.notes[index];
      const next = skill.notes[index + 1];
      const basis = splitDerivation(first.evidence);
      const other = splitDerivation(next.evidence);
      if (first.src !== next.src || first.confidence !== next.confidence || basis.kind !== other.kind) { index += 1; continue; }
      const references = [basis.basis, other.basis].flatMap(value => value.split(/[｜|]/u).map(reference => reference.trim()));
      const merged = leafSchema.safeParse({ ...first, value: `${first.value}\n\n${next.value}`,
        evidence: withDerivation(basis.kind, [...new Set(references)].join('｜')) });
      if (!merged.success) { index += 1; continue; }
      skill.notes.splice(index, 2, merged.data);
    }
  }
  return result;
}

export const noteOrganizationInstructions = '容量整理协议：可在patches之外返回noteTransfers:[{from:"skill-01",to:"skill-02",indexes:[0,2]}]和noteMerges:[{skillId:"skill-01",indexes:[3,4]}]。编号为本次candidate中notes原始0起始下标，程序按原顺序原文搬移/分段拼接并保留证据，不要重写或再次输出这些notes。每条note每轮最多参与一次操作。参与整理的原skills的notes不得同时用patches改动。搬移目标须为另一个实际存在的Skill，或先在patches中append一个有完整必要字段、notes为空的新Skill，同时补充真实任务和路由；只有资料支持不同可复用子任务时才拆Skill，不按字数编造任务，不建立相互转发循环。归并仅选择同主题、同src、同confidence、同推导类别条款，保持各自条件和例外，不把不同权限范围混为一条规则。原来的工作流、禁止事项和来源必须保留。';

export function organizeNotes(original: unknown, patched: unknown, plan: NoteOrganization): unknown {
  if (!plan.noteTransfers?.length && !plan.noteMerges?.length) return patched;
  const input = z.object({ skills: z.array(z.object({ id: skillId, notes: z.array(leafSchema) })) }).parse(original);
  const result = structuredClone(patched) as ExtractionV13;
  const current = z.object({ skills: z.array(z.object({ id: skillId, notes: z.array(leafSchema) })) }).parse(result);
  const before = new Map(input.skills.map(skill => [skill.id, skill.notes]));
  const targets = new Map(current.skills.map(skill => [skill.id, skill.notes]));
  const consumed = new Map<string, Set<number>>();
  const replacements = new Map<string, Map<number, Notes[number]>>();
  const additions = new Map<string, Notes>();
  const select = (id: string, selected: number[]) => {
    const notes = before.get(id);
    if (!notes || JSON.stringify(notes) !== JSON.stringify(targets.get(id))) throw new Error(`Keep original notes unchanged in patches before organizing ${id}`);
    const used = consumed.get(id) ?? new Set<number>();
    consumed.set(id, used);
    return [...selected].sort((left, right) => left - right).map(index => {
      if (!notes[index] || used.has(index)) throw new Error(`Invalid or overlapping note index: ${id}[${index}]`);
      used.add(index);
      return notes[index];
    });
  };
  for (const transfer of plan.noteTransfers ?? []) {
    if (transfer.from === transfer.to || !targets.has(transfer.to)) throw new Error('Note transfer requires a different existing target skill');
    const target = skillSchema.parse(result.skills.find(skill => skill.id === transfer.to));
    const missing = missingSkillFields(target);
    if (missing.length) throw new Error(`Note transfer target ${transfer.to} is not executable (missing: ${missing.join(', ')}). Pending skill notes are rendered into AGENTS.md, so this does not free capacity. Provide a grounded task with its actual steps and routing, or keep the notes in their original skill; never fabricate steps to pass this check.`);
    additions.set(transfer.to, [...(additions.get(transfer.to) ?? []), ...select(transfer.from, transfer.indexes)]);
  }
  for (const merge of plan.noteMerges ?? []) {
    const notes = select(merge.skillId, merge.indexes);
    const first = notes[0];
    const kind = splitDerivation(first.evidence).kind;
    if (notes.some(note => note.src !== first.src || note.confidence !== first.confidence || splitDerivation(note.evidence).kind !== kind)) {
      throw new Error(`Merged notes must have identical source type, confidence and derivation category: ${merge.skillId} indexes=${JSON.stringify(merge.indexes)}. Keep incompatible entries separate.`);
    }
    const references = notes.flatMap(note => splitDerivation(note.evidence).basis.split(/[｜|]/u).map(reference => reference.trim()));
    const merged = leafSchema.parse({ ...first, value: notes.map(note => note.value).join('\n\n'),
      evidence: withDerivation(kind, [...new Set(references)].join('｜')) });
    const fields = replacements.get(merge.skillId) ?? new Map<number, Notes[number]>();
    fields.set(Math.min(...merge.indexes), merged);
    replacements.set(merge.skillId, fields);
  }
  for (const skill of result.skills) {
    skill.notes = [...skill.notes.flatMap((note, index) => {
      const merged = replacements.get(skill.id)?.get(index);
      return merged ? [merged] : consumed.get(skill.id)?.has(index) ? [] : [note];
    }), ...(additions.get(skill.id) ?? [])];
  }
  return result;
}

export function skillCapacity(candidate: ExtractionV13) {
  const characters = (value: unknown): number => {
    if (!value || typeof value !== 'object') return 0;
    if (Array.isArray(value)) return value.reduce((total, item) => total + characters(item), 0);
    return Object.entries(value).reduce((total, [key, item]) => total
      + (['value', 'action', 'text'].includes(key) && typeof item === 'string' ? item.length : characters(item)), 0);
  };
  return candidate.skills.map(skill => ({ id: skill.id, notes: skill.notes.length, characters: characters(skill), missingFields: missingSkillFields(skill),
    requiresPagination: characters(skill) >= DistillationCapacity.InlineSkillCharacters, noteLimit: DistillationCapacity.SkillNotes }));
}

export function preservedNoteClauses(original: ExtractionV13, candidate: ExtractionV13) {
  return original.skills.flatMap((skill, skillIndex) => {
    const targetIndex = candidate.skills.findIndex(target => target.id === skill.id
      && isDeepStrictEqual(target.scope, skill.scope));
    if (targetIndex < 0) return [];
    return skill.notes.flatMap((note, noteIndex) => {
      const basis = splitDerivation(note.evidence);
      const references = basis.basis.split(/[｜|]/u).map(reference => reference.trim());
      const match = candidate.skills[targetIndex].notes.findIndex(target => {
        const targetBasis = splitDerivation(target.evidence);
        const retained = new Set(targetBasis.basis.split(/[｜|]/u).map(reference => reference.trim()));
        return note.value.trim() && target.src === note.src && target.confidence === note.confidence
          && targetBasis.kind === basis.kind && references.every(reference => retained.has(reference))
          && `\n\n${target.value}\n\n`.includes(`\n\n${note.value}\n\n`);
      });
      if (match < 0 || isDeepStrictEqual(note, candidate.skills[targetIndex].notes[match])) return [];
      return [{ originalPath: `skills[${skillIndex}].notes[${noteIndex}]`, candidatePath: `skills[${targetIndex}].notes[${match}]` }];
    });
  });
}
