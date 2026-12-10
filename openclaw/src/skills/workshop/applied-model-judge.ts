import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
/**
 * 2026-11-17 技能自进化 S1：applied 判定的纯函数层。
 *
 * 背景（算法方案 §1.1）：`skill.used` 是 **read 口径** —— 模型为了挑技能连读 5 个
 * SKILL.md 只用 1 个，5 个全记成「使用」，自进化计数基础失真。本模块负责在 run
 * 结束时刻，把「read 锚点之后到底有没有照着技能干活」交给模型判定。
 *
 * 三个输入（算法方案原文）：
 *   1. 本 run 触发了 skill.used 的所有 skill 的完整 SKILL.md 原文（每个 ≤10k chars）
 *   2. 每技能**各自第一个** read 的调用序号（锚点）
 *   3. 锚点之后的全部工具调用序列（toolName + arguments，产出类工具额外截前 200 chars）
 *
 * 模型**单次请求**判全部技能（算法 A2），输出 `applied` / `read-only` 逐技能结论。
 *
 * 本文件只做纯函数：截序列、构造 prompt、解析结论。模型调用与落库在
 * `applied-judge-runner.ts` / `curator.writeSkillUsageAppliedVerdicts`。
 */
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";

/** 每份 SKILL.md 的最大注入字符数（算法方案 §1.1 原文「每个 ≤10k chars」）。 */
export const APPLIED_JUDGE_MAX_SKILL_CHARS = 10_000;

/** 产出类工具的参数内容截取上限（算法方案 §1.1 原文「额外截取前 200 chars」）。 */
export const APPLIED_JUDGE_OUTPUT_TOOL_CHARS = 200;

/**
 * 产出类工具 → 需要截取的参数字段。
 *
 * ⚠️ 2026-11-17 落地纪律（用户拍板「字段和现有不兼容就按现有代码来」）：
 * 算法答复里写的是 `write` / `edit` / `append` / `task_create` / `send_message`，
 * 但仓库里 `append` / `task_create` / `send_message` **不存在**，`edit` 的参数是
 * `edits[].newText` 而不是顶层 `new_string`。这里按真实工具名与参数结构落：
 *   - `write`   → `content`（真实，`agent-tools.params.ts` REQUIRED_PARAM_GROUPS.write）
 *   - `edit`    → `edits[].newText`（真实，EditReplacement = { oldText, newText }）
 *   - `create_goal` / `update_goal` → `description`（真实，tools/goal-tools.ts）
 *   - `message` → `content`（真实，tools/message-tool-execution.ts:305）
 */
const OUTPUT_TOOL_CONTENT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  write: ["content"],
  edit: ["edits"],
  create_goal: ["description"],
  update_goal: ["description"],
  message: ["content"],
};

export type AppliedJudgeToolStep = {
  /** 工具调用在整个 run 内的序号（1 起，与锚点同量纲）。 */
  ordinal: number;
  toolName: string;
  /** 精简后的参数摘要（产出类工具已按字段截断）。 */
  argumentsSummary: string;
};

/** 从 run 结束时的消息快照里提取出的原始工具调用（未截断，锚点匹配用）。 */
export type AppliedJudgeToolCall = {
  ordinal: number;
  toolName: string;
  args: unknown;
};

/**
 * 从 run 结束时的 `messages` 快照里按出现顺序提取全部工具调用。
 *
 * 只取 assistant 消息里的 `toolCall` 块 —— 算法 §1.1 明确「不传 user/assistant 对话
 * 文本」；thinking 块留给 S3 定向回溯，判定链路不需要。
 *
 * 序号按工具调用在消息里的出现顺序自然编号（1 起），与 `recordRunSkillUsage` 的
 * `toolCallOrdinal` 是两套独立编号 —— 判定链路只在自己的序列内自洽，不与落库侧对齐。
 */
export function extractToolCalls(messages: readonly unknown[]): AppliedJudgeToolCall[] {
  const calls: AppliedJudgeToolCall[] = [];
  for (const message of messages) {
    if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) {
      continue;
    }
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== "toolCall") {
        continue;
      }
      calls.push({
        ordinal: calls.length + 1,
        toolName: typeof block.name === "string" ? block.name : "unknown",
        args: block.arguments,
      });
    }
  }
  return calls;
}

/** 回复文本在判定 prompt 里的长度上限：判定只需要看「有没有体现技能要求」，不需要全文。 */
export const APPLIED_JUDGE_MAX_REPLY_CHARS = 6_000;

