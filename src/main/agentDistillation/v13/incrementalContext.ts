import crypto from 'node:crypto';

import { DistillationCapacity } from '../../../shared/agentDistillation/capacity';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { factFields, factReviewCatalog, type GroundedFact } from './factLedger';

const pointer = (path: string) => `/${path.replace(/\[(\d+)\]/g, '/$1').replace(/\./g, '/')}`;
const anchor = (bucket: string, path: string, value: Record<string, unknown>) => `clause_${crypto.createHash('sha256')
  .update(JSON.stringify([bucket, path, value.value ?? value.action ?? value.text ?? value.name ?? value.file, value.src, value.confidence])).digest('hex').slice(0, 24)}`;

export function editAnchors(candidate: ExtractionV13) {
  const anchors = new Map(factFields(candidate).map(field => [`/@clause/${anchor(field.bucket, field.path, field.value)}`, pointer(field.path)]));
  const paths = new Set(anchors.values());
  const visit = (value: unknown, path: string) => {
    const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
    if (!paths.has(pointer(path)) && (/^skills\[\d+\]\.(notes|steps)\[\d+\]$/.test(path)
      || record && ['value', 'action', 'src', 'confidence'].some(key => key in record))) {
      anchors.set(`/@clause/${anchor(path, path, record ?? { value })}`, pointer(path));
    }
    if (Array.isArray(value)) value.forEach((item, index) => visit(item, `${path}[${index}]`));
    else if (record) Object.entries(record).forEach(([key, item]) => visit(item, path ? `${path}.${key}` : key));
  };
  visit(candidate, '');
  return anchors;
}

export function resolveEditPath(candidate: ExtractionV13, path: string): string {
  const clause = /^(\/@clause\/clause_[a-f0-9]{24})(\/.*)?$/.exec(path);
  if (clause) {
    const location = editAnchors(candidate).get(clause[1]);
    if (!location) throw new Error('The clause anchor is not in the current candidate; select an existing _editPath');
    return `${location}${clause[2] ?? ''}`;
  }
  const skill = /^\/@skill\/(skill-\d{2})(\/.*)?$/.exec(path);
  if (skill) {
    const index = candidate.skills.findIndex(item => item.id === skill[1]);
    if (index < 0) throw new Error('The target Skill ID does not exist; append a new complete Skill first');
    return `/skills/${index}${skill[2] ?? ''}`;
  }
  return path;
}

export function scopedIncrementalContext(candidate: ExtractionV13, learnings: Array<{ text: string; evidence: string[] }>, feedback = '') {
  const facts = learnings.map((learning, index): GroundedFact => ({ ...learning, id: `context-${index}`, sources: [] }));
  const selected = new Set(factReviewCatalog(candidate, facts).paths.values());
  const anchors = new Map([...editAnchors(candidate)].map(([id, path]) => [path, id]));
  const annotate = (value: unknown, path: string): unknown => {
    if (!value || typeof value !== 'object') return anchors.has(path) ? { _invalidValue: value, _editPath: anchors.get(path) } : value;
    if (Array.isArray(value)) return anchors.has(path) ? { _invalidValue: value, _editPath: anchors.get(path) }
      : value.map((item, index) => annotate(item, `${path}/${index}`));
    return { ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, annotate(item, `${path}/${key}`)])),
      ...(anchors.has(path) ? { _editPath: anchors.get(path) } : {}) };
  };
  const view = annotate(candidate, '') as ExtractionV13;
  const skills = candidate.skills.map((skill, index) => ({
    ...view.skills[index],
    _skillPath: `/@skill/${skill.id}`,
    _noteCount: skill.notes.length,
    notes: skill.notes.flatMap((note, noteIndex) => selected.has(`skills[${index}].notes[${noteIndex}]`)
      || feedback.includes(`skills[${index}].notes[${noteIndex}]`) || feedback.includes(`/skills/${index}/notes/${noteIndex}/`)
      || feedback.includes(`/skills/${index}/notes/${noteIndex}:`) || !note || typeof note !== 'object'
      || !['value', 'src', 'evidence', 'confidence'].every(key => key in note) ? [view.skills[index].notes[noteIndex]] : []),
  }));
  return { ...view, skills, _view: 'partial-notes-with-stable-edit-paths' };
}

export function stripEditMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripEditMetadata);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !['_editPath', '_skillPath', '_noteCount', '_view', '_invalidValue'].includes(key))
    .map(([key, item]) => [key, stripEditMetadata(item)]));
}

export const scopedUpdateInstructions = `当前candidate是局部条款视图，未展示的notes仍保存在程序中，不能删除、重写或用当前展示条数推算真实下标。只返回{"patches":[{"op":"append","path":"/@skill/skill-01/notes","value":{"value":"有据条款原文","src":"doc","evidence":"当前真实来源编号","confidence":"high"}}]}，示例文字和来源必须替换为实际依据，不得照抄。最多${DistillationCapacity.PatchesPerResponse}个补丁，op只允许set/remove/append。notes等字段必须是符合schema的完整对象，不能直接传字符串。每条现有条款旁的_editPath是本轮可直接复制的完整编辑地址；修改/删除旧条款只能用该地址，例如/@clause/clause_编号，不能在其前面拼接skills/数字/notes/数字。新增数组条目用append，不猜数组下标。给已有Skill追加条款用append到/@skill/skill-01/notes或steps；新建Skill用append到/skills，一次提供完整有依据的字段，再同步任务路由，不在同一响应中继续用地址编辑刚新增的Skill。不得替换整个Skill或notes数组，不返回未受影响的长数组，不得替换根对象或同时修改父子路径。_editPath/_skillPath/_noteCount仅为程序元数据，不写入value。当前只学习列出的固定factId及修复反馈涉及的事实，不重整所有历史知识；长技能由程序无损分页，不因字数或条款数重写全文或增加技能，此轮不返回noteMerges/noteTransfers。确实全部无关或重复时可返回空patches和有依据的noChangeReason，但原有错误仍须修复，空补丁不代表通过。`;
