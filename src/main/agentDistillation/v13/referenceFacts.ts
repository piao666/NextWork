import crypto from 'node:crypto';

import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { isExecutableSkill } from '../v131/partialSkills';
import type { EvidenceInput } from './evidence';
import type { GroundedFact } from './factLedger';

export interface ReferenceFactBinding { skillId: string; skillScope: string; sourceHash: string }
export const referenceFactPolicy = 'archived-background-facts-v1';
const digest = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const operationalBoundary = /必须|不得|禁止|严禁|审批|签发|授权|隐私|保密|合规|责任边界|前提|例外|仅当|除非|退款|赔偿|承诺|\b(?:must|shall|prohibit\w*|forbid\w*|approv\w*|authori[sz]\w*|privacy|confidential\w*|unless|refund\w*|liability)\b/iu;

export function factOriginSources(facts: GroundedFact[], archive: EvidenceInput[]): EvidenceInput[] {
  return archive.filter(document => facts.some(fact => fact.sources.some(source => document.fileId === source.fileId
    && (source.label === document.label || source.label.startsWith(`${document.label}§`))
    && document.text.replace(/\r\n/g, '\n').includes(source.text.replace(/\r\n/g, '\n')))));
}

export function referenceEligible(fact: GroundedFact, archive: EvidenceInput[]): boolean {
  if (!archive.length || !fact.sources.length || operationalBoundary.test(`${fact.text}\n${fact.sources.map(source => source.text).join('\n')}`)) return false;
  return fact.sources.every(source => source.src === 'doc' && source.fileId && source.text.trim()
    && archive.some(document => document.src === 'doc' && document.fileId === source.fileId && !operationalBoundary.test(document.text)
      && (source.label === document.label || source.label.startsWith(`${document.label}§`))
      && document.text.replace(/\r\n/g, '\n').includes(source.text.replace(/\r\n/g, '\n'))));
}

export function bindReferenceFact(fact: GroundedFact, skillId: string, candidate: ExtractionV13, archive: EvidenceInput[]): ReferenceFactBinding {
  const skill = candidate.skills.find(item => item.id === skillId && isExecutableSkill(item));
  if (!skill || !referenceEligible(fact, archive)) throw new Error('Reference coverage requires an executable Skill and verified archived background sources; execution boundaries must remain in executable clauses');
  return { skillId, skillScope: digest([skill.id, skill.scope]), sourceHash: digest([fact.text, fact.sources]) };
}

export function validReferenceBinding(fact: GroundedFact, candidate: ExtractionV13): boolean {
  const binding = fact.reference;
  const skill = candidate.skills.find(item => item.id === binding?.skillId && isExecutableSkill(item));
  return Boolean(binding && skill && binding.skillScope === digest([skill.id, skill.scope])
    && binding.sourceHash === digest([fact.text, fact.sources]));
}
