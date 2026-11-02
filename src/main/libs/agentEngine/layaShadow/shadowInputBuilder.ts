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
 */
export function sanitizeTaskText(text: string): string {
  return text
    .replace(/[A-Za-z]:\\[^\s，。；、）)"']+/g, '[路径已脱敏]')
    .replace(/\/(?:Users|home|root)\/[^\s，。；、）)"']+/g, '[路径已脱敏]')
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
