// Workshop frontmatter helpers parse generated skill metadata before saving drafts.
import { extractFrontmatterBlock } from "../../../packages/markdown-core/src/frontmatter.js";
import { parseSkillFrontmatter } from "../loading/frontmatter.js";

type ProposalFrontmatter = {
  name: string;
  description: string;
};

// JSON strings are valid YAML scalars and avoid ad hoc escaping.
function yamlScalar(value: string): string {
  return JSON.stringify(value);
}

/**
 * 修订依据段的标题。`goal` / `evidence` 在库里是独立字段，历史上**不进 PROPOSAL.md**
 * ⇒ 修订若只改这两个字段，draft 正文与上一版逐字节相同，apply 到 SKILL.md 也是空操作
 * （2026-10-28 现场：用户写 test1，模型塞进 evidence，看板/技能页两处都看不到改动）。
 * 现在这段会随正文一起渲染，apply 时经 stripProposalFrontmatterForSkill 原样进 SKILL.md。
 */
const REVISION_CONTEXT_HEADING = "## 修订依据";

/**
 * 把正文里已有的修订依据段剥掉（含标题行的前置换行），避免每次修订越堆越长。
 *
 * 【2026-12-04】导出给评分用（算法定案）：8 维静态评分只评技能正文，
 * 这一段是引擎写给用户看的说明，不算技能内容 —— 不剥掉的话，它的有无和长短会让
 * 「整体架构」「反例与黑名单」这类维度的分数跟着变，「本次已优化 N 个维度」里的 N 就不准了。
 * ⚠️ 只在评分时剥。提案正文、采纳后写进 SKILL.md 的内容都照旧带着这一段（10-28 的用途不变）。
 * 只认 `## 修订依据\n`（标题独占一行）。正文里恰好出现同样的标题时也会被剥掉，
 * 这种情况极少，且只影响评分输入，不影响提案内容。
 */
export function stripRevisionContextSection(body: string): string {
  const headingIndex = body.indexOf(`${REVISION_CONTEXT_HEADING}\n`);
  if (headingIndex < 0) {
    return body;
  }
  return body.slice(0, headingIndex).replace(/\n+$/, "\n");
}

/** 修订依据段：goal 与 evidence 各占一小段，两者都空时不渲染。 */
function renderRevisionContextSection(goal?: string, evidence?: string): string {
  const parts = [
    goal ? `**目标**：${goal}` : "",
    evidence ? `**依据**：${evidence}` : "",
  ].filter(Boolean);
  return parts.length === 0 ? "" : `${REVISION_CONTEXT_HEADING}\n\n${parts.join("\n\n")}\n`;
}

/** Renders proposal markdown while preserving allowed original frontmatter fields. */
export function renderProposalMarkdown(params: {
  name: string;
  description: string;
  content: string;
  fallbackFrontmatterContent?: string;
  version?: string;
  date?: string;
  /** 修订目标。与 evidence 一起渲染成正文末尾的「修订依据」段。 */
  goal?: string;
  /** 修订依据（模型的说明 / 用户诉求的转写）。同上。 */
  evidence?: string;
}): string {
  const originalFrontmatter =
    extractFrontmatterBlock(params.content)?.block ??
    (params.fallbackFrontmatterContent
      ? extractFrontmatterBlock(params.fallbackFrontmatterContent)?.block
      : undefined);
  const keptFrontmatter = originalFrontmatter
    ? filterFrontmatterBlock(originalFrontmatter, [
        "name",
        "description",
        "status",
        "version",
        "date",
      ])
    : "";
  const extracted = extractFrontmatterBlock(params.content);
  const rawBody = (extracted?.body ?? normalizeNewlines(params.content)).trimStart();
  // 每次修订都先剥旧的依据段再重渲染，否则 v3、v4… 会把这一段一层层叠上去。
  const body = stripRevisionContextSection(rawBody);
  const version = params.version ?? "v1";
  const date = params.date ?? new Date().toISOString();
  const frontmatter = [
    `name: ${yamlScalar(params.name)}`,
    `description: ${yamlScalar(params.description)}`,
    "status: proposal",
    `version: ${yamlScalar(version)}`,
    `date: ${yamlScalar(date)}`,
    keptFrontmatter,
  ]
    .filter(Boolean)
    .join("\n");
  const revisionContext = renderRevisionContextSection(params.goal, params.evidence);
  // 依据段拼在正文末尾、单个尾换行内（`body` 已由上层 trim，这里补一个空行分隔）。
  const bodyWithContext = revisionContext ? `${body.replace(/\n+$/, "")}\n\n${revisionContext}` : body;
  const markdown = `---\n${frontmatter}\n---\n\n${bodyWithContext}`;
  return markdown.endsWith("\n") ? markdown : `${markdown}\n`;
}

export function readProposalFrontmatter(content: string): ProposalFrontmatter | null {
  const frontmatter = parseSkillFrontmatter(content);
  const name = frontmatter.name?.trim();
  const description = frontmatter.description?.trim();
  const status = frontmatter.status?.trim().toLowerCase();
  if (!name || !description || status !== "proposal") {
    return null;
  }
  return { name, description };
}

export function stripProposalFrontmatterForSkill(content: string): string {
  const normalized = normalizeNewlines(content);
  const extracted = extractFrontmatterBlock(normalized);
  if (!extracted) {
    return normalized.endsWith("\n") ? normalized : `${normalized}\n`;
  }

  const body = extracted.body.replace(/^\n+/, "");
  const keptLines = extracted.block
    .split("\n")
    .filter((line) => {
      const key = line.match(/^([\w-]+):/)?.[1]?.toLowerCase();
      return key !== "status" && key !== "version" && key !== "date";
    })
    .join("\n")
    .trim();

  const result = keptLines ? `---\n${keptLines}\n---\n\n${body}` : body;
  return result.endsWith("\n") ? result : `${result}\n`;
}

function filterFrontmatterBlock(block: string, keysToDrop: readonly string[]): string {
  const drop = new Set(keysToDrop.map((key) => key.toLowerCase()));
  const lines = block.split("\n");
  const kept: string[] = [];
  let dropping = false;

  for (const line of lines) {
    const key = line.match(/^([\w-]+):/)?.[1]?.toLowerCase();
    if (key) {
      dropping = drop.has(key);
    }
    if (!dropping) {
      kept.push(line);
    }
  }

  return kept.join("\n").trim();
}

function normalizeNewlines(content: string): string {
  return content
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}
