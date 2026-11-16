/**
 * Shadow input construction: builds the M1 state and question pack from a
 * frozen routing-decision snapshot.
 *
 * Input-minimization red lines (V3 §5.3 + P2 §3.3-172):
 *   - state only carries the task text (policy-gated) + candidate IDs/descriptions;
 *   - 外发策略默认 `synthetic_only`：未声明合成输入时只发摘要，不发原文；
 *   - 绝不发送系统提示、历史、附件、路径、token、工具结果。
 */
import { createHash } from 'crypto';

import { getShadowEgressPolicy, getShadowInputClass } from './shadowConfig';
import type {
  ShadowEgressDecision,
  ShadowInputClass,
  ShadowInputs,
  ShadowPluginCandidate,
  ShadowRoutingSnapshot,
  ShadowSkillCandidate,
} from './types';

const MAX_STATE_CHARS = 2_000;

export type ShadowM1Inputs = ShadowInputs;

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + '…[truncated]';
}

function digestText(text: string): string {
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 16);
  return `sha256:${hash}（原长 ${text.length} 字，按策略未外发原文）`;
}

/**
 * 脱敏：路径、邮箱、手机号、身份证、常见密钥前缀。仅用于 `sanitized_authorized`。
 * 说明：这是**最小必要**脱敏，不承诺识别所有敏感类型；真实数据仍不应外发。
 *
 * ── 2026-11-16 审计 D1：含空格的路径漏脱敏 ──────────────────────────
 * 原实现用 `[A-Za-z]:\\[^\s...]+`，遇到空格就停。于是
 * `E:\Program Files\NextWork\config.ini` 只脱掉 `E:\`，剩下
 * `[路径已脱敏] Files\NextWork\config.ini`——**目录名与文件名原样外发**，
 * 且因为盘符已被吃掉，统计脚本的敏感模式扫描也抓不到。
 *
 * 修复方式：不用单个大正则，改用「找路径起点 → 逐字符推进判断路径终点」。
 * 路径里的空格**只在能证明仍在路径内时**才吞掉，判据三条（任一成立即继续）：
 *   1. 空格后紧跟 `(`（`Program Files (x86)\App` 的括号组）；
 *   2. 空格后的 token 含分隔符（`a b\c`）或含 `.`（`a b.txt`）；
 *   3. 空格后的 token 以分隔符结尾（`Program Files\`）。
 * 都不成立就认为路径在空格处结束，保留后面的正常文本。
 *
 * **为什么不用「往后看几个 token 有分隔符」这种宽松判据**：`E:\a.txt error in
 * C:\b.txt` 会因此被当成一条路径，把中间的 `error in` 一起吞掉。宁可少吞，
 * 不可多吞——多吞会吃掉 `failed` / `error` 这类对判定有价值的词。
 */
const PATH_STOP_CHARS = /[\s，。；、）)"']/;

/** 从 `start` 起找出一条绝对路径的结束下标（不含）。 */
function findPathEnd(text: string, start: number): number {
  let index = start;
  let parenDepth = 0;
  while (index < text.length) {
    const ch = text[index]!;
    if (ch === '\\' || ch === '/') {
      index += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      index += 1;
      continue;
    }
    if (ch === ')') {
      // 括号配平后，`)` 才是真正的终止符（`(x86)` 里那个不是）。
      if (parenDepth > 0) {
        parenDepth -= 1;
        index += 1;
        continue;
      }
      return index;
    }
    if (!PATH_STOP_CHARS.test(ch)) {
      index += 1;
      continue;
    }
    // 只有 ASCII 空格可能出现在路径里；中文标点/引号/换行一律终止。
    if (ch !== ' ') return index;

    const rest = text.slice(index + 1);
    // 括号组（`Program Files (x86)`）里的空格属于路径。
    if (rest.startsWith('(')) {
      index += 1;
      continue;
    }
    const token = /^[^\s，。；、）)"']*/.exec(rest)![0];
    if (!token) return index;
    const after = rest[token.length];
    const tokenLooksLikePath = token.includes('.') || token.includes('\\') || token.includes('/');
    const tokenEndsAtSeparator = after === '\\' || after === '/';
    // `Program Files (x86)`：token 之后紧跟一个括号组，说明括号组仍是路径的一部分。
    const tokenPrecedesParenGroup = after === ' ' && rest[token.length + 1] === '(';
    if (!tokenLooksLikePath && !tokenEndsAtSeparator && !tokenPrecedesParenGroup) return index;

    index += 1;
  }
  return index;
}

