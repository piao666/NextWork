/**
 * 形态 B 步骤 3：能力描述 → 真实工具名解析。
 *
 * 设计依据：`E:\Nextwork\laya_in\tools\Laya接入工具调用链路_B形态详细设计.md`
 * §3.2.1（两段式解析）与 §4.2 改动 2b。
 *
 * ── 为什么不用引擎的 `scoreLexical`（设计文档的原方案，已证伪）──────────
 * `openclaw/src/agents/tool-search-ranking.ts` 是引擎内部的 BM25 实现，应用层
 * **无法引用**它：
 *   1. 仓库根的 `package.json` 没有 `openclaw` 依赖，`require.resolve('openclaw')`
 *      返回 `MODULE_NOT_FOUND`；
 *   2. `openclaw/src/agents/tool-search-ranking.ts` 首行 import
 *      `@openclaw/normalization-core/record-coerce`，该包只存在于
 *      `openclaw/node_modules/`，应用层的 `moduleResolution: node` 解析不到；
 *   3. `src/main` 下**没有任何**引擎源码 import 的先例（唯一的 `from 'openclaw'`
 *      是一个 `.test.ts` 里的 `import type`）。
 *
 * 因此本模块是**自包含**的：不 import 引擎、不 import 主进程其他模块，纯函数
 * 可离线单测。这也是 `layaTierChain` / `layaActiveRouter` 一直遵守的纪律。
 *
 * ── 为什么不直接实现 BM25 ─────────────────────────────────────────────
 * 这里的检索空间不是「上百个工具的完整目录」，而是「5 个能力 × 19 个关键词」
 * 对「该会话的工具清单」。BM25 的 IDF 项在这种小词表上退化成常数，长度归一化
 * 也只会让短描述的工具意外占优。**字段加权重叠**（工具名 3 分 / 标签 2 分 /
 * 描述 1 分）在这个规模上更可预测，也更容易解释「为什么推荐了它」。
 *
 * ── 为什么「匹配不到」优于「错配」──────────────────────────────────────
 * 设计文档 R9：错误地推荐一个不相关的工具，比不推荐更糟——模型会照着去调，
 * 然后失败得更彻底。所以本模块有一个**明确阈值**，低于它一律返回 `null`
 * （调用方据此降级成「只有类别 playbook」）。
 */

import type { AlternativeCapability } from './layaToolDiagnosis';

// ─────────────────────────────────────────────────────────────────────────
// 网关返回结构（本地类型定义；不 import 引擎的 EffectiveToolInventoryResult）
// ─────────────────────────────────────────────────────────────────────────

/**
 * `tools.effective` 返回的单条工具。
 *
 * 字段与引擎的 `EffectiveToolInventoryEntry` 同形，但只声明本模块用得到的部分
 * ——多声明会让引擎侧加字段时这里跟着漂移，少声明则编译期就能发现用法越界。
 */
export type EffectiveToolEntry = {
  id: string;
  label: string;
  description: string;
  source: 'core' | 'plugin' | 'channel' | 'mcp';
  /** 会话策略显式拒绝的工具。true 时不能作为替代建议。 */
  deniedBySession?: true;
  tags?: string[];
};

/** `tools.effective` 的完整返回（只声明本模块消费的字段）。 */
export type EffectiveToolInventory = {
  groups: ReadonlyArray<{
    id: string;
    tools: readonly EffectiveToolEntry[];
  }>;
};

// ─────────────────────────────────────────────────────────────────────────
// 能力 → 关键词组
// ─────────────────────────────────────────────────────────────────────────

/**
 * 每个能力对应的检索词。
 *
 * 与 `ALTERNATIVE_CAPABILITIES` 一一对应（`none` 故意不在此表——它是「没有
 * 下一步」，不需要解析成工具）。
 *
 * 词表纪律：
 *   - 只放**通用能力动词**，不放具体工具名。放 `tool_search` 会让本表变成
 *     设计文档 §3.2.1 明确否决的「静态白名单」，工具改名就失效；
 *   - 每个能力至少 2 个词，避免单一词造成的偶然命中；
 *   - 词必须能在真实工具描述里出现——`run_command` 的 `process` 对应引擎的
 *     `process` 工具，`search_web` 的 `browse` 对应 browser 系列；
 *   - **禁止通用后缀/前缀词**（`list` / `create` / `get` / `set` 这类）。它们
 *     会无差别命中 `agents_list` / `sessions_list` / `create_goal`，而真正的
 *     `ls` 工具分词是 `[ls]`——一个字都匹配不上。2026-11-13 灰度实测踩过：
 *     `read_file` 的 `list` 把 `agents_list` 选成了替代工具（R9 灾难）。
 */
