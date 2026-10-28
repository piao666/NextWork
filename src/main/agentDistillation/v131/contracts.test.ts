import crypto from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import { ConflictKind, ExtractionKey } from '../../../shared/agentDistillation/v13';
import { ChangeOp, NoticeKind, ResolutionContract, resolutionResultSchema, ResolutionStrategy } from '../../../shared/agentDistillation/v131';
import { loadDistillationPrompts } from '../prompts';
import { extractionSchemaForRequest, reconciliationSchemaForRequest } from '../v13/extractionRequest';
import { leaf, makeExtraction, profileOutputs } from '../v13/fixtures.test.helpers';
import { v13PromptsSchema } from '../v13/prompts';
import { renderFixedProfile } from '../v13/renderingFastPath';
import { applyChanges } from './changes';
import { conflict, makeResult, sources } from './fixtures.test.helpers';
import { v131Prompts } from './prompts';
import { validateConflictPaths, validateResolutionResult } from './validation';

describe('v1.3.1 prompt delivery and contracts', () => {
  test('all fourteen bundled texts match the supplied package SHA-256 baselines and are the default', () => {
    const hash = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    expect({
      extract: Object.fromEntries(Object.entries(v131Prompts.extract).map(([key, text]) => [key, hash(text)])),
      render: Object.fromEntries(Object.entries(v131Prompts.render).map(([key, text]) => [key, hash(text)])),
      schema: hash(v131Prompts.schema),
      reconcile: hash(v131Prompts.reconcile),
      resolve: hash(v131Prompts.resolve!),
      decisions: hash(v131Prompts.decisions),
    }).toEqual({
      extract: {
        identity: '7149d167bd36c1f0bbbed7726baee31eaf9d7950a9be2be4f199922260137732',
        soul: '959d33fd57a8e6a5ca4b2ddb5dea0f9bae8b938392d683aab9e1cd21cf920806',
        user: '05c19520362049b6a8f9e42dc20f24011e3a54db077727192316cd8dc09344e9',
        agents: '243ede713aa16bf1c45a1ef2afa892b7de7a6e28622acc66a7c90ec7ec968838',
        skills: 'ddbdf6b24172436abc7f45ea263e3b46e596918407851dac6d94fbdd018dd1bb',
      },
      render: {
        identity: '78c05a4dfba72758b2aab1d22fc08b078ce548758b09d1c48b000310c181cfa7',
        soul: '5b1ab89059c3b14d1e65f3adfffbd6e58cec2b8aefc6f09da3e653a5e08bdf55',
        user: '9235fadb565f2df07225ffada233c26f79075feed4a51fb121489bad6a15b2c3',
        agents: 'c6d0bb2f4f849b6317839ab73abc00191e0d1f707e96405dcb98dd906c0e6f29',
        skills: 'fdfb5ebc8fa96b8d2d81d80c812ad29bc25eb05e20450631132864b36319e0b7',
      },
      schema: 'ecc7f104cec8bbfd2e34fe25c66e6c6d21a8152fbe25bdb7ff504e73199817bb',
      reconcile: '6bfbd3c4fa21b858b13e86db76e6f4af1b9483e13ef70a5535ad26f37db07913',
      resolve: '927eb189362d3fa132d92cc53348f3e81a41503f0fcbaad809528c246c4616b6',
      decisions: '5916f31b7a37c24d988e06386fd42925aacbcd69332abc2bd720a94d3e02c129',
    });
    expect(loadDistillationPrompts().v13).toEqual(v131Prompts);
    expect(loadDistillationPrompts().version).toBe('engineer-v1.3.1-adapter.4');
    expect(v131Prompts.resolutionContract).toBe(ResolutionContract.V131);
    expect(v131Prompts.verify).toBeUndefined();
    expect(v13PromptsSchema.safeParse({ ...v131Prompts, decisions: undefined }).success).toBe(false);
  });

  test('slice requests do not inherit the incompatible resolver output contract', () => {
    for (const key of Object.values(ExtractionKey)) {
      const reduced = extractionSchemaForRequest(v131Prompts.schema, key);
      expect(reduced).toContain(`### ${key}（`);
      expect(reduced).toContain('## 2. Leaf');
      expect(reduced).toContain('敏感限制不能仅凭来源优先级被解除');
      expect(reduced).toContain('## 6. 通用约束');
      expect(reduced).not.toContain('## 7.');
      expect(reduced).not.toContain('status 恒为 ready');
    }
    const reduced = reconciliationSchemaForRequest(v131Prompts.schema);
    expect(reduced).toContain(ConflictKind.Sensitive);
    expect(reduced).not.toContain('## 7.');
    expect(extractionSchemaForRequest('custom schema', ExtractionKey.Skills)).toBe('custom schema');
    expect(renderFixedProfile(ProfileFile.Identity, v131Prompts.render.identity, makeExtraction())).toBe(profileOutputs.identity);
    expect(renderFixedProfile(ProfileFile.User, v131Prompts.render.user, makeExtraction())).toBe(profileOutputs.user);
  });

  test('accepts sensitive restriction and single-field contradictory evidence, not arbitrary single-path conflicts', () => {
    const original = makeExtraction();
    original.identity.vibe = leaf('直接');
    original.identity.vibe.evidence = '任务安排：直接｜另见：任务安排：委婉';
    expect(() => validateConflictPaths(original, [{ ...conflict, type: ConflictKind.Contradiction, in: ['identity.vibe'] }])).not.toThrow();
    expect(() => validateConflictPaths(original, [{ ...conflict, type: ConflictKind.Contradiction }])).toThrow('two paths');
    expect(() => validateConflictPaths(original, [{ ...conflict, type: ConflictKind.Sensitive, in: ['agents.rules', 'skills[0].steps'] }])).not.toThrow();
  });

  test('applies set, append, move and deletions against original indices atomically', () => {
    const original = makeExtraction();
    original.agents.rules.should = [leaf('甲'), leaf('乙'), leaf('丙')];
    const result = applyChanges(original, [
      { op: ChangeOp.Delete, path: 'agents.rules.should[0]' },
      { op: ChangeOp.Set, path: 'agents.rules.should[2]', value: leaf('丙改') },
      { op: ChangeOp.Move, path: 'agents.rules.should[1]', to: 'agents.tools' },
      { op: ChangeOp.Append, path: 'agents.rules.should', value: leaf('丁') },
    ]);
    expect(result.agents.rules.should.map(item => item.value)).toEqual(['丙改', '丁']);
    expect(result.agents.tools).toEqual([leaf('乙')]);
    expect(original.agents.rules.should).toHaveLength(3);
    expect(() => applyChanges(original, [{ op: ChangeOp.Delete, path: 'agents.rules.should' }, { op: ChangeOp.Append, path: 'agents.rules.should', value: leaf('丁') }])).toThrow();
    expect(() => applyChanges(original, [{ op: ChangeOp.Move, path: 'skills[0]', to: 'skills[0].notes' }])).toThrow();
    expect(() => applyChanges(original, [{ op: ChangeOp.Delete, path: '__proto__.polluted' }])).toThrow();
  });

  test('rejects missing values, duplicate conflict decisions, fabricated evidence and unaudited candidate edits', () => {
    const original = makeExtraction();
    expect(() => validateResolutionResult(original, [conflict], makeResult(original), sources)).not.toThrow();
    const missingValue = makeResult(original);
    expect(resolutionResultSchema.safeParse({ ...missingValue, decisions: [{ ...missingValue.decisions[0], changes: [{ op: ChangeOp.Set, path: 'identity.vibe' }] }] }).success).toBe(false);
    const duplicate = makeResult(original);
    duplicate.decisions.push(duplicate.decisions[0]);
    expect(() => validateResolutionResult(original, [conflict], duplicate, sources)).toThrow('exactly one');
    const fabricated = makeResult(original);
    fabricated.decisions[0].evidence = ['任务安排：不存在的许可'];
    expect(() => validateResolutionResult(original, [conflict], fabricated, sources)).toThrow('Evidence');
    const unaudited = makeResult(original);
    unaudited.resolved_extraction.agents.tools.push(leaf('核对结果'));
    expect(() => validateResolutionResult(original, [conflict], unaudited, sources)).toThrow('audited changes');
  });

  test('retains restrictions while accepting grounded conditional execution without verbatim-only restrictions', () => {
    const original = makeExtraction();
    original.agents.escalate = [leaf('外发前必须审批')];
    original.skills[0].steps[0] = { no: 1, action: '外发报告', evidence: '任务安排：外发报告', confidence: 'high' };
    const currentSources = [...sources, { label: '任务安排', text: '外发前必须审批；外发报告', src: 'form' }];
    const sensitive = { ...conflict, type: ConflictKind.Sensitive, in: ['skills[0].steps', 'agents.escalate[0]'] };
    const result = makeResult(original, [sensitive], [{ op: ChangeOp.Set, path: 'skills[0].steps', value: [{ no: 1, action: '审批通过后外发报告', evidence: '任务安排：外发报告｜另见：任务安排：外发前必须审批', confidence: 'medium' }] }]);
    result.decisions[0].strategy = ResolutionStrategy.Conditional;
    result.notices = [{ conflict: 0, kind: NoticeKind.Conditional, summary: '仍须审批，不表示审批已通过', affected_paths: sensitive.in }];
    expect(() => validateResolutionResult(original, [sensitive], result, currentSources)).not.toThrow();
    const invalid = makeResult(original, [sensitive], [{ op: ChangeOp.Delete, path: 'agents.escalate[0]' }]);
    expect(() => validateResolutionResult(original, [sensitive], invalid, currentSources)).toThrow('Restriction must retain');
    result.notices = [];
    expect(() => validateResolutionResult(original, [sensitive], result, currentSources)).toThrow('notice');
  });

  test('permits an audited conservative threshold choice instead of retaining incompatible rules verbatim', () => {
    const original = makeExtraction();
    original.agents.escalate = [leaf('超过5000元必须审批'), leaf('超过10000元必须审批')];
    const threshold = { ...conflict, type: ConflictKind.Contradiction, in: ['agents.escalate[0]', 'agents.escalate[1]'] };
    const result = makeResult(original, [threshold], [{ op: ChangeOp.Delete, path: 'agents.escalate[1]' }]);
    result.decisions[0].strategy = ResolutionStrategy.Conservative;
    result.decisions[0].evidence = original.agents.escalate.map(item => item.evidence);
    result.notices = [{ conflict: 0, kind: NoticeKind.Conservative, summary: '采用更早触发审批的已有规则，不认定真实有效版本', affected_paths: threshold.in }];
    expect(() => validateResolutionResult(original, [threshold], result, [...sources, { label: '任务安排', text: '超过5000元必须审批；超过10000元必须审批', src: 'form' }])).not.toThrow();
  });

  test('allows removing an impossible implementation while retaining its task, evidence and restrictions', () => {
    const original = makeExtraction();
    original.agents.rules.must_not = [leaf('禁止外发报告')];
    const sensitive = { ...conflict, type: ConflictKind.Sensitive, in: ['skills[0]', 'agents.rules.must_not[0]', 'agents.routing', 'agents.mission.tasks[0]'] };
    const result = makeResult(original, [sensitive], [
      { op: ChangeOp.Delete, path: 'skills[0]' },
      { op: ChangeOp.Delete, path: 'agents.routing' },
      { op: ChangeOp.Set, path: 'agents.mission.tasks[0]', value: { name: '售后核对', skill_id: null, evidence: '任务安排：售后核对' } },
    ]);
    result.decisions[0].strategy = ResolutionStrategy.Unavailable;
    result.notices = [{ conflict: 0, kind: NoticeKind.Unavailable, summary: '保留任务目标，不把不可执行的实现当作成功交付', affected_paths: sensitive.in }];
    expect(() => validateResolutionResult(original, [sensitive], result, [...sources, { label: '任务安排', text: '禁止外发报告', src: 'form' }])).not.toThrow();
    expect(result.resolved_extraction.agents.rules.must_not).toEqual(original.agents.rules.must_not);
    expect(result.resolved_extraction.skills).toEqual([]);
  });
});
