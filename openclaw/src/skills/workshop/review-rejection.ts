/**
 * 2026-11-07（测试反馈：进化工坊扫描后弹「扫描未完成：有提案没能保存，稍后重试即可」）。
 *
 * 历史扫描改成「只更新不新建」之后，审阅官能进到写提案这一步的路径只剩两条，且都带硬门槛：
 *   - `update`：必须先 read、不超读预算、且不能撞已有 pending；
 *   - `revise`：要求有同名 pending 提案。
 *
 * 这些门槛拒绝 —— 同名 pending 已存在、revise 找不到待修订提案、修订没给任何字段、
 * 读凭据过期、patch 引文对不上 —— **都不需要人来处理**：模型换个动作、换个 proposal_id、
 * 补个字段、重新 read 就能过。它们和「提案真的没能保存」（磁盘 / 数据库 / 配额上限）
 * 是两回事。
 *
 * 混在一档计数时，模型在「已装技能 + 零 pending」这个最常见组合上的正常试错会被记成
 * `failedMutations`，收尾的 `action=complete` 被 `resolveSkillHistoryScanReviewOutcome`
 * 判死，整批扫描白跑并弹「有提案没能保存」—— 而磁盘上什么都没坏。
 *
 * ⇒ 单独标成一类。工具层据此记 `proposalMutationBudget.rejectedMutations`，
 *   不记 `failedMutations`；判死只看后者（见 `review-outcome.ts`）。
 */
export class SkillProposalReviewRejection extends Error {
  constructor(message: string | undefined) {
    super(message);
    this.name = "SkillProposalReviewRejection";
  }
}

/**
 * 语义上同属「模型自己换个参数就能过」的既有文案。
 *
 * 这些串是 `service-query.ts` / `service.ts` 里写死的（读侧解析 revise 目标、修订字段闸），
 * 它们都没带专属错误类型。工具层用前缀认领，**不改变下层抛错类型**，以免影响 CLI 与
 * gateway 的既有行为；漏认一条只是退化成「照旧计 failed」这个旧行为，不会更糟。
 * 改这几处文案时同步这里 —— 也同步 `WorkshopView.tsx` 的英文兜底表。
 */
const RECOVERABLE_REJECTION_PREFIXES = [
  // service-query.ts：proposal_id / name 解析不到待修订提案。
  "Skill proposal not found:",
  "Only pending proposals can be revised.",
  "No pending skill proposal matched:",
  "Multiple pending skill proposals matched ",
  // service.ts：修订一个字段都没给（模型常把正文塞进 collection）。
  "Skill proposal revision requires at least one changed field.",
  // store.ts：同目标技能已有 pending（2026-10-31 加的硬约束，报错里已给出该走 revise）。
  "A pending proposal already exists for ",
  // service-propose.ts：技能名不在可写清单里（提示词已摊出完整清单，改个名字就能过）。
  "Skill not found:",
  // service-propose.ts：update 既没给 content 也没给 composePatch；工具层 content 缺失。
  "Update proposal requires content or composePatch.",
  "proposal_content required",
  // service-propose.ts：patch 引文对不上（重新 read 后再引用即可）。
  "Patch oldString not found in the live skill body.",
  "Patch oldString matches more than once in the live skill body.",
  "Patch newString must not be empty when appending.",
  // skill-workshop-tool.ts：自进化写提案时没带 `goal`（2026-12-03，补上即可）。
  "skill proposal is missing the change description:",
  // skill-workshop-tool.ts：自进化写提案时 `goal` 不是中文（2026-12-07，改写成中文即可）。
  "skill proposal `goal` must be written in Chinese:",
];

/** 判定用：`instanceof` 对跨副本 / 转译产物不可靠，故同时认 name。 */
export function isSkillProposalReviewRejection(error: unknown): boolean {
  if (error instanceof SkillProposalReviewRejection) {
    return true;
  }
  return error instanceof Error && error.name === "SkillProposalReviewRejection";
}

/** 是否属于「拒绝，但模型改一改就能过」这一类（类型或既有文案）。 */
export function isRecoverableReviewRejection(error: unknown): boolean {
  if (isSkillProposalReviewRejection(error)) {
    return true;
  }
  if (!(error instanceof Error)) {
    return false;
  }
  return RECOVERABLE_REJECTION_PREFIXES.some((prefix) => error.message.startsWith(prefix));
}