/**
 * 【2026-12-09 算法口径】取出模型的回复文本（assistant 消息里的 text 块），按出现顺序拼接。
 *
 * 只在「读取技能之后没有任何工具调用」时才会被放进判定 prompt（见
 * `buildAppliedJudgePrompt`）。有工具调用的轮次维持原口径，不看回复。
 *
 * thinking 块不取：那是模型的内部推理，不是给用户的内容。
 */
export function extractReplyText(messages: readonly unknown[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) {
      continue;
    }
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== "text") {
        continue;
      }
      const text = typeof block.text === "string" ? block.text.trim() : "";
      if (text) {
        parts.push(text);
      }
    }
  }
  return parts.join("\n\n");
}

/**
 * 技能文件路径的两种等价形态：`path.resolve` 后的原样，以及解链接后的真实路径。
 *
 * 为什么两种都要留：真实路径解析不出来（文件已删、无权限）时 `realpath` 会抛，
 * 这时只有原样形态可用；解析得出时两条形态指向同一文件，都算命中。
 *
 * 统一规整成「平台分隔符 + 小写（仅 Windows）」：模型写路径时分隔符与盘符大小写
 * 都不稳定（同一个文件日志里出现过 `C:\…`、`C:/…`、`~/…` 三种写法），而文件系统
 * 对分隔符与大小写（Windows）不敏感 —— 比对必须跟上，否则字面不等就误判成没读过。
 */
function skillPathForms(value: string): readonly string[] {
  const normalize = (candidate: string): string => {
    const unified = candidate.split(/[\\/]+/).join(path.sep);
    return process.platform === "win32" ? unified.toLowerCase() : unified;
  };
  const resolved = normalize(path.resolve(value));
  try {
    const real = normalize(realpathSync(resolved));
    return real === resolved ? [resolved] : [resolved, real];
  } catch {
    return [resolved];
  }
}

/**
 * 把模型写的 read 路径规整成绝对路径 —— 与记账侧 `resolveRelativeToolPath` 同口径。
 *
 * `~` / `~/…` 展开：模型常写 `~/AppData/…`，`path.resolve` 不认 `~`，会把它当成
 * 相对当前目录的普通目录名，永远对不上任何技能文件。
 */
function expandHomePrefixedPath(value: string): string {
  if (value === "~") {
    return homedir();
  }
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(homedir(), value.slice(2));
  }
  return value;
}

/**
 * 找到某个技能在本 run 内**第一个** read 的调用序号（锚点）；没读过返回 `undefined`。
 *
 * 算法 A1：每技能取各自第一个 read。
 *
 * 【2026-12-07】比对口径与记账侧（`findSkillUsageMatch`）对齐。此前这里只做
 * `path.resolve(read.path) === path.resolve(skillFile)` 的字面比对，而同一个技能
 * 文件在本产品里有两条等价路径：技能根目录 `<userData>/SKILLs/<name>/SKILL.md`
 * 与工作区里的链接路径 `<workspace>/skills/<name>/SKILL.md`。记账侧两种都认，
 * 这里不认 ⇒ 记账成功、判定却被 `noReadAnchor` 跳过，使用记录永久停在未判定，
 * 技能永远凑不够确认会话数（Win 测试机现场：`hot-drama-query` / `film-review`
 * 10 次读取全部跳过，工坊「已审阅」数不再增长）。
 */
export function resolveSkillReadAnchorOrdinal(
  calls: readonly AppliedJudgeToolCall[],
  skillFile: string | undefined,
): number | undefined {
  const target = skillFile?.trim();
  if (!target) {
    return undefined;
  }
  const normalizedTargets = skillPathForms(expandHomePrefixedPath(target));
  for (const call of calls) {
    if (call.toolName !== "read" || !isRecord(call.args)) {
      continue;
    }
    const rawPath = call.args.path;
    if (typeof rawPath !== "string" || !rawPath.trim()) {
      continue;
    }
    const readForms = skillPathForms(expandHomePrefixedPath(rawPath.trim()));
    // 两边各取「原样 + 真实路径」做交集：任一形态相等即同一个文件。
    if (readForms.some((form) => normalizedTargets.includes(form))) {
      return call.ordinal;
    }
  }
  return undefined;
}

/** 把原始工具调用渲染成判定 prompt 用的步骤列表（产出类工具按字段截断）。 */
export function renderToolSteps(calls: readonly AppliedJudgeToolCall[]): AppliedJudgeToolStep[] {
  return calls.map((call) => ({
    ordinal: call.ordinal,
    toolName: call.toolName,
    argumentsSummary: summarizeToolArguments(call.toolName, call.args),
  }));
}