export const CAPABILITY_KEYWORDS: Readonly<Record<Exclude<AlternativeCapability, 'none'>, readonly string[]>> = {
  // 删除 `list`（通用后缀，误配 *_list），补 `ls` / `find`（真实工具名）。
  read_file: ['read', 'file', 'files', 'contents', 'ls', 'grep', 'find'],
  // 删除 `create`（只命中 create_goal），write/edit/patch 已覆盖写语义。
  write_file: ['write', 'edit', 'patch', 'file', 'files'],
  // 补 `bash`（与 exec 并列的真实命令执行工具）。
  run_command: ['exec', 'command', 'commands', 'shell', 'process', 'run', 'bash'],
  search_web: ['web', 'search', 'fetch', 'browse', 'url', 'http'],
  search_tools: ['tool', 'tools', 'search', 'describe', 'catalog', 'schema'],
};

/**
 * 字段权重。
 *
 * `idExact`（整名相等）与 `id`（名字包含）必须分开：`read` 这个工具名**就是**
 * 「读」，而 `agents_list` 只是**后缀**碰巧是 `list`。两者语义强度差一个量级，
 * 同分会让「阈值」形同虚设——只要有一个词出现在 id 里就必然通过。
 */
const FIELD_WEIGHT = {
  /** 整个工具名等于关键词（`read` === `read`）—— 最强信号。 */
  idExact: 6,
  /** 工具名包含关键词（`agents_list` 含 `list`）—— 弱信号。 */
  id: 3,
  label: 2,
  description: 1,
} as const;

/**
 * 接受阈值。
 *
 * **4 的含义是「分数必须达到两次 id 包含，或一次整名命中」**：
 *   - 整名命中 `read` → 6 分 ✅
 *   - 两个词都在 id 里（如 `web_fetch` 同时含 `web` + `fetch`）→ 6 分 ✅
 *   - 单个后缀命中（`agents_list` 含 `list`）→ 3 分 ❌ 落选
 *
 * 阈值 3 时后两种无法区分，正是 2026-11-13 灰度误配的直接原因。
 *
 * 注意：修复后**仍会并列**（`ls` / `grep` / `find` 都是 6 分）。这不是缺陷——
 * 三者都是「读失败」的合理替代，随机选一个都能推进任务。R9 防的是「不相关」，
 * 不是「不唯一」。
 */
export const CAPABILITY_MATCH_THRESHOLD = 4;

// ─────────────────────────────────────────────────────────────────────────
// 分词
// ─────────────────────────────────────────────────────────────────────────

/**
 * 把标识符/描述切成小写词元。
 *
 * 三种切分都要做，缺一个就会漏掉真实工具名：
 *   - `write_file` → `write` / `file`（下划线）
 *   - `webSearch`  → `web` / `search`（camelCase）
 *   - `Read a file` → `read` / `a` / `file`（空白）
 */
