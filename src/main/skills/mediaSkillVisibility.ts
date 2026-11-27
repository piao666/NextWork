/**
 * 「本机跑不通的媒体技能」的可见性判据 —— 全 App 唯一一处。
 *
 * 背景（2026-09-24，客户机包 5472aa2d）：用户说「帮我生成一个卡通小狗」，模型没走
 * 平台生图工具，而是读了技能目录里的 seedream，执行它的脚本、撞上
 * `process.env.ARK_API_KEY` 未设置，最后回复教用户去火山方舟控制台申请 API Key。
 *
 * seedream / seedance 的脚本首行就读 `ARK_API_KEY`；本机拿不到这个 key 时，这两个
 * 技能对模型**可见即是死路**。判据要同时覆盖三层可见面（每个出口的详细清单见
 * turnCapabilityPrompt.ts 的 buildSkillDiscoveryPrompt 注释）：
 *   1. 技能目录 `INDEX.md` 的条目 —— skillManager 写目录时按本文件过滤；
 *   2. 引擎自带的技能清单（技能名与描述会进 prompt，并缓存进会话快照）——
 *      openclawConfigSync 下发 `skills.entries[].enabled = false`；
 *   3. App 每轮拼的提示词（技能发现段的键名列表、自动路由候选池、本轮 skillFilter）
 *      —— 由 prefersPlatformMediaTools 那一套负责，因为那三层是逐轮的，判据不同。
 *
 * ── 判据为什么是"ARK_API_KEY 是否可得"而不是别的 ────────────────────────
 * 只有引擎进程真能读到 key 时，这两个技能才可能跑通；readme 式地"一律隐藏"会连
 * 「用户点名技能」这条路一起杀掉（adapter 里 hasExplicitMediaSkillRequest 明确保留
 * 了它，见 resolveMediaExclusiveSkillFilter）。qwen-image 不在名单里：它还有平台
 * 网关（NEWAPI，App 总会注入）这条走得通的路径。
 *
 * key 的两个来源都认：
 * - App 服务商配置里的火山引擎密钥（`resolveArkApiKeyFromAppProviders` 解析出的会被
 *   注入引擎子进程 env）；
 * - shell 透传的 `ARK_API_KEY`（它不在 openclawEngineManager 的
 *   STRIPPED_PROVIDER_ENV_KEYS 里，会原样进引擎）。
 */
import { resolveArkApiKeyFromAppProviders } from '../libs/claudeSettings';
import { isArkDependentMediaGenerationSkillId } from '../mediaGenerationPolicy';

/** 引擎进程能否拿到火山方舟密钥。 */
export const isArkApiKeyAvailableForEngine = (): boolean => Boolean(
  resolveArkApiKeyFromAppProviders() ?? process.env.ARK_API_KEY?.trim(),
);

/**
 * 内部共享底座技能：物化到 userData（上层技能按 $SKILLS_ROOT 相对引用它的脚本），
 * 但不是用户技能、也不该被模型自主路由选中 —— 它的 SKILL.md 自述「不直接面向用户，
 * 用户不应单独触发」。与媒体技能的「本机跑不通才隐藏」不同，这类技能**无条件**从
 * 模型可见面（INDEX.md 目录 / 引擎技能清单）拿掉；上层 docx/pptx/xlsx/pdf 技能
 * 仍可按路径直接调用它的脚本，不受影响。
 */
const INTERNAL_BASE_SKILL_IDS = new Set(['office-base']);

/**
 * 该技能是否应当从「模型可见面」里拿掉。
 *
 * @param arkApiKeyAvailable 由 `isArkApiKeyAvailableForEngine()` 预先算好传进来：
 *                           写目录/下发配置时是逐个技能判定，不要在循环里反复查配置。
 */
export const isSkillHiddenFromModel = (
  skillKey: string,
  arkApiKeyAvailable: boolean,
): boolean => INTERNAL_BASE_SKILL_IDS.has(skillKey)
  || (!arkApiKeyAvailable && isArkDependentMediaGenerationSkillId(skillKey));