export type AppliedJudgeSkill = {
  /** 技能 key（归一化后的名字，与 `skill_usage_sessions.skill_file` 的归属技能一致）。 */
  skillKey: string;
  /** 判定用的技能显示名（回写 evidence 用）。 */
  skillName: string;
  /** 完整 SKILL.md 原文（调用方负责 ≤ APPLIED_JUDGE_MAX_SKILL_CHARS 截断）。 */
  skillContent: string;
  /** 该技能在本 run 内**第一个** read 的调用序号（锚点）。 */
  readAnchorOrdinal: number;
};

export function summarizeToolArguments(toolName: string, args: unknown): string {
  if (!isRecord(args)) {
    return safeStringify(args);
  }
  const fields = OUTPUT_TOOL_CONTENT_FIELDS[toolName];
  if (!fields) {
    // 非产出类工具：整份参数 JSON（已在调用方按整体预算截断）。
    return safeStringify(args);
  }
  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!fields.includes(key)) {
      summary[key] = value;
      continue;
    }
    if (key === "edits" && Array.isArray(value)) {
      // edit 的 edits 是替换数组：截每条 newText，oldText 只留是否存在的标记。
      summary[key] = value.map((entry) =>
        isRecord(entry)
          ? {
              ...(typeof entry.oldText === "string" ? { oldTextMatched: true } : {}),
              ...(typeof entry.newText === "string"
                ? { newText: truncateUtf16Safe(entry.newText, APPLIED_JUDGE_OUTPUT_TOOL_CHARS) }
                : {}),
            }
          : entry,
      );
      continue;
    }
    summary[key] =
      typeof value === "string" ? truncateUtf16Safe(value, APPLIED_JUDGE_OUTPUT_TOOL_CHARS) : value;
  }
  return safeStringify(summary);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * 截取某个技能 read 锚点**之后**的工具调用序列（算法 A1：每技能取各自第一个 read）。
 *
 * 为什么不取最后一个 read（算法原文）：执行中可能有重读 —— 取最后一个会丢掉
 * 第一次读之后真正执行技能的那一段，把 applied 误判成 read-only。
 *
 * 取第一个 read 的代价是窗口里会混入其他技能的调用噪声；但模型手里有各技能的
 * SKILL.md 全文对照，能自行区分归属 —— 丢 evidence 比窗口大更严重。
 */
export function sliceToolStepsAfterAnchor(
  steps: readonly AppliedJudgeToolStep[],
  readAnchorOrdinal: number,
): AppliedJudgeToolStep[] {
  return steps.filter((step) => step.ordinal > readAnchorOrdinal);
}

function renderSteps(steps: readonly AppliedJudgeToolStep[]): string {
  if (steps.length === 0) {
    return "[no tool calls after the skill read]";
  }
  return steps
    .map((step) => `[call #${step.ordinal}] ${step.toolName} ${step.argumentsSummary}`)
    .join("\n");
}

/**
 * 【2026-12-09 算法口径】读取技能之后没有任何工具调用时，改用模型的回复文本作为判定依据。
 *
 * 背景：有的技能（写诗、写文案、总结、翻译等）读完 SKILL.md 后是直接在回复里作答的，
 * 全程不调用工具。原判定只看「read 之后的工具调用」，对这类技能恒为
 * `[no tool calls after the skill read]`，只能判 read-only —— 测试机上诗词技能
 * 当天 8 次使用全部被判为未应用，确认会话数始终是 0，进不了审阅池。
 *
 * 只在「该技能读取后没有工具调用」时才加回复文本。有工具调用的技能维持原口径，
 * 不让它因为回复内容而被误判成 applied。
 */
const REPLY_ONLY_VERDICT_RULE =
  "- 若某技能的工具调用序列是 [no tool calls after the skill read]，则以「模型回复」代替工具调用来判断：" +
  "回复内容体现了该技能要求的格式、结构、术语或表达方式（如三版对比、格律说明、指定字段）即 applied；" +
  "回复与该技能要求无关，或技能只是被读到而未按其要求作答，则 read-only。";

/**
 * 构造单次判定 prompt（算法 A2：一次请求判全部技能）。
 *
 * 输出契约（模型必须逐行回答）：
 * ```
 * <skillKey>: applied
 * <skillKey>: read-only
 * ```
 * 解析在 `parseAppliedVerdicts`，两处必须同步改。
 *
 * `replyText`（可选）：模型的回复文本。只在有技能「读取后没有工具调用」时才会被放进
 * prompt（见 `REPLY_ONLY_VERDICT_RULE`）；没有这种技能时传了也不会用。
 */
