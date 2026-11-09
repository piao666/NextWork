import { afterEach, describe, expect, test } from 'vitest';

import {
  readSkillActivePolicy,
  resolveSkillActiveAssignment,
  SKILL_ACTIVE_WHITELIST_VERSION_DEFAULT,
  stableArmBucket,
} from './skillActivePolicy';

const ENV_OFFICE_SCENE = {
  NEXTWORK_LAYA_ACTIVE_ENABLED: '1',
  NEXTWORK_LAYA_ACTIVE_MODE: 'active',
} as const;

const CANDIDATES_OFFICE = ['office-docx', 'office-xlsx'];
const TASK_EXCEL_TO_WORD = '把 Q3.xlsx 的销售数据汇总成一份 Word 报告';

afterEach(() => {
  delete process.env.NEXTWORK_LAYA_ACTIVE_ENABLED;
  delete process.env.NEXTWORK_LAYA_ACTIVE_MODE;
  delete process.env.NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT;
  delete process.env.NEXTWORK_LAYA_ACTIVE_KILL_SWITCH;
  delete process.env.NEXTWORK_LAYA_ACTIVE_SKILL_ID_ALLOWLIST;
});

describe('readSkillActivePolicy', () => {
  test('defaults to fully off with v2 whitelist', () => {
    const policy = readSkillActivePolicy({});
    expect(policy.enabled).toBe(false);
    expect(policy.mode).toBe('native');
    expect(policy.controlPercent).toBe(50);
    expect(policy.timeoutMs).toBe(900);
    expect(policy.killSwitch).toBe(false);
    expect(policy.internalOnly).toBe(true);
    expect(policy.whitelistVersion).toBe(SKILL_ACTIVE_WHITELIST_VERSION_DEFAULT);
    expect(policy.skillIdAllowlist).toContain('office-docx');
    expect(policy.skillIdAllowlist).toContain('pdf');
  });

  test('env can override allowlist and control percent', () => {
    const policy = readSkillActivePolicy({
      ...ENV_OFFICE_SCENE,
      NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT: '0',
      NEXTWORK_LAYA_ACTIVE_SKILL_ID_ALLOWLIST: 'office-pptx, custom-x',
    });
    expect(policy.controlPercent).toBe(0);
    expect(policy.skillIdAllowlist).toEqual(['office-pptx', 'custom-x']);
  });
});

describe('resolveSkillActiveAssignment', () => {
  const inputOffice = {
    sessionId: 'sess-a',
    candidateIds: CANDIDATES_OFFICE,
    taskText: TASK_EXCEL_TO_WORD,
  };

  test('disabled policy gates everything off', () => {
    expect(resolveSkillActiveAssignment(readSkillActivePolicy({}), inputOffice).gate).toBe('off');
  });

  test('kill switch wins over everything', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE, NEXTWORK_LAYA_ACTIVE_KILL_SWITCH: '1' });
    expect(resolveSkillActiveAssignment(policy, inputOffice).gate).toBe('killed');
  });

  test('mode native keeps native behavior', () => {
    const policy = readSkillActivePolicy({ NEXTWORK_LAYA_ACTIVE_ENABLED: '1' });
    expect(resolveSkillActiveAssignment(policy, inputOffice).gate).toBe('mode_native');
  });

  test('whitelisted office scene lands in one of the two arms', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    const result = resolveSkillActiveAssignment(policy, inputOffice);
    expect(['active', 'native_control']).toContain(result.gate);
  });

  test('non-whitelisted candidate stays native', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    expect(
      resolveSkillActiveAssignment(policy, {
        sessionId: 'sess-a',
        candidateIds: ['playwright'],
        taskText: TASK_EXCEL_TO_WORD,
      }).gate,
    ).toBe('not_whitelisted');
  });

  test('allowlisted candidate without an office scene stays native', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    expect(
      resolveSkillActiveAssignment(policy, {
        sessionId: 'sess-a',
        candidateIds: CANDIDATES_OFFICE,
        taskText: '帮我看看这段代码的复杂度',
      }).gate,
    ).toBe('not_whitelisted');
  });

  test('scheduling and skill-security scenes match the scene pattern', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    const scheduling = resolveSkillActiveAssignment(policy, {
      sessionId: 'sess-b',
      candidateIds: ['office-docx'],
      taskText: '根据会议纪要做一份项目排期表',
    });
    expect(['active', 'native_control']).toContain(scheduling.gate);
    const security = resolveSkillActiveAssignment(policy, {
      sessionId: 'sess-b',
      candidateIds: ['office-docx'],
      taskText: '对这个 skill 做一次安全审查',
    });
    expect(['active', 'native_control']).toContain(security.gate);
  });

  test('session arm assignment is sticky per session id', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    const first = resolveSkillActiveAssignment(policy, inputOffice);
    for (let i = 0; i < 5; i++) {
      expect(resolveSkillActiveAssignment(policy, inputOffice)).toEqual(first);
    }
  });
});

describe('stableArmBucket', () => {
  test('returns a stable 0-99 bucket', () => {
    const bucket = stableArmBucket('sess-a');
    expect(bucket).toBeGreaterThanOrEqual(0);
    expect(bucket).toBeLessThan(100);
    expect(stableArmBucket('sess-a')).toBe(bucket);
    expect(stableArmBucket('sess-b')).not.toBe(bucket);
  });
});
