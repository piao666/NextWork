import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  accumulateSkillLoadDiagLine,
  classifySkillLoadDiagLine,
  createChangeThrottledLogger,
  createSkillLoadDiagAccumulator,
  describeManagedSkillLimits,
  describeUserSkillDirectory,
  ENGINE_DEFAULT_MAX_SKILLS_LOADED_PER_SOURCE,
  extractFilterEmptySkills,
  extractNoReadAnchorSkills,
  readManagedSkillLimitsFromConfig,
  renderSkillLoadDiagSummary,
  takeSkillLoadDiagSummary,
} from './skillLoadDiagnostics';

const ANSI = '\u001b[90m2026-12-08T09:25:21.000+08:00\u001b[39m';
const anchorLine = (skills: string): string =>
  `${ANSI}  [36m[skills/workshop][39m  [applied-judge] session=abc skip: no judge candidate (usedSkills=1 toolCalls=5 noReadAnchor=[${skills}] readPaths=[C:/x/SKILL.md])`;

describe('readManagedSkillLimitsFromConfig / describeManagedSkillLimits（只认磁盘上的内容）', () => {
  let dir = '';
  let configPath = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'skill-load-diag-'));
    configPath = join(dir, 'openclaw.json');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('配置里有加载上限：读出两个数值', () => {
    writeFileSync(configPath, JSON.stringify({
      gateway: { mode: 'local' },
      skills: { load: { watch: true }, limits: { maxSkillsLoadedPerSource: 30000, maxCandidatesPerRoot: 35000 }, workshop: {} },
    }));
    expect(readManagedSkillLimitsFromConfig(configPath)).toMatchObject({
      exists: true,
      readable: true,
      limits: { maxSkillsLoadedPerSource: 30000, maxCandidatesPerRoot: 35000 },
    });
    expect(describeManagedSkillLimits(configPath)).toContain('hasLimits=true maxSkillsLoadedPerSource=30000');
  });

  test('【本案】配置里有 skills.load 但没有 limits：必须报 hasLimits=false 与引擎默认值', () => {
    writeFileSync(configPath, JSON.stringify({
      skills: { load: { watch: true, allowSymlinkTargets: ['C:/x/SKILLs'] }, workshop: { autonomous: { mode: 'propose' } } },
    }));
    const state = readManagedSkillLimitsFromConfig(configPath);
    expect(state.limits).toBeNull();
    const text = describeManagedSkillLimits(configPath);
    expect(text).toContain('hasLimits=false');
    expect(text).toContain(`engine default ${ENGINE_DEFAULT_MAX_SKILLS_LOADED_PER_SOURCE}`);
    // 列出 skills 下的键：一眼看出有 load、workshop 而缺 limits
    expect(text).toContain('skillsKeys=[load,workshop]');
  });

  test('limits 只有其中一个数值：另一个报 (absent)，不补默认值', () => {
    writeFileSync(configPath, JSON.stringify({ skills: { limits: { maxSkillsLoadedPerSource: 500 } } }));
    expect(describeManagedSkillLimits(configPath))
      .toContain('maxSkillsLoadedPerSource=500 maxCandidatesPerRoot=(absent)');
  });

  test('limits 里是字符串等非法值：不当作数值', () => {
    writeFileSync(configPath, JSON.stringify({ skills: { limits: { maxSkillsLoadedPerSource: '30000' } } }));
    const state = readManagedSkillLimitsFromConfig(configPath);
    expect(state.limits).toEqual({});
  });

  test('配置文件不存在 / 内容不是 JSON：分别报 missing 与 unreadable，不抛错', () => {
    expect(describeManagedSkillLimits(join(dir, 'nope.json'))).toContain('config missing');
    writeFileSync(configPath, '{ not json');
    const state = readManagedSkillLimitsFromConfig(configPath);
    expect(state.exists).toBe(true);
    expect(state.readable).toBe(false);
    expect(state.limits).toBeNull();
    expect(describeManagedSkillLimits(configPath)).toContain('config unreadable');
  });
});

