import { ConflictKind, type ExtractionConflict, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, type ResolutionChange, type ResolutionResult, ResolutionStatus, ResolutionStrategy } from '../../../shared/agentDistillation/v131';
import type { EvidenceInput } from '../v13/evidence';
import { fixtureGoal, fixtureName, fixturePlan, makeExtraction } from '../v13/fixtures.test.helpers';
import { applyChanges } from './changes';

export const sources: EvidenceInput[] = [
  { label: '数字分身名称', text: fixtureName, src: 'form' },
  { label: '希望帮你做什么', text: fixtureGoal, src: 'form' },
  { label: '任务安排', text: fixturePlan, src: 'form' },
  { label: '观察日期', text: '2026-10-26', src: 'platform' },
];
export const conflict: ExtractionConflict = { type: ConflictKind.Misplaced, detail: '检查职责归属', in: ['agents.mission.responsible'], resolution_hint: '核对职责' };

export function makeResult(original: ExtractionV13 = makeExtraction(), conflicts: ExtractionConflict[] = [conflict], changes: ResolutionChange[] = [{ op: ChangeOp.Keep }]): ResolutionResult {
  return {
    status: ResolutionStatus.Ready,
    decisions: conflicts.map((item, index) => ({ conflict: index, status: ResolutionStatus.Resolved, paths: item.in,
      strategy: ResolutionStrategy.Keep, reason: '原职责归属正确，保留有据内容', evidence: [`希望帮你做什么：${fixtureGoal}`],
      changes: index === 0 ? changes : [{ op: ChangeOp.Keep }] })),
    notices: [], resolved_extraction: applyChanges(original, changes),
  };
}
