/**
 * 【2026-12-08】技能加载链路的诊断留痕。
 *
 * 背景：测试机「工坊已审阅数不涨」前后定位了两次，两次改完后都只能回到测试机、
 * 手敲一串查询指令才知道修复到底有没有生效。两次卡在不同的环节，而主进程日志里
 * 都没有直接证据：
 *   · 12-07  卡在「技能生效判定」找不到读取点；
 *   · 12-08  卡在更前面——引擎每个技能来源最多加载 200 个技能，测试机 283 个，
 *            按字母序排在第 201 的技能被截掉，使用记录根本没写。之后又发现测试机
 *            装的包里，客户端写出的引擎配置**没有**加载上限那一段。
 *
 * 这个模块只做「读出事实」：配置文件里实际写了什么、磁盘上实际有多少技能。
 * 它不判断对错，也不改变任何行为；调用方把结果交给 `logSkillLoadDiagnostics`
 * 打出来。全部是只读的同步小 IO（读一个几十 KB 的文件、列一个目录），可以放在
 * 启动与配置同步路径上。
 *
 * 留痕的分工：
 *   - 写配置之后：`describeManagedSkillLimits(configPath)` —— 引擎配置文件里**实际**
 *     有没有加载上限。判据 = `[SkillLoadDiag] config limits`。
 *   - 引擎就绪之后：`describeUserSkillDirectory()` —— 用户技能目录有多少个技能，
 *     与引擎的加载上限比是富余还是会被截。判据 = `[SkillLoadDiag] skills dir`。
 *   - 技能生效判定：在 `openclawRuntimeAdapter` 的网关日志转发里，把引擎的
 *     `[applied-judge]` 与 `[skill-filter-empty]` 行转写进主进程日志，并做计数汇总。
 *     判据 = `[SkillLoadDiag] judge` / `[SkillLoadDiag] filter-empty`。
 *
 * 为什么都往主进程日志里写：测试机出问题时最先能拿到的就是这一份日志（「导出
 * 诊断包」），引擎网关日志要另外取；而这条链路横跨客户端与引擎两端，只看任何
 * 一端都得靠推测。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 诊断日志的统一前缀，grep 它就能拿到整条链路的证据。 */
export const SKILL_LOAD_DIAG_TAG = '[SkillLoadDiag]';

/**
 * 引擎侧每来源加载上限的默认值（`openclaw/src/skills/loading/skill-root-discovery.ts`
 * 的 `DEFAULT_MAX_SKILLS_LOADED_PER_SOURCE`）。客户端不下发 `skills.limits` 时引擎
 * 就用这个值。只用于诊断对比，不参与任何业务判断。
 */
export const ENGINE_DEFAULT_MAX_SKILLS_LOADED_PER_SOURCE = 200;

export type ManagedSkillLimits = {
  maxSkillsLoadedPerSource?: number;
  maxCandidatesPerRoot?: number;
};

/**
 * 只在「上一次打印之后状态变了」或者「距上一次打印超过 `intervalMs`」时才返回 true。
 *
 * 为什么要限频：配置同步在每次技能变化时都会跑，测试机上一天能跑上千次。逐次
 * 打印会把主进程日志淹掉，所以同一状态只在变化时打一次，另外每隔一段时间再打
 * 一次现状——这样单看日志的任意一个时间窗口，都能知道当时的配置是什么样。
 */
