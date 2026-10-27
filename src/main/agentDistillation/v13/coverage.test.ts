import { describe, expect, test } from 'vitest';

import { DistillationErrorCode, ProfileFile } from '../../../shared/agentDistillation/contracts';
import { ConflictKind, EvidenceSource, type ExtractionConflict } from '../../../shared/agentDistillation/v13';
import { coverageGuard, deferredConflicts, pendingTasks, withCoverageGuard } from './coverage';
import { fixtureGoal, fixtureName, fixturePlan, makeExtraction, profileOutputs } from './fixtures.test.helpers';
import { validateResolved } from './pipeline';
import { validateProfile } from './rendering';

describe('partial capability boundaries', () => {
  test('does not waive missing real skill fields, dangling references or a wholly unconfigured role', () => {
    const original = makeExtraction();
    original.agents.mission.tasks.push({ name: '配送费用查询', skill_id: null, evidence: '任务安排：配送费用查询' });
    const sources = [
      { label: '数字分身名称', text: fixtureName, src: EvidenceSource.Form },
      { label: '希望帮你做什么', text: fixtureGoal, src: EvidenceSource.Form },
      { label: '任务安排', text: `${fixturePlan}；配送费用查询`, src: EvidenceSource.Form },
      { label: '观察日期', text: original.user.observed!.value, src: EvidenceSource.Platform },
    ];
    const incomplete = structuredClone(original);
    incomplete.skills[0].steps = [];
    expect(() => validateResolved(incomplete, sources)).toThrow(expect.objectContaining({ code: DistillationErrorCode.MissingFacts }));
    const dangling = structuredClone(original);
    dangling.agents.mission.tasks[1].skill_id = 'missing-skill';
    expect(() => validateResolved(dangling, sources)).toThrow(expect.objectContaining({ code: DistillationErrorCode.InvalidOutput }));
    const empty = structuredClone(original);
    empty.skills = [];
    empty.agents.mission.tasks.shift();
    empty.agents.routing = [];
    expect(() => validateResolved(empty, sources)).toThrow(expect.objectContaining({ code: DistillationErrorCode.MissingFacts }));
  });

  test('only defers a missing task with a null skill reference and explicit evidence', () => {
    const extraction = makeExtraction();
    extraction.agents.mission.tasks.push({ name: '配送费用查询', skill_id: null, evidence: '任务安排：配送费用查询' });
    const missing: ExtractionConflict = { type: ConflictKind.Uncovered, detail: '没有配置技能', in: ['agents.mission.tasks[1]', 'skills'], resolution_hint: '' };
    const conflicts: ExtractionConflict[] = [missing,
      { ...missing, type: ConflictKind.Contradiction },
      { ...missing, in: ['agents.mission.tasks[0]', 'skills'] },
      { ...missing, in: ['agents.mission.tasks[99]', 'skills'] },
      { ...missing, in: ['agents.mission.tasks', 'skills'] },
      { ...missing, in: ['agents.mission.tasks[1]', 'agents.rules.must'] },
      { ...missing, in: ['agents.mission.tasks[1].skill_id', 'skills'] },
    ];
    expect(deferredConflicts(extraction, conflicts)).toEqual([0, 6]);
    expect(pendingTasks(extraction)).toEqual(['配送费用查询']);
    delete extraction.agents.mission.tasks[1].evidence;
    expect(deferredConflicts(extraction, conflicts)).toEqual([]);
  });

  test('adds an idempotent routing boundary without inventing a skill or changing other sections', () => {
    const extraction = makeExtraction();
    extraction.agents.mission.tasks.push({ name: '配送费用查询', skill_id: null, evidence: '任务安排：配送费用查询' });
    const tasks = pendingTasks(extraction);
    const profile = profileOutputs.agents.replace('主要任务：售后核对', '主要任务：售后核对、配送费用查询');
    const guarded = withCoverageGuard(profile, tasks);
    expect(withCoverageGuard(guarded, tasks)).toBe(guarded);
    expect(guarded.split('## 规则')[1]).toBe(profile.split('## 规则')[1]);
    expect(guarded).toContain('不得提供无依据的价格');
    expect(guarded).toContain('尚未配置可执行技能');
    expect(validateProfile(ProfileFile.Agents, guarded, extraction)).toBe(guarded);
    expect(withCoverageGuard(profile, [])).toBe(profile);
    expect(extraction.skills).toHaveLength(1);
    expect(coverageGuard(['配送\n## 规则<script>'])).not.toContain('\n');
    expect(coverageGuard(['配送\n## 规则<script>'])).not.toContain('<script>');
  });
});