export function tokenizeToolText(input: string): string[] {
  if (!input) return [];
  const out: string[] = [];
  for (const raw of input.split(/[^\p{L}\p{N}]+/u)) {
    if (!raw) continue;
    // 下划线/连字符已被上面的 split 吃掉；这里处理 camelCase 与 PascalCase。
    const parts = raw.split(/(?=[\p{Lu}])/u).filter(Boolean);
    for (const part of parts) {
      const lower = part.toLowerCase();
      if (lower) out.push(lower);
    }
    // 整词本身也要保留：`webSearch` 的整词命中同样有意义。
    const whole = raw.toLowerCase();
    if (whole && !out.includes(whole)) out.push(whole);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// 打分
// ─────────────────────────────────────────────────────────────────────────

/**
 * 单个工具对某个能力关键词组的得分。纯函数，可单独测试。
 *
 * 计分规则（同词只取最高字段权重，不累加）：
 *   - 工具名**整名等于**关键词 → 6 分（`read` === `read`）
 *   - 否则工具名**包含**关键词 → 3 分（`agents_list` 含 `list`）
 *   - 否则 `label` 包含 → 2 分
 *   - 否则 `description`（或 `tags`）包含 → 1 分
 *
 * 为什么同词只算一次：`read_file` 的 id 和 label 常常都是同一个词，累加会
 * 让「名字里就写着」的工具把分数堆到无法区分真假命中。
 *
 * 为什么整名与包含要分档：`read` 整个名字就是「读」，`agents_list` 只是后缀
 * 碰巧是 `list`。同分时阈值无法区分强弱，任何 `*_list` 都会通过（2026-11-13
 * 灰度实测：`read_file` 解析出了 `agents_list`）。
 */
export function scoreCapabilityMatch(
  entry: EffectiveToolEntry,
  keywords: readonly string[],
): number {
  const idWhole = entry.id.trim().toLowerCase();
  const idTokens = new Set(tokenizeToolText(entry.id));
  const labelTokens = new Set(tokenizeToolText(entry.label ?? ''));
  const descriptionTokens = new Set([
    ...tokenizeToolText(entry.description ?? ''),
    ...(entry.tags ?? []).flatMap((tag) => tokenizeToolText(tag)),
  ]);

  let score = 0;
  for (const keyword of keywords) {
    if (idWhole === keyword) {
      score += FIELD_WEIGHT.idExact;
    } else if (idTokens.has(keyword)) {
      score += FIELD_WEIGHT.id;
    } else if (labelTokens.has(keyword)) {
      score += FIELD_WEIGHT.label;
    } else if (descriptionTokens.has(keyword)) {
      score += FIELD_WEIGHT.description;
    }
  }
  return score;
}

// ─────────────────────────────────────────────────────────────────────────
// 主入口
// ─────────────────────────────────────────────────────────────────────────

export type CapabilityResolution = {
  /** 解析出的工具名；null = 未命中（调用方降级）。 */
  toolName: string | null;
  /** 最高分（诊断用；未命中时为 0）。 */
  score: number;
  /** 是否因为分数低于阈值被拒（与「无候选」区分开，便于观测）。 */
  rejectedBelowThreshold: boolean;
};

/**
 * 从运行时工具清单里为某个能力挑一个工具。
 *
 * 过滤规则（顺序有意义）：
 *   1. 剔除 `source === 'channel'`（通道工具不是「替代执行」的语义）；
 *   2. 剔除 `deniedBySession === true`（会话策略已拒绝，推荐了也调不了）；
 *   3. 剔除 `excludedToolName`（失败的那个工具本身不能再被推荐）；
 *   4. 按得分降序，同分保持清单原序（稳定，便于复现）；
 *   5. 最高分低于阈值 → 返回 null。
 *
 * **永不抛异常**：清单形态异常（groups 非数组等）一律当作空清单。
 */
export function resolveCapabilityTool(
  inventory: EffectiveToolInventory | null | undefined,
  capability: AlternativeCapability | null | undefined,
  options?: { excludedToolName?: string | null },
): CapabilityResolution {
  const none: CapabilityResolution = {
    toolName: null,
    score: 0,
    rejectedBelowThreshold: false,
  };
  if (!capability || capability === 'none') return none;
  const keywords = CAPABILITY_KEYWORDS[capability];
  if (!keywords || keywords.length === 0) return none;

  const groups = Array.isArray(inventory?.groups) ? inventory.groups : [];
  const excluded = (options?.excludedToolName ?? '').trim().toLowerCase();

  const candidates: Array<{ entry: EffectiveToolEntry; score: number }> = [];
  for (const group of groups) {
    const tools = Array.isArray(group?.tools) ? group.tools : [];
    for (const entry of tools) {
      if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) continue;
      if (entry.source === 'channel') continue;
      if (entry.deniedBySession === true) continue;
      if (excluded && entry.id.trim().toLowerCase() === excluded) continue;
      const score = scoreCapabilityMatch(entry, keywords);
      if (score > 0) candidates.push({ entry, score });
    }
  }

  if (candidates.length === 0) return none;

  // 稳定排序：同分保持清单原序（Array.prototype.sort 在 V8 上稳定，但显式
  // 记录意图，避免将来被换成 toSorted 时依赖变化）。
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0]!;
  if (best.score < CAPABILITY_MATCH_THRESHOLD) {
    return { toolName: null, score: best.score, rejectedBelowThreshold: true };
  }
  return { toolName: best.entry.id, score: best.score, rejectedBelowThreshold: false };
}