export const createChangeThrottledLogger = (
  intervalMs: number,
  now: () => number = () => Date.now(),
) => {
  let lastKey: string | null = null;
  let lastAt = 0;
  return (key: string): boolean => {
    const current = now();
    if (key === lastKey && current - lastAt < intervalMs) return false;
    lastKey = key;
    lastAt = current;
    return true;
  };
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const asFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * 从**磁盘上的**引擎配置文件读出 `skills.limits`。
 * 不传入内存里的配置对象——这次出问题的正是「内存里有、写出去没有」。
 */
export const readManagedSkillLimitsFromConfig = (configPath: string): {
  exists: boolean;
  readable: boolean;
  limits: ManagedSkillLimits | null;
  rawSkillKeys: string[];
  modifiedAt: string | null;
} => {
  const empty: {
    exists: boolean;
    readable: boolean;
    limits: ManagedSkillLimits | null;
    rawSkillKeys: string[];
    modifiedAt: string | null;
  } = {
    exists: false,
    readable: false,
    limits: null,
    rawSkillKeys: [],
    modifiedAt: null,
  };
  try {
    if (!fs.existsSync(configPath)) return empty;
    const stat = fs.statSync(configPath);
    const raw = fs.readFileSync(configPath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ...empty, exists: true, modifiedAt: stat.mtime.toISOString() };
    }
    const skills = asRecord(asRecord(parsed)?.skills);
    const limits = asRecord(skills?.limits);
    return {
      exists: true,
      readable: true,
      limits: limits
        ? {
            ...(asFiniteNumber(limits.maxSkillsLoadedPerSource) !== undefined
              ? { maxSkillsLoadedPerSource: asFiniteNumber(limits.maxSkillsLoadedPerSource) }
              : {}),
            ...(asFiniteNumber(limits.maxCandidatesPerRoot) !== undefined
              ? { maxCandidatesPerRoot: asFiniteNumber(limits.maxCandidatesPerRoot) }
              : {}),
          }
        : null,
      rawSkillKeys: skills ? Object.keys(skills).sort() : [],
      modifiedAt: stat.mtime.toISOString(),
    };
  } catch {
    return empty;
  }
};

/** 技能目录数：含 `SKILL.md` 的直接子目录才算一个技能（与引擎的判定一致）。 */
const countSkillDirectories = (dir: string): number => {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    try {
      if (fs.existsSync(path.join(dir, entry.name, 'SKILL.md'))) count += 1;
    } catch {
      // 单个子项读不了就跳过，不影响总数以外的判断
    }
  }
  return count;
};

/**
 * 按字母序排在前 `limit` 个之外的技能名 —— 也就是引擎在默认上限下**会截掉**的那些。
 * 这次出问题的技能正好排第 201，光看「总数 283」看不出是谁被截。
 */
const listSkillsBeyond = (dir: string, limit: number): string[] => {
  const names: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    try {
      if (fs.existsSync(path.join(dir, entry.name, 'SKILL.md'))) names.push(entry.name);
    } catch {
      // ignore
    }
  }
  return names.sort().slice(limit);
};

export const describeManagedSkillLimits = (configPath: string): string => {
  const state = readManagedSkillLimitsFromConfig(configPath);
  if (!state.exists) return `config missing path=${configPath}`;
  if (!state.readable) return `config unreadable path=${configPath} modifiedAt=${state.modifiedAt ?? '(unknown)'}`;
  const limits = state.limits;
  return [
    `config path=${configPath}`,
    `modifiedAt=${state.modifiedAt ?? '(unknown)'}`,
    limits
      ? `hasLimits=true maxSkillsLoadedPerSource=${limits.maxSkillsLoadedPerSource ?? '(absent)'} maxCandidatesPerRoot=${limits.maxCandidatesPerRoot ?? '(absent)'}`
      : `hasLimits=false (engine default ${ENGINE_DEFAULT_MAX_SKILLS_LOADED_PER_SOURCE})`,
    `skillsKeys=[${state.rawSkillKeys.join(',')}]`,
  ].join(' ');
};

export const describeUserSkillDirectory = (
  skillsDir: string,
  effectiveLimit: number | undefined,
): string => {
  try {
    if (!fs.existsSync(skillsDir)) return `skills dir missing path=${skillsDir}`;
    const total = countSkillDirectories(skillsDir);
    const limit = effectiveLimit ?? ENGINE_DEFAULT_MAX_SKILLS_LOADED_PER_SOURCE;
    const beyond = total > limit ? listSkillsBeyond(skillsDir, limit) : [];
    return [
      `skills dir path=${skillsDir}`,
      `total=${total}`,
      `limit=${limit}${effectiveLimit === undefined ? ' (engine default)' : ''}`,
      beyond.length > 0
        ? `truncated=${beyond.length} truncatedSample=[${beyond.slice(0, 12).join(',')}]`
        : 'truncated=0',
    ].join(' ');
  } catch (error) {
    return `skills dir unreadable path=${skillsDir} error=${error instanceof Error ? error.message : String(error)}`;
  }
};

/**
 * 引擎判定日志里「用到了技能但没找到读取点」的那一行，形如：
 *   `[applied-judge] session=… skip: no judge candidate (usedSkills=1 toolCalls=5 noReadAnchor=[hot-drama-query(activation=read)] readPaths=[…])`
 * 只取出技能名，路径等内容不进主进程日志（又长又带用户目录）。
 */
