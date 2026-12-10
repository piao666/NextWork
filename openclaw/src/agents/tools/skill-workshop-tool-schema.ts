// Static tool-schema descriptors for skill_workshop, split from the runtime
// execution path so schema/action assertions never pay runtime import cost.
import { Type } from "typebox";
import type { SkillProposalStatus } from "../../skills/workshop/types.js";
import { stringEnum } from "../schema/typebox.js";
import {
  SKILL_COLLECTION_ACTION_DESCRIPTION,
  skillCollectionPlanSchema,
} from "./skill-workshop-tool-collection.js";

export const SKILL_WORKSHOP_ACTIONS = [
  "create",
  "prepare_patch",
  "patch",
  "update",
  "read",
  "revise",
  "list",
  "inspect",
  "evaluate",
  "apply",
  "reject",
  "quarantine",
  "history",
  "restore_collection",
  "complete",
] as const;

/** skill_workshop 的一个动作（全集见 SKILL_WORKSHOP_ACTIONS）。 */
export type SkillWorkshopAction = (typeof SKILL_WORKSHOP_ACTIONS)[number];

export const SKILL_PROPOSAL_STATUSES = [
  "pending",
  "applied",
  "rejected",
  "quarantined",
  "stale",
] as const satisfies readonly SkillProposalStatus[];

/**
 * 2026-10-30 需求方口径：历史扫描**只做更新，不做新建**。
 *
 * `denyCreate` 只由 history scan 这条 run 传 `true`；经验沉淀（experience-review）、
 * 集合校对（collection review）与普通对话里的 agent 自调 skill_workshop 都保持原样，
 * 所以这里**不能**把 create 直接写死成摘掉。
 *
 * 存量 `kind="create"` 提案的采纳/不采纳与这里无关（走 apply/reject），不受影响。
 */
export function resolveProposalOnlyActions(
  updateProposals: boolean,
  supportsCompletion: boolean,
  denyCreate = false,
) {
  return [
    ...(denyCreate ? [] : ["create"]),
    ...(updateProposals ? ["prepare_patch", "patch", "update", "read"] : []),
    "revise",
    "list",
    "inspect",
    ...(supportsCompletion ? ["complete"] : []),
  ];
}

/**
 * 每个 skill_workshop 动作的一句话说明。
 *
 * 【2026-12-01】从原来那一整段手写文案里拆出来，按动作建表 —— 这样描述可以
 * **只描述白名单里的动作**。起因见下面 `buildSkillWorkshopToolSchema` 的 `allowedActions`。
 */
const SKILL_WORKSHOP_ACTION_DESCRIPTIONS: Record<(typeof SKILL_WORKSHOP_ACTIONS)[number], string> = {
  create: "create = new skill",
  prepare_patch:
    "prepare_patch = authorize one exact non-empty span and return bounded context, with only one prepared span active per skill",
  patch: "patch = targeted find-and-replace after read or prepare_patch",
  update: "update = full-body rewrite",
  read: "read = existing live skill when complete content fits",
  revise: "revise = existing pending proposal",
  list: "list = discover pending proposals (not filesystem search)",
  inspect: "inspect = read one pending proposal",
  evaluate: "evaluate = runs plugin evaluators for the exact draft",
  apply: "apply = apply one pending proposal to the live skill (explicit lifecycle action)",
  reject: "reject = reject one pending proposal (explicit lifecycle action)",
  quarantine: "quarantine = quarantine one pending proposal (explicit lifecycle action)",
  history: "history = show up to 20 recent collection review outcomes and drop reasons",
  restore_collection:
    "restore_collection = restore the collection backup retained by the last cleanup",
  complete: "complete = finish an internal review when available",
};

