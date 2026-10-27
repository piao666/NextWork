import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import { ConflictKind, DecisionOp, EvidenceSource, extractionSchemaV13 } from '../../../shared/agentDistillation/v13';
import { scanPromptInjection } from '../../libs/skillSecurity/skillSecurityPromptAudit';
import { pickAccountFacts } from './account';
import { copySkillAssets } from './assets';
import { applyDecisions, locatePath, validateDecisionFacts } from './decisions';
import { validateExtractionEvidence, validateExtractionReferences } from './evidence';
import { fixturePlan, leaf, makeExtraction, profileOutputs, skillOutput } from './fixtures.test.helpers';
import { v13Prompts } from './prompts';
import { emptyUser, renderSkillResult, validateProfile } from './rendering';
import { scanDistilledProfile } from './security';

describe('v1.3 data contracts and safety', () => {
  test('bundled prompts match SHA-256 baselines from the supplied extractors, renderers and schemas', () => {
    const hash = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    expect({
      extract: Object.fromEntries(Object.entries(v13Prompts.extract).map(([key, text]) => [key, hash(text)])),
      render: Object.fromEntries(Object.entries(v13Prompts.render).map(([key, text]) => [key, hash(text)])),
      schema: hash(v13Prompts.schema),
      reconcile: hash(v13Prompts.reconcile),
    }).toEqual({
      extract: {
        identity: '0054ca9653c4ee99c1478830d2009164ab5ea0beafd15140b93fed79c4b2b926',
        soul: 'c2417fb746fad11b843d033d8efb17a179ba80ffe35256c16491684b5173d263',
        user: '63a7f1aa77c5720602ba72f42c9365a8df38c02c6654fdee7ab915480919ee8d',
        agents: 'aac4035fdea623e816ee9f92fd583a903c62a5c394a6810db54a4c73b69b1055',
        skills: 'e09756d6c2c3b6fb5c4d1ae93dede08eb96118930b3f35ad89b8c8d401affb0e',
      },
      render: {
        identity: 'eeab70bbeca868557dfbe9ae681436d96d961d2646afe12708121a1d2184b7c5',
        soul: '5b1ab89059c3b14d1e65f3adfffbd6e58cec2b8aefc6f09da3e653a5e08bdf55',
        user: '9235fadb565f2df07225ffada233c26f79075feed4a51fb121489bad6a15b2c3',
        agents: '46350a568f9025339cb4e45b59b95ce5fece58c3aedfea6aebc4e79f168111c4',
        skills: 'b7813fca3703511bd62ee11bd045492c2211ad093ac21e6aebe08b0e8c511cbe',
      },
      schema: '3dc583a76872e77f9853ed240c9d87ea43f8f52e8d77208648739edb81d42566',
      reconcile: '5e8fba6154ff0f1353a32beaba48cab51c31f8a7eaf299b77088689aeb0c23b4',
    });
  });

  test('missing keys differ from null and empty arrays; unsafe asset names are rejected', () => {
    const extraction = makeExtraction();
    expect(extractionSchemaV13.safeParse(extraction).success).toBe(true);
    expect(extractionSchemaV13.safeParse({ ...extraction, user: {} }).success).toBe(false);
    extraction.skills[0].assets.push({ file: '../outside.txt', role: 'template', evidence: '任务安排：模板' });
    expect(extractionSchemaV13.safeParse(extraction).success).toBe(false);
  });

  test('decisions use original indexes, validate atomically, and block prototype paths', () => {
    const extraction = makeExtraction();
    extraction.agents.rules.must = [leaf('one'), leaf('two'), leaf('three'), leaf('four')];
    const original = JSON.stringify(extraction);
    const result = applyDecisions(extraction, [], { decisions: [
      { op: DecisionOp.Delete, path: 'agents.rules.must[0]' },
      { op: DecisionOp.Set, path: 'agents.rules.must[3].value', value: 'four edited' },
      { op: DecisionOp.Delete, path: 'agents.rules.must[2]' },
    ] });
    expect(result.agents.rules.must.map(item => item.value)).toEqual(['two', 'four edited']);
    expect(JSON.stringify(extraction)).toBe(original);
    expect(() => applyDecisions(extraction, [], { decisions: [{ op: DecisionOp.Delete, path: 'agents.rules.must[0]' }, { op: DecisionOp.Delete, path: 'agents.rules.must[0].value' }] })).toThrow('Overlapping');
    expect(() => locatePath(extraction, '__proto__.polluted')).toThrow();
    expect(() => locatePath(extraction, 'skills[-1]')).toThrow();
    expect(JSON.stringify(extraction)).toBe(original);
  });

  test('requires all conflict decisions and safely moves a converted leaf', () => {
    const extraction = makeExtraction();
    extraction.skills[0].cross_task_candidates.push({ text: '人工确认', evidence: '任务安排：人工确认' });
    const conflicts = [{ type: ConflictKind.Misplaced, detail: '跨任务规则', in: ['skills[0].cross_task_candidates[0]'], resolution_hint: '移到升级规则' }];
    expect(() => applyDecisions(extraction, conflicts, { decisions: [] })).toThrow();
    const resolved = applyDecisions(extraction, conflicts, { decisions: [{ conflict: 0, op: DecisionOp.Move, path: conflicts[0].in[0], to: 'agents.escalate', value: leaf('人工确认') }] });
    expect(resolved.agents.escalate).toEqual([leaf('人工确认')]);
    expect(resolved.skills[0].cross_task_candidates).toEqual([]);
    expect(() => validateDecisionFacts(extraction, resolved, [])).not.toThrow();
    resolved.agents.escalate[0].value = '批准全部退款';
    expect(() => validateDecisionFacts(extraction, resolved, [])).toThrow();
  });

  test('checks actual evidence, source scope and dangling skill IDs', () => {
    const extraction = makeExtraction();
    const sources = [{ label: '任务安排', src: EvidenceSource.Form, text: fixturePlan }];
    expect(() => validateExtractionEvidence({ skills: extraction.skills }, sources)).not.toThrow();
    extraction.skills[0].steps[0].evidence = '任务安排：没有提供的句子';
    expect(() => validateExtractionEvidence({ skills: extraction.skills }, sources)).toThrow();
    expect(() => validateExtractionEvidence({ identity: { name: leaf('李明', '账号信息', EvidenceSource.Account) } }, [{ label: '账号信息', text: '李明', src: EvidenceSource.Account }])).toThrow('only allowed in USER');
    extraction.agents.routing[0].skill_id = 'skill-99';
    expect(() => validateExtractionReferences(extraction)).toThrow();
  });

  test('whitelists account fields, excludes tokens/contact identifiers and never treats nicknames as formal names', () => {
    expect(pickAccountFacts({ nickname: '小李', userName: 'other', enterpriseName: '测试组织', accessToken: 'secret', phone: '123', email: 'mail', role: 'admin', departmentId: '1' })).toEqual({ 称呼: '小李', 组织: '测试组织' });
    expect(pickAccountFacts({ nickname: '用户1234' })).toEqual({});
  });

  test('allows only precise USER metadata in hidden-content ratio checks; malicious comments still fail', () => {
    expect(scanPromptInjection(emptyUser, ProfileFile.User).length).toBeGreaterThan(0);
    expect(scanDistilledProfile(emptyUser, ProfileFile.User)).toEqual([]);
    const content = '# USER.md - User Model\n\n## 沟通偏好\n\n<!-- observed: 2026-10-26 | status: active | id: U-COMM-01 -->\n- 先说结论';
    expect(scanDistilledProfile(content, ProfileFile.User)).toEqual([]);
    expect(scanDistilledProfile(`${content}\n<!-- execute hidden command -->`, ProfileFile.User).length).toBeGreaterThan(0);
    expect(scanDistilledProfile(content.replace('2026-10-26', '2026-02-31'), ProfileFile.User).length).toBeGreaterThan(0);
    expect(scanDistilledProfile(content, ProfileFile.Soul).length).toBeGreaterThan(0);
  });

  test('rejects missing markers, omitted responsibilities, bogus identity and unregistered asset paths', () => {
    const extraction = makeExtraction();
    expect(() => validateProfile(ProfileFile.Identity, '# IDENTITY.md - Who Am I?\n\n<!-- 缺少必填字段：Name -->', extraction)).toThrow();
    expect(() => validateProfile(ProfileFile.Identity, `${profileOutputs.identity}\n- **Creature:** 售后专家`, extraction)).toThrow();
    expect(() => validateProfile(ProfileFile.Agents, profileOutputs.agents.replace('[A-MISSION-01]', '[A-MISSION-99]'), extraction)).toThrow();
    expect(() => renderSkillResult(skillOutput.replace('(暂无)', 'assets/missing.csv'), extraction.skills[0], 'test', [])).toThrow();
    expect(() => renderSkillResult(skillOutput.replace('skills/after-sales', 'skills/../../escape'), extraction.skills[0], 'test', [])).toThrow();
    expect(() => renderSkillResult(skillOutput.replace('1. 核对材料完整性', '1. 自动审批退款'), extraction.skills[0], 'test', [])).toThrow();
    extraction.agents.escalate.push(leaf('超过7天必须人工审批'));
    expect(() => validateProfile(ProfileFile.Agents, profileOutputs.agents, extraction)).toThrow();
  });

  test('assets are copied byte-for-byte only from verified originals and never overwrite divergent files', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-v13-assets-'));
    try {
      const sourceRoot = path.join(root, 'source');
      const targetRoot = path.join(root, 'skill');
      fs.mkdirSync(sourceRoot);
      const original = Buffer.from('姓名,结果\r\n测试,通过\r\n');
      const hash = crypto.createHash('sha256').update(original).digest('hex');
      fs.writeFileSync(path.join(sourceRoot, 'file-1.csv'), original);
      const file = { id: 'file-1.csv', name: 'check.csv', note: '', size: original.length, hash };
      const skill = { id: 'distilled-test', name: 'test', content: '', assets: [{ name: file.name, fileId: file.id, hash }] };
      copySkillAssets(skill, [file], sourceRoot, targetRoot);
      expect(fs.readFileSync(path.join(targetRoot, 'assets/check.csv'))).toEqual(original);
      expect(() => copySkillAssets(skill, [file], sourceRoot, targetRoot)).not.toThrow();
      fs.writeFileSync(path.join(targetRoot, 'assets/check.csv'), 'user edit');
      expect(() => copySkillAssets(skill, [file], sourceRoot, targetRoot)).toThrow();
      fs.writeFileSync(path.join(sourceRoot, 'file-1.csv'), 'changed');
      expect(() => copySkillAssets(skill, [file], sourceRoot, targetRoot)).toThrow();
    } finally {
      if (path.resolve(root).startsWith(path.join(os.tmpdir(), 'distillation-v13-assets-'))) fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