export const extractNoReadAnchorSkills = (line: string): string[] => {
  const match = /noReadAnchor=\[([^\]]*)\]/.exec(line);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((item) => item.replace(/\(activation=.*\)$/, '').trim())
    .filter(Boolean);
};

/** `[skill-filter-empty] requested=[a,b] … requestedMissingFromLoad=[a]` 里没被加载到的技能名。 */
export const extractFilterEmptySkills = (line: string): string[] => {
  const match = /requestedMissingFromLoad=\[([^\]]*)\]/.exec(line);
  if (!match) return [];
  return match[1].split(',').map((item) => item.trim()).filter(Boolean);
};

/**
 * 一行引擎输出属于技能链路上的哪类事件；无关行返回 null。
 *
 * 引擎的 stdout 本来就整行进主进程日志（前缀 `[OpenClaw stdout]`），所以这里不再
 * 复制原文——那只会让日志翻倍。要的是把这些散落在几千行里的事件**数清楚**。
 */
export type SkillLoadDiagEvent =
  | 'skill-not-loaded'
  | 'judge-skipped-no-anchor'
  | 'judge-skipped-no-usage'
  | 'judge-skipped-no-tool-calls'
  | 'judge-skipped-other'
  | 'judge-verdict-written'
  | 'judge-failed';

export const classifySkillLoadDiagLine = (line: string): SkillLoadDiagEvent | null => {
  if (line.includes('[skill-filter-empty]') && extractFilterEmptySkills(line).length > 0) {
    return 'skill-not-loaded';
  }
  if (!line.includes('[applied-judge]') && !line.includes('applied judge')) return null;
  if (line.includes('noReadAnchor=[')) return 'judge-skipped-no-anchor';
  if (line.includes('skip: run consumed no skill usage')) return 'judge-skipped-no-usage';
  if (line.includes('skip: no tool calls')) return 'judge-skipped-no-tool-calls';
  if (line.includes('skip:')) return 'judge-skipped-other';
  if (/applied judge wrote [1-9]\d* verdict/.test(line)) return 'judge-verdict-written';
  if (line.includes('run failed') || line.includes('no parseable verdict') || line.includes('verdict write miss')) {
    return 'judge-failed';
  }
  return null;
};

export type SkillLoadDiagCounters = {
  events: Record<SkillLoadDiagEvent, number>;
  /** 被引擎判定「没加载到」的技能 → 次数。 */
  notLoadedSkills: Map<string, number>;
  /** 用到了、但判定找不到读取点的技能 → 次数。 */
  noAnchorSkills: Map<string, number>;
};

export const createSkillLoadDiagCounters = (): SkillLoadDiagCounters => ({
  events: {
    'skill-not-loaded': 0,
    'judge-skipped-no-anchor': 0,
    'judge-skipped-no-usage': 0,
    'judge-skipped-no-tool-calls': 0,
    'judge-skipped-other': 0,
    'judge-verdict-written': 0,
    'judge-failed': 0,
  },
  notLoadedSkills: new Map<string, number>(),
  noAnchorSkills: new Map<string, number>(),
});

const bump = (map: Map<string, number>, key: string): void => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

const renderTop = (map: Map<string, number>, limit = 8): string => {
  const entries = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  return entries.length > 0
    ? entries.map(([name, count]) => `${name}x${count}`).join(',')
    : '(none)';
};

/** 把一行引擎输出计入汇总。返回这一行命中的事件类别（无关行返回 null）。 */
export const recordSkillLoadDiagLine = (counters: SkillLoadDiagCounters, line: string): SkillLoadDiagEvent | null => {
  const event = classifySkillLoadDiagLine(line);
  if (!event) return null;
  counters.events[event] += 1;
  if (event === 'skill-not-loaded') {
    for (const skill of extractFilterEmptySkills(line)) bump(counters.notLoadedSkills, skill);
  }
  if (event === 'judge-skipped-no-anchor') {
    for (const skill of extractNoReadAnchorSkills(line)) bump(counters.noAnchorSkills, skill);
  }
  return event;
};

/**
 * 技能链路事件的累计器（主进程级别，跨引擎重启累计）。
 *
 * 为什么不随引擎重启清零：测试反馈问题时看到的是「这次打开应用之后总共发生了
 * 什么」。如果每次重启清零，一次运行里重启多次，每段汇总都只反映一小截，反而
 * 看不出全貌。`since` 记录计数的起点，读汇总时以它为准。
 */