export function buildAppliedJudgePrompt(params: {
  skills: readonly (AppliedJudgeSkill & { toolSteps: readonly AppliedJudgeToolStep[] })[];
  replyText?: string;
}): string {
  const sections: string[] = ["本 run 中 read 了以下技能。请判断每个技能是否被**真正应用**。", ""];
  for (const [index, skill] of params.skills.entries()) {
    sections.push(
      `===== 技能 ${index + 1}：${skill.skillKey} 正文 =====`,
      truncateUtf16Safe(skill.skillContent, APPLIED_JUDGE_MAX_SKILL_CHARS),
      "",
    );
  }
  for (const [index, skill] of params.skills.entries()) {
    sections.push(
      `===== 技能 ${index + 1}（${skill.skillKey}）read 锚点之后的工具调用序列 =====`,
      renderSteps(skill.toolSteps),
      "",
    );
  }
  // 回复文本只对「读取后没有工具调用」的技能有意义；没有这种技能时不放进 prompt，
  // 避免有工具调用的技能被回复内容带偏。
  const hasReplyOnlySkill = params.skills.some((skill) => skill.toolSteps.length === 0);
  const replyText = params.replyText?.trim() ?? "";
  if (hasReplyOnlySkill && replyText) {
    sections.push(
      "===== 模型回复（本轮 assistant 输出的正文，不含思考过程）=====",
      truncateUtf16Safe(replyText, APPLIED_JUDGE_MAX_REPLY_CHARS),
      "",
    );
  }
  sections.push(
    "===== 判定要求 =====",
    "",
    "判断依据：",
    "- applied：后续工具调用镜像了该技能的步骤。包括：",
    "  -- concrete 型技能：命令名、文件路径出现在工具调用中；",
    "  -- prose/guidance 型技能：工具调用的输出内容体现了技能要求的格式、术语、表达方式（如「中文表头」「两位小数」「三段总结」「原值-新值-来源」等）。",
    "- read-only：后续工具调用走了完全不同的路径，与所有已读技能均无实质匹配。",
    ...(hasReplyOnlySkill && replyText ? [REPLY_ONLY_VERDICT_RULE] : []),
    "",
    "只输出判定结论，每行一个技能，格式严格如下（技能 key 原样照抄）：",
    ...params.skills.map((skill) => `${skill.skillKey}: { applied | read-only }`),
  );
  return sections.join("\n");
}

export type AppliedVerdict = "applied" | "read-only";

/**
 * 解析模型输出（容错：大小写、多余标点、前后空白、`**applied**` 之类的强调）。
 *
 * 返回 Map<skillKey, verdict>；未在模型输出里出现的技能**不出现在结果里** ——
 * 调用方按「未判定」处理（保持 pending），不做乐观假设。
 */
export function parseAppliedVerdicts(
  rawModelOutput: string,
  expectedSkillKeys: readonly string[],
): Map<string, AppliedVerdict> {
  const verdicts = new Map<string, AppliedVerdict>();
  if (!rawModelOutput.trim() || expectedSkillKeys.length === 0) {
    return verdicts;
  }
  const normalizedKeys = new Map(expectedSkillKeys.map((key) => [key.toLowerCase(), key]));
  for (const rawLine of rawModelOutput.split(/\r?\n/)) {
    // 剥离行首列表符号（- * + 1. 之类）与 markdown 强调、引号。
    const line = rawLine
      .replace(/^\s*(?:[-*+]|\d+[.)])\s*/, "")
      .replace(/[*_`"'`]/g, "")
      .trim();
    if (!line) {
      continue;
    }
    const separator = line.indexOf(":");
    if (separator <= 0) {
      continue;
    }
    const rawKey = line.slice(0, separator).trim();
    const rawVerdict = line
      .slice(separator + 1)
      .trim()
      .replace(/[{}]/g, "")
      .trim()
      .toLowerCase();
    const skillKey = normalizedKeys.get(rawKey.toLowerCase());
    if (!skillKey || verdicts.has(skillKey)) {
      continue;
    }
    if (rawVerdict === "applied") {
      verdicts.set(skillKey, "applied");
      continue;
    }
    // `read-only` / `readonly` / `read only` 都认。
    if (/^read[\s-]*only$/.test(rawVerdict)) {
      verdicts.set(skillKey, "read-only");
    }
  }
  return verdicts;
}

/** DB 里 `applied_status` 的取值（NULL = pending，不落这个联合）。 */
export type AppliedStatus = "confirmed" | "read-only";

/** 判定结论 → 落库状态。applied 记 `confirmed`，其余记 `read-only`。 */
export function appliedVerdictToStatus(verdict: AppliedVerdict): AppliedStatus {
  return verdict === "applied" ? "confirmed" : "read-only";
}
