import { net } from 'electron';

import type { TurnSkillIndexEntry } from '../../../shared/skillRouting';

export type { TurnSkillIndexEntry } from '../../../shared/skillRouting';

export type RouteTurnSkillOptions = {
  prompt: string;
  candidates: TurnSkillIndexEntry[];
  port: number;
  model: string;
  extraBody?: Record<string, unknown>;
  timeoutMs?: number;
  fetchFn?: typeof net.fetch;
};

export type ShortlistTurnSkillsOptions = Omit<RouteTurnSkillOptions, 'candidates'> & {
  index: readonly TurnSkillIndexEntry[];
};

const DEFAULT_ROUTE_TIMEOUT_MS = 2_500;
const MAX_CANDIDATES = 3;
const MAX_DESCRIPTION_CHARS = 320;

const SHORTLIST_PROMPT = `You shortlist Skills for a later conservative routing decision.
Read only the supplied lightweight Skill index. Each entry contains id, name, and description.
Return the 1-3 most relevant candidate ids for the current user request.
Return an empty list for ordinary questions, general chat, requests merely asking about Skills, or when no Skill clearly matches.
Match across languages by meaning, not only exact words. Respect exclusions such as "do not use" in descriptions.
Output JSON only: {"candidateIds":["id"]} or {"candidateIds":[]}.`;

const ROUTER_PROMPT = `你是 Skill 路由器。You are a Skill router.
候选 Skill 来自已启用技能索引。只要候选名称或简介能够执行用户要求的任务，就必须选择它。
If a candidate name or description can perform the requested task, you MUST select it.
不要因为执行模型当前还没有工具而拒绝，因为选中 Skill 后才会加载工具和完整说明。
Do not reject because tools are not currently visible; selecting the Skill loads them.
用户没有说出 Skill 名称、语气随意、要求检查或分析附件，都不是拒绝理由。
Only return null for ordinary conversation, a knowledge question needing no candidate, a question about Skills, or when every candidate is unrelated.
遵守简介中的排除条件。Respect exclusions such as "do not use" in descriptions.
不要回答用户的任务。Do not answer the user task.
严格只输出 JSON：{"skillId":"candidate-id"} 或 {"skillId":null}。Output JSON only.`;

function extractFirstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth++;
    else if (character === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, index + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function requestRouterJson(
  options: Omit<RouteTurnSkillOptions, 'candidates'>,
  systemPrompt: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_ROUTE_TIMEOUT_MS);
  try {
    const response = await (options.fetchFn ?? net.fetch)(
      `http://127.0.0.1:${options.port}/v1/chat/completions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: options.model,
          ...(options.extraBody ?? {}),
          enable_thinking: false,
          stream: false,
          temperature: 0,
          max_tokens: 128,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify(input) },
          ],
        }),
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      // 非 2xx 与「模型判无匹配」原本都走 return null → 调用方落成空候选，日志里
      // 只剩一句 `Candidates none.`，分不清是路由坏了还是真没匹配（见 catch 块注释）。
      console.warn('[SkillRouter] router request returned', response.status, '; treating as no match.');
      return null;
    }
    const payload = await response.json() as {
      choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
    };
    const message = payload.choices?.[0]?.message;
    const content = [message?.content, message?.reasoning_content]
      .filter((value): value is string => typeof value === 'string')
      .join('\n');
    return extractFirstJsonObject(content);
  } catch (error) {
    // ⚠️ 这里必须留痕。2026-10-21 查「我是谁？我有企业管理权限吗？」答不出来时，
    // 主日志只有 `[SkillRouter] routing completed. Candidates none. Selected none.`
    // —— 超时 / 连接失败 / JSON 解析失败全都被这个 catch 吞成 null，而
    // shortlistTurnSkills 又把 null 映射成 []，于是「路由调用挂了」与「模型确实
    // 判无匹配」在日志里长得一模一样，只能靠 Elapsed 反推（那次 1636ms = 300ms
    // 错开 + 约 1.3s 短名单，远在 2000ms 预算内 → 排除超时）。返回值保持 null
    // （调用方 fail-open，不因路由失败阻断本轮），只是把原因沉到日志里。
    console.warn('[SkillRouter] router request failed; treating as no match.', error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function shortlistTurnSkills(
  options: ShortlistTurnSkillsOptions,
): Promise<TurnSkillIndexEntry[]> {
  if (!options.prompt.trim() || options.index.length === 0 || !options.port || !options.model.trim()) {
    return [];
  }
  const index = options.index.map(entry => ({
    id: entry.id,
    name: entry.name.replace(/\s+/g, ' ').trim(),
    description: entry.description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION_CHARS),
  }));
  const parsed = await requestRouterJson(options, SHORTLIST_PROMPT, {
    request: options.prompt,
    skills: index,
  });
  // 空列表是「模型判无匹配」的唯一合法形态，必须与上面几种失败区分开：只有走到
  // 这里、且 parsed 非 null，才说明短名单真的看过索引后回了空。
  if (!Array.isArray(parsed?.candidateIds)) {
    console.warn(
      '[SkillRouter] shortlist reply carried no candidateIds array; treating as no candidates.',
      parsed === null ? '(no JSON parsed)' : JSON.stringify(parsed).slice(0, 200),
    );
    return [];
  }

  const indexById = new Map(index.map(entry => [entry.id, entry]));
  const seen = new Set<string>();
  const candidates: TurnSkillIndexEntry[] = [];
  for (const value of parsed.candidateIds) {
    if (typeof value !== 'string' || seen.has(value)) continue;
    const entry = indexById.get(value);
    if (!entry) continue;
    seen.add(value);
    candidates.push(entry);
    if (candidates.length === MAX_CANDIDATES) break;
  }
  return candidates;
}

function validateSelection(
  parsed: { skillId?: unknown } | null,
  candidates: readonly TurnSkillIndexEntry[],
): string | null {
  if (!parsed || parsed.skillId === null) return null;
  if (typeof parsed.skillId !== 'string') return null;
  return candidates.some(candidate => candidate.id === parsed.skillId) ? parsed.skillId : null;
}

export async function routeTurnSkill(options: RouteTurnSkillOptions): Promise<string | null> {
  const candidates = options.candidates.slice(0, MAX_CANDIDATES);
  if (!options.prompt.trim() || candidates.length === 0 || !options.port || !options.model.trim()) {
    return null;
  }

  const parsed = await requestRouterJson(options, ROUTER_PROMPT, {
    request: options.prompt,
    candidates,
  });
  return validateSelection(parsed, candidates);
}