export function buildSkillWorkshopToolSchema(
  collectionOnly: boolean,
  proposalRevision = false,
  denyCreate = false,
  /**
   * 【2026-12-01】这条 run 真正放行的动作（即 `resolveProposalOnlyActions` 的结果）。
   *
   * ⚠️ 为什么需要它：此前 schema 的 `action` 枚举列的是**全集**（create/…/apply/reject/
   * quarantine/…），描述里还专门写了一句 "apply/reject/quarantine are explicit lifecycle
   * actions"。但历史扫描这条 run 的运行时白名单只有
   * `prepare_patch/patch/update/read/revise/list/inspect/complete` —— 也就是说**模型看得见
   * `apply`，调了才被拒**。
   *
   * 现场（Windows 测试机 1.2.x，2026-11-30 18:32）：审阅官给 stock-explorer 建完提案后
   * 顺手调了 `apply`，被 `Skill Workshop does not own this skill path` 拒掉；这一拒之后
   * 它没有再调 `complete`，整批就停在「有进度、没收尾」。
   *
   * 传了这个参数，枚举与描述都只含白名单里的动作 —— 模型从一开始就看不到 `apply`，
   * 不会往那条死路上走。不传则保持原行为（全集），普通对话里的 skill_workshop 不受影响。
   *
   * ⚠️ 枚举顺序跟 `SKILL_WORKSHOP_ACTIONS`（全集的固定顺序），不跟传入数组的顺序：
   *    这些枚举会进工具 schema，顺序稳定才好比对、好回归。
   */
  allowedActions?: readonly SkillWorkshopAction[],
  /**
   * 【2026-12-02】`propose` 模式：采纳 / 不采纳 / 隔离只属于用户（工坊界面）。
   * 传 true 时，`action` 字段的说明里不再把 apply/reject/quarantine 当作可用动作介绍，
   * 改为明确告诉模型不要调用；运行时另有硬闸（见 skill-workshop-tool.ts 的 execute）。
   * 枚举本身不动 —— 它被大量测试与上游代码共用，硬闸已经兜住。
   */
  operatorOnlyLifecycle = false,
) {
  const actions = denyCreate
    ? SKILL_WORKSHOP_ACTIONS.filter((action) => action !== "create")
    : [...SKILL_WORKSHOP_ACTIONS];
  // 提案模式：只暴露白名单。保持全集的固定顺序。
  const proposalActions = allowedActions
    ? SKILL_WORKSHOP_ACTIONS.filter((action) => allowedActions.includes(action))
    : [...actions];
  const proposalDescription = proposalActions
    .map((action) => SKILL_WORKSHOP_ACTION_DESCRIPTIONS[action])
    .join("; ")
    .concat(".");
  return Type.Object(
    {
      action: stringEnum(
        proposalRevision
          ? ["inspect", "revise"]
          : collectionOnly
            ? ["read", "reconcile"]
            : allowedActions
              ? proposalActions
              : [...actions],
        {
          description: proposalRevision
            ? "inspect = read the exact operator-reviewed proposal; revise = update only that proposal with the run-bound expected revision hash."
            : collectionOnly
              ? SKILL_COLLECTION_ACTION_DESCRIPTION
              : // 2026-10-30：denyCreate 的 run（历史扫描）**只做更新、不做新建**，
                // 描述里也不能再留 "create = new skill" —— 模型看得见的每个字都是引导。
                allowedActions
                  ? proposalDescription
                  : operatorOnlyLifecycle
                    ? `${denyCreate ? "" : "create = new skill; "}read = existing live skill when complete content fits; prepare_patch = authorize one exact non-empty span and return bounded context, with only one prepared span active per skill; patch = targeted find-and-replace after read or prepare_patch; update = full-body rewrite; history = show up to 20 recent collection review outcomes and drop reasons; restore_collection = restore the collection backup retained by the last cleanup; revise = existing pending proposal; list/inspect discover pending proposals (not filesystem search); evaluate runs plugin evaluators for the exact draft; apply/reject/quarantine are reserved for the user in Skill Workshop — never call them, leave proposals pending; complete = finish an internal review when available.`
                    : `${denyCreate ? "" : "create = new skill; "}read = existing live skill when complete content fits; prepare_patch = authorize one exact non-empty span and return bounded context, with only one prepared span active per skill; patch = targeted find-and-replace after read or prepare_patch; update = full-body rewrite; history = show up to 20 recent collection review outcomes and drop reasons; restore_collection = restore the collection backup retained by the last cleanup; revise = existing pending proposal; list/inspect discover pending proposals (not filesystem search); evaluate runs plugin evaluators for the exact draft; apply/reject/quarantine are explicit lifecycle actions; complete = finish an internal review when available.`,
        },
      ),
      proposal_id: Type.Optional(
        Type.String({
          description:
            "Existing proposal id for action=inspect, action=revise, action=evaluate, action=apply, action=reject, or action=quarantine.",
        }),
      ),
      artifact_path: Type.Optional(
        Type.String({
          description:
            "For action=inspect, select PROPOSAL.md or one listed support-file path. Omit to inspect PROPOSAL.md. Complete content is returned only when the selected artifact projection fits the model budget.",
        }),
      ),
      name: Type.Optional(
        Type.String({
          description: denyCreate
            ? // 2026-10-30：denyCreate 的 run 没有 create 动作，这里不能再提 "Required for create"。
              "Skill/proposal name. For inspect/revise when proposal_id is unknown, resolves a pending proposal or returns candidates."
            : "Skill/proposal name. Required for create; for inspect/revise when proposal_id is unknown, resolves a pending proposal or returns candidates.",
        }),
      ),
      // 2026-10-27 现场事故：审阅官给 action=create 写技能名时用了驼峰 `skillName`，
      // 连撞两次 —— ①被 `additionalProperties: false` 挡在 handler 之外，而 TypeBox 的
      // 相似度提示把它引向 `skill_name`（那是 update/read 系字段，对 create 无效）；
      // ②照改后进到 handler，又被 `name required` 拦下。
      // 两次「纯字段名猜错」被记成 failedMutations=2，导致整批历史扫描在收尾时判失败，
      // 界面弹英文报错（`resolveSkillHistoryScanReviewOutcome` 那条）。
      // ⇒ 这里把驼峰写法显式收下，handler 侧再归一化到 `name`（见 readCreateSkillName）。
      // 上游没有这个属性，是二开加的；别删，删了模型猜驼峰就会重新触发上面整条链。
      skillName: Type.Optional(
        Type.String({
          description: denyCreate
            ? "Alias for name (camelCase). Accepted so a camelCase guess does not fail validation."
            : "Alias for name (camelCase). Only for action=create; prefer name. Accepted so a camelCase guess does not fail validation.",
        }),
      ),
      query: Type.Optional(Type.String({ description: "Optional query for action=list." })),
      // 2026-11-01 现场事故：历史扫描审阅官收尾时给 action=complete 自带了一段
      // `summary`（"Session 1 is a routine weather Q&A… No proposal created"）——
      // 这是模型在汇报「审完了、无可学」的自然行为，但 additionalProperties:false
      // 把它一票否决（`must not have additional properties: "summary"`），日常对话
      // 大多「无可学」⇒ 这个错在真实用户上是高频的，且 tool_call failed 会被记成
      // 失败、干扰 run 收尾判定。
      // ⇒ 照 skillName 驼峰先例（2026-10-27）同法收下：schema 显式声明可选 summary，
      // handler 侧忽略其内容（complete 只走相位流转，汇报文本没有消费点）。
      // 上游没有这个属性，是二开加的；别删。
      summary: Type.Optional(
        Type.String({
          maxLength: 2000,
          description:
            "Optional free-text closing note for action=complete (e.g. why nothing was learned). Accepted so a natural completion report does not fail validation; its content is not stored.",
        }),
      ),
      // 2026-11-01 二次现场（客户机 NextWorkTest，15:44:32）：审阅官收尾给
      // action=complete 自带的是 `note`（"Session 1 reviewed: wechat-article skill
      // surgery + article production…"）而不是 summary —— 同一类「自发汇报字段」，
      // additionalProperties:false 照样一票否决（must not have additional properties:
      // "note"），complete 失败 ⇒ 批次收不了尾 ⇒ 工坊队列整挂（「已等待 34 分钟」卡死
      // 的直接根因）。修 summary 时（a23850bd2）模型下一轮换了个词，说明这两个词在
      // 模型语料里都是收尾的常用名 ⇒ 干脆都收下。照 skillName/summary 先例：schema
      // 显式声明，handler 不消费其内容。上游没有这个属性，是二开加的；别删。
      note: Type.Optional(
        Type.String({
          maxLength: 2000,
          description:
            "Optional free-text closing note for action=complete, same as summary under another common name. Accepted so a natural completion report does not fail validation; its content is not stored.",
        }),
      ),
      status: Type.Optional(
        stringEnum(SKILL_PROPOSAL_STATUSES, {
          description: "Optional proposal status filter for action=list.",
        }),
      ),
      limit: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: 50,
          description: "Maximum proposals to return for action=list. Defaults to 20.",
        }),
      ),
      description: Type.Optional(
        Type.String({
          description: denyCreate
            ? "Skill description for update/revise; max 160 bytes. On update, concise text shortens the proposal listing entry."
            : "Skill description for create/update/revise; max 160 bytes. On update, concise text shortens the proposal listing entry.",
        }),
      ),
      skill_name: Type.Optional(
        Type.String({
          description:
            "Existing skill name or key for action=update, action=prepare_patch, action=patch, or action=read.",
        }),
      ),
      old_string: Type.Optional(
        Type.String({
          description:
            "For action=prepare_patch or action=patch: the exact current skill text to replace. Must match exactly once. For patch only, an empty string appends new_string after a complete read.",
        }),
      ),
      new_string: Type.Optional(
        Type.String({
          description:
            "For action=patch: the replacement text (or the appended section when old_string is empty). Author it fully — steps, pitfalls, verification — in the skill's existing style.",
        }),
      ),
      proposal_content: Type.Optional(
        Type.String({
          // 2026-10-28 现场（「调整技能提案：Create test-helper programmatic import」那一轮）：
          // 修订 run 在这个模式下把正文写进了 `collection[].content`，连撞 12 次
          // `Skill proposal revision requires at least one changed field.` 后被 runaway
          // 保护掐掉整轮。两个诱因叠加：① 本字段原来的描述里有一句
          // "On revise, omit this field to preserve the current body"，容易被读成「revise 不该给正文」；
          // ② 同一份 schema 对所有模式都挂着 `collection`，在 additionalProperties:false 下它是
          // 唯一像「写内容」的入口。⇒ 修订模式给一份**只讲 revise 怎么用**的描述。
          description: proposalRevision
            ? "The revised full skill body for action=revise. Put the COMPLETE new SKILL.md here (including its frontmatter) — never a diff, plan, or change description. At least one of proposal_content / description / goal / evidence must be given or the revise is rejected by the engine. Do not use `collection` for this — it is not part of the revise path. Omit this field only when the requested change touches no body text at all (e.g. only description/goal/evidence)."
            : denyCreate
              ? // 2026-10-30：denyCreate 的 run 没有 create，正文入口只剩 update / revise。
                "Complete final skill body for action=update, or when action=revise changes the body. Must be the full skill content ready to become the active SKILL.md — not a plan, diff, change description, or implementation notes. On revise, omit this field to preserve the current body. On update/revise, preserve all existing content except changes the user explicitly requested. Proposal frontmatter is added automatically. Keep under configured skills.workshop.maxSkillBytes; default max is 40000 bytes."
              : "Complete final skill body for action=create or action=update, or when action=revise changes the body. Must be the full skill content ready to become the active SKILL.md — not a plan, diff, change description, or implementation notes. On revise, omit this field to preserve the current body. On update/revise, preserve all existing content except changes the user explicitly requested. Proposal frontmatter is added automatically. Keep under configured skills.workshop.maxSkillBytes; default max is 40000 bytes.",
        }),
      ),
      support_files: Type.Optional(
        Type.Array(
          Type.Object(
            {
              path: Type.String({
                description:
                  "Relative support file path under assets/, examples/, references/, scripts/, or templates/.",
              }),
              content: Type.String({ description: "Support file text content." }),
            },
            { additionalProperties: false },
          ),
          { description: "Optional support files to store with the proposal." },
        ),
      ),
      // 【2026-12-03 技能进化描述文案优化】这两个字段是用户在工坊卡片上直接读到的
      // 「这次改了什么」，不是元数据。说明里把「什么叫好 / 什么叫坏」都摆出来，并锁死
      // 输出语言 —— 它们没有翻译链路，写英文界面上就是英文原文。
      goal: Type.Optional(
        Type.String({
          description:
            "Which concrete step of this skill changes, and what failure that prevents. " +
            "Name the step and the observable symptom it removes — " +
            "'交付前跑几何校验，越界和文字溢出当场报错' beats '改进版式处理'. " +
            "Never write a capability restatement ('更好的 PPT 支持'), a generic quality word " +
            "('优化', '提升', '完善'), or a summary of the skill's purpose — " +
            "the reader must be able to tell this change apart from any other change to the same skill. " +
            "Write in Chinese: this value is shown verbatim and has no translation layer. " +
            "One sentence, no line breaks.",
        }),
      ),
      evidence: Type.Optional(
        Type.String({
          description:
            "What actually went wrong, quoted from the trajectory: the wrong turn, the correction, " +
            "the repeated failure, or the round trips a stable procedure would have saved. " +
            "Name the session number and the activity date. " +
            "Describe the observed failure, never the intended improvement — " +
            "'第 3 次会话（2026-12-01）：母版占位符写成顶层属性，生成结果占位符为 0，" +
            "文字全部塌到左上角' is evidence; " +
            "'版式处理可以更好' is not evidence and must not be written. " +
            "Write in Chinese: this value is shown verbatim and has no translation layer.",
        }),
      ),
      reason: Type.Optional(
        Type.String({
          description: "Optional reason for action=apply, action=reject, or action=quarantine.",
        }),
      ),
      expected_revision_hash: Type.Optional(
        Type.String({
          description:
            "Optional exact proposal revision hash for revise/evaluate/apply/reject/quarantine. The action fails if content or support files changed.",
        }),
      ),
      correlation_id: Type.Optional(
        Type.String({
          maxLength: 256,
          description:
            "Optional orchestration or experiment correlation id carried into lifecycle events.",
        }),
      ),
      // 2026-10-28：`collection` **不再挂在修订模式上**。
      // 现场证据：修订 run 的 action 只允许 inspect/revise（见上面 action 那段），而
      // `collection` 的唯一消费点是 inventory 模式的 `executeSkillCollectionReconcile`
      // （skill-workshop-tool-collection.ts:107 的 readCollectionPlanParam），revise 分支
      // （skill-workshop-tool.ts 的 `action === "revise"`）**根本不会读它**。
      // 但 `additionalProperties: false` 会把模型的所有猜测压回已声明字段，而这份 schema 里
      // 唯一形似「往里写内容」的就是 `collection` ⇒ 模型把新正文塞进 collection[].content，
      // 五字段闸于是抛「requires at least one changed field」，连撞 12 次掐掉整轮。
      // ⇒ 修订模式干脆不声明它：模型在 schema 里看不到这个错选项，就不会走岔。
      // ⚠️ 别把它改成无条件挂回：那正是这次事故的入口。collectionOnly（inventory/reconcile）
      //    与非修订模式**照旧**需要它，条件里只排除 proposalRevision。
      ...(proposalRevision ? {} : { collection: skillCollectionPlanSchema }),
    },
    { additionalProperties: false },
  );
}
