/**
 * P6 定向验收专用「受控注入」开关（仅测试可用，默认全关）。
 *
 * 目的：在**真实 App**里构造自然的 P3 E04/T2 条件（Native=null、Laya=pptx），
 * 让 Preflight → Commit → 首次 chat.send → Gateway → Agent 全链路真实运行，
 * 而不是只在离线 harness 里复放。所有注入轮次必须在 trace 里显式标
 * `controlled_injection`，不得冒充自然采纳。
 *
 * 开关（全部需要 NEXTWORK_B2_TEST_INJECTION=1 才生效）：
 * - NEXTWORK_B2_TEST_STAGE2=none|<skillId>   注入 Native Stage2 结果；
 * - NEXTWORK_B2_TEST_LAYA=none|<skillId>     注入 Laya 预取结果（跳过真实 M1 调用）；
 * - NEXTWORK_B2_TEST_PREFLIGHT_MODE=timeout|malformed  模拟异常（验证 fail-open）。
 *
 * 生产环境不会设置这些变量；readB2TestInjection 在未开启时返回 {enabled:false}。
 */
export const B2TestPreflightMode = {
  Timeout: 'timeout',
  Malformed: 'malformed',
} as const;
export type B2TestPreflightMode = typeof B2TestPreflightMode[keyof typeof B2TestPreflightMode];

export interface B2TestInjection {
  enabled: boolean;
  /** undefined = 不注入；null = 注入「无技能」。 */
  stage2Skill?: string | null;
  /** undefined = 不注入；null = 注入「Laya 判 none」。 */
  layaSkill?: string | null;
  /** P0-2 修复注入原语（2026-11-04）：模拟 Laya 应答缺失/空白/类型错误，不与 layaSkill 同设。 */
  layaBadChoiceShape?: 'missing' | 'blank' | 'wrong_type';
  preflightMode?: B2TestPreflightMode;
}

export const readB2TestInjection = (env: NodeJS.ProcessEnv = process.env): B2TestInjection => {
  if ((env.NEXTWORK_B2_TEST_INJECTION ?? '').trim() !== '1') {
    return { enabled: false };
  }
  const parseSkill = (raw: string | undefined): string | null | undefined => {
    const value = (raw ?? '').trim();
    if (!value) return undefined;
    return value === 'none' ? null : value;
  };
  const mode = (env.NEXTWORK_B2_TEST_PREFLIGHT_MODE ?? '').trim();
  const badChoice = (env.NEXTWORK_B2_TEST_LAYA_BAD_CHOICE ?? '').trim();
  const injection: B2TestInjection = {
    enabled: true,
    stage2Skill: parseSkill(env.NEXTWORK_B2_TEST_STAGE2),
    layaSkill: parseSkill(env.NEXTWORK_B2_TEST_LAYA),
    ...(badChoice === 'missing' || badChoice === 'blank' || badChoice === 'wrong_type'
      ? { layaBadChoiceShape: badChoice }
      : {}),
    ...(mode === B2TestPreflightMode.Timeout || mode === B2TestPreflightMode.Malformed
      ? { preflightMode: mode }
      : {}),
  };
  const hasEffect = injection.stage2Skill !== undefined
    || injection.layaSkill !== undefined
    || injection.layaBadChoiceShape !== undefined
    || injection.preflightMode !== undefined;
  return hasEffect ? injection : { enabled: false };
};

/** trace 里统一使用的标记，避免 reviewer 把注入轮次当成自然采纳。 */
export const describeB2TestInjection = (injection: B2TestInjection): Record<string, unknown> | null => {
  if (!injection.enabled) return null;
  return {
    controlled_injection: true,
    stage2: injection.stage2Skill === undefined ? null : injection.stage2Skill,
    laya: injection.layaSkill === undefined ? null : injection.layaSkill,
    laya_bad_choice: injection.layaBadChoiceShape ?? null,
    preflight_mode: injection.preflightMode ?? null,
  };
};
