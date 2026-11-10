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

  // ── 裁决⑩：SCOPE=all 全域进臂 ─────────────────────────────────────
  const ENV_ALL = { ...ENV_OFFICE_SCENE, NEXTWORK_LAYA_ACTIVE_SCOPE: 'all' } as const;

  test('scope=all lets every stage1-qualified turn into the arms (no scene/ID filter)', () => {
    const policy = readSkillActivePolicy(ENV_ALL);
    expect(policy.scope).toBe('all');
    expect(policy.whitelistVersion).toBe('active-skill-v3-all');
    // 非办公候选 + 非办公文本（旧 v2 下必 not_whitelisted）也进臂：
    for (const case_ of [
      { candidateIds: ['playwright'], taskText: '用浏览器打开网站读取标题' },
      { candidateIds: ['films-search'], taskText: '找一部高分电影并给出来源' },
      { candidateIds: ['web-search'], taskText: '查一下今天的油价新闻' },
    ]) {
      expect(
        resolveSkillActiveAssignment(policy, { sessionId: 'sess-x', ...case_ }).gate,
      ).toMatch(/^(active|native_control)$/);
    }
  });

  test('scope default (whitelist) keeps the v2 two-condition gate', () => {
    const policy = readSkillActivePolicy(ENV_OFFICE_SCENE);
    expect(policy.scope).toBe('whitelist');
    expect(policy.whitelistVersion).toBe(SKILL_ACTIVE_WHITELIST_VERSION_DEFAULT);
    expect(
      resolveSkillActiveAssignment(policy, {
        sessionId: 'sess-x', candidateIds: ['playwright'], taskText: '用浏览器读取标题',
      }).gate,
    ).toBe('not_whitelisted');
  });

  test('F09/F15 gates still win under scope=all', () => {
    const policy = readSkillActivePolicy(ENV_ALL);
    expect(
      resolveSkillActiveAssignment(policy, { sessionId: 'sess-x', candidateIds: ['playwright'], taskText: 'x', planMode: true }).gate,
    ).toBe('plan_mode');
    const armed = resolveSkillActiveAssignment(policy, { sessionId: 'sess-x', candidateIds: ['playwright'], taskText: 'x' }).gate;
    expect(['active', 'native_control']).toContain(armed);
    const killed = readSkillActivePolicy({ ...ENV_ALL, NEXTWORK_LAYA_ACTIVE_KILL_SWITCH: '1' });
    expect(
      resolveSkillActiveAssignment(killed, { sessionId: 'sess-x', candidateIds: ['playwright'], taskText: 'x' }).gate,
    ).toBe('killed');
  });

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

  // ── F 矩阵（《laya灰度测试》§5 离线回归）────────────────────────────────
  test('F09: plan mode gate wins over an otherwise whitelisted scene', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    expect(
      resolveSkillActiveAssignment(policy, { ...inputOffice, planMode: true }).gate,
    ).toBe('plan_mode');
  });

  test('F10: media generation skills never qualify (platform owns that path)', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    for (const mediaId of ['seedance', 'seedream', 'qwen-image']) {
      expect(
        resolveSkillActiveAssignment(policy, {
          sessionId: 'sess-a',
          candidateIds: [mediaId],
          taskText: '把 Q3.xlsx 转成 Word 报告',
        }).gate,
      ).toBe('not_whitelisted');
    }
  });

  test('F14: same session stays in the same arm across different whitelisted tasks', () => {
    const policy = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    const t1 = resolveSkillActiveAssignment(policy, inputOffice);
    const t2 = resolveSkillActiveAssignment(policy, {
      sessionId: 'sess-a',
      candidateIds: ['office-pptx'],
      taskText: '把这份 PDF 做成 3 页幻灯片',
    });
    expect(t2.gate).toBe(t1.gate);
    expect(t2.armBucket).toBe(t1.armBucket);
  });

  test('F15: kill switch flips an already-active policy to native immediately', () => {
    const on = readSkillActivePolicy({ ...ENV_OFFICE_SCENE });
    const killed = readSkillActivePolicy({ ...ENV_OFFICE_SCENE, NEXTWORK_LAYA_ACTIVE_KILL_SWITCH: '1' });
    expect(['active', 'native_control']).toContain(resolveSkillActiveAssignment(on, inputOffice).gate);
    expect(resolveSkillActiveAssignment(killed, inputOffice).gate).toBe('killed');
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