describe('describeUserSkillDirectory（技能数与上限的对照）', () => {
  let dir = '';
  let skillsDir = '';
  const makeSkills = (names: string[]): void => {
    for (const name of names) {
      mkdirSync(join(skillsDir, name));
      writeFileSync(join(skillsDir, name, 'SKILL.md'), '# skill\n');
    }
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'skill-load-diag-'));
    skillsDir = join(dir, 'SKILLs');
    mkdirSync(skillsDir);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('技能数不超过上限：truncated=0', () => {
    makeSkills(['a', 'b', 'c']);
    const text = describeUserSkillDirectory(skillsDir, 30000);
    expect(text).toContain('total=3');
    expect(text).toContain('limit=30000');
    expect(text).toContain('truncated=0');
    expect(text).not.toContain('(engine default)');
  });

  test('【本案】超过上限：按字母序列出会被截掉的技能', () => {
    makeSkills(['docx', 'hot-drama-query', 'pdf', 'poetry-autogen', 'xlsx']);
    const text = describeUserSkillDirectory(skillsDir, 3);
    expect(text).toContain('total=5');
    expect(text).toContain('limit=3');
    expect(text).toContain('truncated=2');
    // 字母序：docx < hot-drama-query < pdf < poetry-autogen < xlsx。
    // 上限 3 ⇒ 保留前三个，被截的是第 4、5 个。
    expect(text).toContain('truncatedSample=[poetry-autogen,xlsx]');
  });

  test('没有下发上限时用引擎默认值，并在日志里标明', () => {
    makeSkills(['a']);
    const text = describeUserSkillDirectory(skillsDir, undefined);
    expect(text).toContain(`limit=${ENGINE_DEFAULT_MAX_SKILLS_LOADED_PER_SOURCE} (engine default)`);
  });

  test('没有 SKILL.md 的目录不算技能', () => {
    mkdirSync(join(skillsDir, 'not-a-skill'));
    makeSkills(['real']);
    expect(describeUserSkillDirectory(skillsDir, 30000)).toContain('total=1');
  });

  test('目录不存在 / 不可读：给出明确说明，不抛错', () => {
    expect(describeUserSkillDirectory(join(dir, 'missing'), 30000)).toContain('skills dir missing');
  });

  test('【本案】技能数正好比上限多 1：被截的是字母序最后一个', () => {
    makeSkills(['aaa', 'bbb', 'ccc', 'zzz-last']);
    const text = describeUserSkillDirectory(skillsDir, 3);
    expect(text).toContain('truncated=1');
    expect(text).toContain('truncatedSample=[zzz-last]');
  });
});

describe('classifySkillLoadDiagLine / extractors（识别引擎输出）', () => {
  test('引擎的 stdout 行带时间戳与颜色码：仍然能识别', () => {
    expect(classifySkillLoadDiagLine(anchorLine('hot-drama-query(activation=read)')))
      .toBe('judge-skipped-no-anchor');
    expect(extractNoReadAnchorSkills(anchorLine('film-review(activation=read),docx(activation=read)')))
      .toEqual(['film-review', 'docx']);
  });

  test('【本案】技能没被加载到的行', () => {
    const line = `${ANSI} [skills] [skill-filter-empty] requested=[hot-drama-query] loaded=204 afterInclusion=0 requestedMissingFromLoad=[hot-drama-query] requestedExcluded=[] loadedSample=[12306,88char-search]`;
    expect(classifySkillLoadDiagLine(line)).toBe('skill-not-loaded');
    expect(extractFilterEmptySkills(line)).toEqual(['hot-drama-query']);
  });

  test('skill-filter-empty 但没有缺失技能（被闸拦下的那种）：不算「没加载到」', () => {
    const line = '[skill-filter-empty] requested=[x] loaded=5 afterInclusion=0 requestedMissingFromLoad=[] requestedExcluded=[x]';
    expect(classifySkillLoadDiagLine(line)).toBeNull();
  });

  test('判定成功的行：前缀是 applied judge（空格），不是 applied-judge', () => {
    expect(classifySkillLoadDiagLine('[skills/workshop] applied judge wrote 1 verdict(s)'))
      .toBe('judge-verdict-written');
    expect(classifySkillLoadDiagLine('[skills/workshop] applied judge wrote 0 verdict(s)')).toBeNull();
  });

  test('判定失败的三种说法', () => {
    expect(classifySkillLoadDiagLine('applied judge run failed: Error: boom')).toBe('judge-failed');
    expect(classifySkillLoadDiagLine('[applied-judge] session=x no parseable verdict (skills=docx rawChars=0)'))
      .toBe('judge-failed');
    expect(classifySkillLoadDiagLine('[applied-judge] session=x verdict write miss: expected=1 written=0'))
      .toBe('judge-failed');
  });

  test('其余跳过原因分别归类；无关行返回 null', () => {
    expect(classifySkillLoadDiagLine('[applied-judge] session=x skip: run consumed no skill usage (runId=r1)'))
      .toBe('judge-skipped-no-usage');
    expect(classifySkillLoadDiagLine('[applied-judge] session=x skip: no tool calls in message snapshot'))
      .toBe('judge-skipped-no-tool-calls');
    expect(classifySkillLoadDiagLine('[applied-judge] session=x skip: side-effect context incomplete'))
      .toBe('judge-skipped-other');
    expect(classifySkillLoadDiagLine('[OpenClaw stdout] something unrelated about skills')).toBeNull();
  });
});