const SKILL_LOAD_DIAG_SUMMARY_REPEAT_MS = 10 * 60 * 1000;
/** 没有任何技能事件时，多久复述一次「当前计数」：比有事件时稀疏，一小时一条。 */
const SKILL_LOAD_DIAG_IDLE_REPEAT_MS = 60 * 60 * 1000;
/** 汇总定时器的检查间隔。只做一次时间比较，开销可以忽略。 */
export const SKILL_LOAD_DIAG_TICK_MS = 60 * 1000;

export type SkillLoadDiagAccumulator = {
  counters: SkillLoadDiagCounters;
  sinceIso: string;
  /** 距上次打印汇总之后，有没有出现新事件。 */
  dirty: boolean;
  lastPrintedAt: number;
};

export const createSkillLoadDiagAccumulator = (now: number = Date.now()): SkillLoadDiagAccumulator => ({
  counters: createSkillLoadDiagCounters(),
  sinceIso: new Date(now).toISOString(),
  dirty: false,
  lastPrintedAt: 0,
});

/**
 * 计入一行引擎输出。只计数，不决定何时打印——打印时机由调用方的定时器掌握
 * （见 `takeSkillLoadDiagSummary`），因为引擎空闲时可能几分钟不出一行，
 * 把打印挂在输出上有事件根本不触发。
 */
export const accumulateSkillLoadDiagLine = (
  accumulator: SkillLoadDiagAccumulator,
  line: string,
): void => {
  if (recordSkillLoadDiagLine(accumulator.counters, line)) accumulator.dirty = true;
};

/**
 * 定时器每次触发时调用：到了该打印的时间就返回汇总文本并清掉「有新事件」标记，
 * 否则返回 null。
 *
 * 两种节奏（见 `SKILL_LOAD_DIAG_SUMMARY_REPEAT_MS` / `_IDLE_REPEAT_MS`）：
 *   · 有新事件：最多每 10 分钟一条；
 *   · 没有新事件：每小时一条原样汇总，用来区分「链路健康」与「根本没在监控」。
 */
export const takeSkillLoadDiagSummary = (
  accumulator: SkillLoadDiagAccumulator,
  now: number = Date.now(),
  repeatMs: number = SKILL_LOAD_DIAG_SUMMARY_REPEAT_MS,
  idleRepeatMs: number = SKILL_LOAD_DIAG_IDLE_REPEAT_MS,
): string | null => {
  const sinceLastPrint = now - accumulator.lastPrintedAt;
  if (accumulator.dirty ? sinceLastPrint < repeatMs : sinceLastPrint < idleRepeatMs) return null;
  accumulator.dirty = false;
  accumulator.lastPrintedAt = now;
  return renderSkillLoadDiagSummary(accumulator.counters, accumulator.sinceIso);
};

/** 应用退出前把还没打印的计数打出来（见调用处说明）。 */
export const flushSkillLoadDiag = (accumulator: SkillLoadDiagAccumulator): string | null => {
  if (!accumulator.dirty) return null;
  accumulator.dirty = false;
  return renderSkillLoadDiagSummary(accumulator.counters, accumulator.sinceIso);
};

/**
 * 汇总行。读法：
 *   - `notLoaded>0`：请求的技能引擎没加载到 ⇒ 使用记录不会写，后面几项都不会发生；
 *   - `noAnchor>0`：技能用到了，但生效判定找不到读取点 ⇒ 记录停在未判定；
 *   - `verdict>0`：判定成功并写回了结果 ⇒ 这条链路是通的，已审阅数不涨只剩
 *     「确认会话还不够 3 个」这一种解释；
 *   - `failed>0`：判定的模型请求出错。
 * `since=` 是这份计数的起点，不是应用启动时间。
 */
export const renderSkillLoadDiagSummary = (counters: SkillLoadDiagCounters, sinceIso: string): string => {
  const e = counters.events;
  return [
    `since=${sinceIso}`,
    `notLoaded=${e['skill-not-loaded']} [${renderTop(counters.notLoadedSkills)}]`,
    `noAnchor=${e['judge-skipped-no-anchor']} [${renderTop(counters.noAnchorSkills)}]`,
    `noUsage=${e['judge-skipped-no-usage']}`,
    `noToolCalls=${e['judge-skipped-no-tool-calls']}`,
    `skippedOther=${e['judge-skipped-other']}`,
    `verdict=${e['judge-verdict-written']}`,
    `failed=${e['judge-failed']}`,
  ].join(' ');
};
