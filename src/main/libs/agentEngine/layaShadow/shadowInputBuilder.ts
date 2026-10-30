/**
 * Shadow input construction: builds the M1 state and question pack from a
 * frozen routing-decision snapshot. State contains only the task text digest
 * and the candidate list — never system context, history, attachments,
 * tokens, file paths, or tool results.
 *
 * Input-minimization red lines (V3 §5.3):
 *   - state = transformed effectivePrompt + candidate IDs+descriptions ONLY
 *   - questions = per-plugin noul + per-shortlist choice, one pack, one round
 */
import type { ShadowPluginCandidate, ShadowRoutingSnapshot, ShadowSkillCandidate } from './types';

const MAX_STATE_CHARS = 2_000;

export interface ShadowM1Inputs {
  state: string;
  questions: Record<string, unknown>;
  pluginKeyMap: Record<string, string>;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + '…[truncated]';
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

  const state = [
    `任务：${truncate(snapshot.taskText, MAX_STATE_CHARS)}`,
    `Plugin 候选：${pluginLines || '（无）'}。`,
    skillLines ? `Skill 候选（shortlist）：${skillLines}。` : '',
  ].filter(Boolean).join(' ');

  const questions: Record<string, unknown> = {};
  const pluginKeyMap: Record<string, string> = {};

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

  return { state, questions, pluginKeyMap };
}