describe('累计与汇总（takeSkillLoadDiagSummary）', () => {
  const MINUTE = 60 * 1000;
  const REPEAT = 10 * MINUTE;
  const IDLE = 60 * MINUTE;

  test('汇总行把四类关键数字都列出来', () => {
    const acc = createSkillLoadDiagAccumulator(0);
    accumulateSkillLoadDiagLine(acc, anchorLine('hot-drama-query(activation=read)'));
    accumulateSkillLoadDiagLine(acc, '[skill-filter-empty] requested=[pdf] requestedMissingFromLoad=[pdf]');
    accumulateSkillLoadDiagLine(acc, '[skills/workshop] applied judge wrote 1 verdict(s)');
    const text = takeSkillLoadDiagSummary(acc, REPEAT, REPEAT, IDLE) ?? '';
    expect(text).toContain('notLoaded=1 [pdfx1]');
    expect(text).toContain('noAnchor=1 [hot-drama-queryx1]');
    expect(text).toContain('verdict=1');
    expect(text).toContain('failed=0');
    expect(text).toContain('since=1970-01-01T00:00:00.000Z');
  });

  test('有新事件：不到 10 分钟不重复打印；到了就打印并清掉标记', () => {
    const acc = createSkillLoadDiagAccumulator(0);
    accumulateSkillLoadDiagLine(acc, anchorLine('docx(activation=read)'));
    expect(takeSkillLoadDiagSummary(acc, REPEAT - 1, REPEAT, IDLE)).toBeNull();
    expect(takeSkillLoadDiagSummary(acc, REPEAT, REPEAT, IDLE)).toContain('noAnchor=1');
    // 已打印且没有新事件：之后即使再过 10 分钟也不打印（要等满 1 小时的空闲节奏）
    expect(takeSkillLoadDiagSummary(acc, REPEAT * 2, REPEAT, IDLE)).toBeNull();
    expect(takeSkillLoadDiagSummary(acc, REPEAT + IDLE, REPEAT, IDLE)).toContain('noAnchor=1');
  });

  test('【反例】没有任何事件：前 1 小时保持安静，满 1 小时打一条全零汇总', () => {
    const acc = createSkillLoadDiagAccumulator(0);
    accumulateSkillLoadDiagLine(acc, '[OpenClaw stdout] unrelated line');
    expect(takeSkillLoadDiagSummary(acc, IDLE - 1, REPEAT, IDLE)).toBeNull();
    const text = takeSkillLoadDiagSummary(acc, IDLE, REPEAT, IDLE) ?? '';
    expect(text).toContain('notLoaded=0 [(none)]');
    expect(text).toContain('verdict=0');
  });

  test('同一技能多次被跳过：按技能累计次数', () => {
    const acc = createSkillLoadDiagAccumulator(0);
    for (let i = 0; i < 3; i += 1) accumulateSkillLoadDiagLine(acc, anchorLine('film-review(activation=read)'));
    expect(takeSkillLoadDiagSummary(acc, REPEAT, REPEAT, IDLE)).toContain('noAnchor=3 [film-reviewx3]');
  });

  test('计数跨引擎重启累计：累计器只有一个，不因输出来源变化而清零', () => {
    const acc = createSkillLoadDiagAccumulator(0);
    accumulateSkillLoadDiagLine(acc, anchorLine('a(activation=read)'));
    accumulateSkillLoadDiagLine(acc, anchorLine('b(activation=read)'));
    expect(renderSkillLoadDiagSummary(acc.counters, acc.sinceIso)).toContain('noAnchor=2 [ax1,bx1]');
  });

  test('一行输出里带多个技能：每个技能各记一次', () => {
    const acc = createSkillLoadDiagAccumulator(0);
    accumulateSkillLoadDiagLine(acc, anchorLine('a(activation=read),b(activation=read)'));
    expect(renderSkillLoadDiagSummary(acc.counters, acc.sinceIso)).toContain('noAnchor=1 [ax1,bx1]');
  });
});

describe('createChangeThrottledLogger（按结果限频）', () => {
  test('结果变了立刻放行；结果不变要等满间隔', () => {
    let now = 0;
    const shouldLog = createChangeThrottledLogger(1000, () => now);
    expect(shouldLog('hasLimits=false')).toBe(true);
    now = 10;
    expect(shouldLog('hasLimits=false')).toBe(false);
    expect(shouldLog('hasLimits=true')).toBe(true);
    now = 20;
    expect(shouldLog('hasLimits=true')).toBe(false);
    now = 1021;
    expect(shouldLog('hasLimits=true')).toBe(true);
  });
});
