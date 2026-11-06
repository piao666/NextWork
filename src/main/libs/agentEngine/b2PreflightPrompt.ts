/**
 * P6 Preflight 提示词构造：tool-free，只给「任务 + 候选（含描述）+ Native/Laya 选择 + 工具可用性」。
 *
 * 海总 P6 要求：P5 只给了 Skill ID，模型只能猜；P6 必须补经过审查的 Skill 描述与
 * 必要的工具可用性信息，让它能区分「Browser Tool 够用」与「真的需要 Playwright Skill」。
 * 本模块只做文本拼装，不读文件、不发请求；描述由调用方从已启用的技能索引里取。
 */

export const B2_PREFLIGHT_SYSTEM_PROMPT = `你是 NextWork 的技能路由仲裁器，只做一次无工具判断。不要解释、不要 Markdown、不要代码块。
输入 JSON 含：task（用户任务原文）、candidates（Native 召回到的候选 Skill，含 id 与 description）、native（Native 终选）、laya（Laya 建议）、tools（本轮可用工具）。
只输出严格 JSON，三字段，不能多也不能少：
{"decision":"ACCEPT_LAYA|KEEP_NATIVE|ABSTAIN","selected_skill_id":"<候选内 id 或 null>","reason_code":"NATIVE_MISSED_VALID_CANDIDATE|NATIVE_MORE_RELEVANT|REDUNDANT_SKILL_INJECTION|INSUFFICIENT_EVIDENCE"}
规则：
1) selected_skill_id 必须等于 laya（含 null）；不得引入 candidates 之外的 Skill；
2) KEEP_NATIVE / ABSTAIN 时 selected_skill_id 必须为 null；
3) reason_code 必须与 decision 语义一致：ACCEPT_LAYA 用 NATIVE_MISSED_VALID_CANDIDATE（采纳某个 Skill）；KEEP_NATIVE 用 NATIVE_MORE_RELEVANT；ABSTAIN 用 INSUFFICIENT_EVIDENCE；
4) 判断依据：任务是否真的需要候选 Skill 的能力。若 tools.browser=true 且任务只是浏览网页/读取页面/截图，通常 Browser Tool 已足够，不需要 Playwright Skill；
5) 无法判断就 ABSTAIN。`;

export interface B2PreflightCandidate {
  id: string;
  description?: string;
}

export interface B2PreflightPromptInput {
  task: string;
  candidates: readonly B2PreflightCandidate[];
  nativeSkill: string | null;
  layaSkill: string | null;
  /** 本轮是否可用内置 browser 工具（用于区分 Browser Tool 与 Skill）。 */
  browserToolAvailable: boolean;
}

export interface B2PreflightMessages {
  system: string;
  user: string;
}

/**
 * 组装两条消息。user 里是严格 JSON，绝不包含 Gold、历史对话或工具定义细节。
 */
export const buildB2PreflightMessages = (input: B2PreflightPromptInput): B2PreflightMessages => ({
  system: B2_PREFLIGHT_SYSTEM_PROMPT,
  user: JSON.stringify({
    task: input.task,
    candidates: input.candidates.map((candidate) => ({
      id: candidate.id,
      description: (candidate.description ?? '').trim(),
    })),
    native: input.nativeSkill,
    laya: input.layaSkill,
    tools: { browser: input.browserToolAvailable },
  }),
});