/** 把 `startPattern` 命中的绝对路径整段替换为占位符。 */
function redactPaths(text: string, startPattern: RegExp, placeholder: string): string {
  const scanner = new RegExp(startPattern.source, 'g');
  let out = '';
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = scanner.exec(text)) !== null) {
    const start = match.index;
    const end = Math.max(findPathEnd(text, start + match[0].length), start + match[0].length);
    out += text.slice(cursor, start) + placeholder;
    cursor = end;
    scanner.lastIndex = end;
  }
  return out + text.slice(cursor);
}

export function sanitizeTaskText(text: string): string {
  return redactPaths(
    // `(?<![A-Za-z])`：防止把 `https://` 里的 `p:/` 当成盘符路径。
    redactPaths(text, /(?<![A-Za-z])[A-Za-z]:[\\/]/, '[路径已脱敏]'),
    /\/(?:Users|home|root)\//,
    '[路径已脱敏]',
  )
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[邮箱已脱敏]')
    .replace(/\b1[3-9]\d{9}\b/g, '[手机号已脱敏]')
    .replace(/\b\d{17}[\dXx]\b/g, '[证件号已脱敏]')
    .replace(/\b(?:sk|ghp|gho|xoxb)-[A-Za-z0-9_-]{8,}/g, '[密钥已脱敏]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/g, 'Bearer [已脱敏]');
}

/** 依据策略与输入类别决定本轮文本外发形态。 */
export function resolveEgressDecision(
  taskText: string,
  policy = getShadowEgressPolicy(),
  inputClass: ShadowInputClass = getShadowInputClass(),
): { decision: ShadowEgressDecision; taskPart: string } {
  let include = false;
  if (policy === 'sanitized_authorized') {
    include = inputClass === 'synthetic' || inputClass === 'sanitized';
  } else if (policy === 'synthetic_only') {
    include = inputClass === 'synthetic';
  }
  const sanitize = policy === 'sanitized_authorized';
  if (!include) {
    return {
      decision: { policy, inputClass, taskTextIncluded: false, taskTextMode: 'digest' },
      taskPart: digestText(taskText),
    };
  }
  const body = truncate(sanitize ? sanitizeTaskText(taskText) : taskText, MAX_STATE_CHARS);
  return {
    decision: {
      policy,
      inputClass,
      taskTextIncluded: true,
      taskTextMode: sanitize ? 'sanitized' : 'raw',
    },
    taskPart: body,
  };
}

export function buildShadowStateAndQuestions(snapshot: ShadowRoutingSnapshot): ShadowM1Inputs {
  const pluginLines = snapshot.pluginCandidatePool
    .map(p => `${p.id}（${p.description ?? p.id}）`)
    .join('，');

  const skillLines = snapshot.skillRouteShortlistIds?.length
    ? snapshot.skillRouteShortlistIds
      .map(id => {
        const entry = snapshot.skillIndex.find(s => s.id === id);
        return entry ? `${id}（${entry.description}）` : id;
      })
      .join('，')
    : '';

  const { decision, taskPart } = resolveEgressDecision(snapshot.taskText);
  const state = [
    `任务：${taskPart}`,
    `Plugin 候选：${pluginLines || '（无）'}。`,
    skillLines ? `Skill 候选（shortlist）：${skillLines}。` : '',
  ].filter(Boolean).join(' ');

  const questions: Record<string, unknown> = {};
  const pluginKeyMap: Record<string, string> = {};

  // 必要性判断独立于 shortlist：即使候选为空也能回答"这任务是否需要专用技能"。
  questions.task_skill_worthy = {
    type: 'noul',
    instructions: '完成该任务是否确实需要一个专用技能（Skill）来执行？0=不需要，1=需要。',
  };

  for (const candidate of snapshot.pluginCandidatePool as ShadowPluginCandidate[]) {
    const key = `plugin_${candidate.id}`;
    const desc = candidate.description ?? candidate.id;
    questions[key] = {
      type: 'noul',
      instructions: `完成这个任务是否确实需要 ${candidate.id}（${desc}）？`,
    };
    pluginKeyMap[key] = candidate.id;
  }

  if (snapshot.skillRouteShortlistIds?.length) {
    const criteria: Record<string, string> = {};
    for (const id of snapshot.skillRouteShortlistIds) {
      const entry = (snapshot.skillIndex as ShadowSkillCandidate[]).find(s => s.id === id);
      criteria[id] = entry?.description ?? id;
    }
    criteria.none = '没有匹配技能';
    questions.skill_choice = {
      type: 'choice',
      instructions: '仅从以下候选中选择最适合本任务的 Skill；均不适用选 none。',
      criteria,
    };
  }

  return { state, questions, pluginKeyMap, egress: decision };
}
