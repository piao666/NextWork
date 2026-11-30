/**
 * 文字点名技能仲裁（2026-11-24，算法/用户拍板）。
 *
 * 背景（1119 会话 3e24bd43 诊断，docs/2026-11-19-技能路由缺口-文字点名与自动路由冲突-诊断报告.md）：
 * 用户在 prompt 里点名技能（「调用产品调查」）没有解析入口，自动路由按任务文本
 * 终选另一个技能并覆写本轮 skillFilter，两者正面冲突；模型靠提示词软规则+read
 * 旁路才跟随了用户点名。
 *
 * 拍板口径（三问三答）：
 *  1. 仅**文字点名**走「路由赢 + 答复开头说明」；UI 勾选保持现状（直接短路路由）。
 *  2. 「已自动匹配到更合适技能」的说明由**模型答复正文开头**产出（提示词指令）。
 *  3. 路由失败/返回空时**回落用点名技能**；一致时也用点名技能（无说明）。
 *
 * 本文件只放纯函数：别名匹配（matchNamedSkillFromPrompt）与仲裁
 * （arbitrateNamedVsRoutedSkill）。提示词组装在 turnCapabilityPrompt.ts，
 * 消费在 openclawRuntimeAdapter.ts。不参与匹配的技能：媒体生成技能
 * （点名媒体技能已有专门链路，见 mediaGenerationPolicy 的出口 3 注释）。
 */
import { isMediaGenerationSkillId } from '../../mediaGenerationPolicy';

export type NamedSkillCandidate = {
  /** OpenClaw filter key（SKILL.md frontmatter name 的落地键，如 product-survey）。 */
  skillKey: string;
  /** 展示名（英文兜底）。 */
  name?: string;
  /** 展示名（中文，优先）。 */
  nameZh?: string;
};

export type NamedSkillMatch = {
  skillKey: string;
  displayName: string;
};

export type SkillOverrideNotice = {
  namedSkillId: string;
  routedSkillId: string;
  /** 用户点名的技能展示名（nameZh 优先）。 */
  namedDisplayName: string;
  /** 路由终选技能的展示名（取目录索引的 name，写入侧本就 nameZh 优先）。 */
  routedDisplayName: string;
};

/** CJK 表意文字（含兼容区）。 */
const CJK_PATTERN = /[㐀-䶿一-鿿豈-﫿]/;
/**
 * 点名动词：短中文别名（2-3 字）裸包含误伤面太大（「分析」「天气」这类技能名），
 * 只有紧跟在点名动词后面才认。「按/用」放最后，避免「调用」被截半误判。
 */
const INVOCATION_VERB_PATTERN = /(?:调用|使用|启用|执行|运行|跑|走|按|用)\s*[「『“"]?$/;
/** 中文别名裸包含（无点名动词）的最小长度：4 字起步，「产品调查」这类刚好达标。 */
const MIN_UNMARKED_CHINESE_ALIAS_LENGTH = 4;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const hasChinese = (value: string): boolean => CJK_PATTERN.test(value);

/**
 * ASCII 别名（skillKey / 英文名）按词边界匹配，避免 product-survey 命中 product-surveys。
 * 前面是 `.` 的不算：`图标.xlsx` 是文件扩展名，不是点名 xlsx 技能（2026-11-27 诊断包
 * 04df1110：附件行「输入文件: …/图标.xlsx」被当成点名，仲裁日志 named=xlsx）。
 */
const asciiKeyPattern = (alias: string): RegExp => new RegExp(
  `(?<![a-z0-9_.-])${escapeRegExp(alias.toLowerCase())}(?![a-z0-9_-])`,
);

function collectAliases(candidate: NamedSkillCandidate): string[] {
  const aliases = [candidate.nameZh, candidate.name, candidate.skillKey];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const alias of aliases) {
    const trimmed = alias?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function aliasMatchesPrompt(prompt: string, alias: string): boolean {
  if (hasChinese(alias)) {
    const index = prompt.indexOf(alias);
    if (index < 0) return false;
    if (alias.length >= MIN_UNMARKED_CHINESE_ALIAS_LENGTH) return true;
    // 短别名必须紧跟点名动词：往前看 8 个字符内是否有动词收尾。
    const prefix = prompt.slice(Math.max(0, index - 8), index);
    return INVOCATION_VERB_PATTERN.test(prefix);
  }
  return asciiKeyPattern(alias).test(prompt.toLowerCase());
}

/**
 * 从 prompt 里识别用户点名的技能。多技能同时命中时取**别名最长**的那个
 * （「产品调查」压过「调查」）。无命中返回 null。
 */
export function matchNamedSkillFromPrompt(
  prompt: string,
  candidates: readonly NamedSkillCandidate[],
): NamedSkillMatch | null {
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt) return null;
  let best: { skillKey: string; displayName: string; alias: string } | null = null;
  for (const candidate of candidates) {
    const skillKey = candidate.skillKey?.trim();
    if (!skillKey || isMediaGenerationSkillId(skillKey)) continue;
    for (const alias of collectAliases(candidate)) {
      if (!aliasMatchesPrompt(trimmedPrompt, alias)) continue;
      if (!best || alias.length > best.alias.length) {
        best = {
          skillKey,
          displayName: candidate.nameZh?.trim() || candidate.name?.trim() || skillKey,
          alias,
        };
      }
    }
  }
  return best ? { skillKey: best.skillKey, displayName: best.displayName } : null;
}

/**
 * 点名 vs 路由终选仲裁（只处理「文字点名」场景，UI 勾选不进来）：
 *  - 无点名：路由终选照旧（selected → 单元素，null → 空）；
 *  - 有点名、路由选了**另一个**技能：路由赢，产出 override 说明（答复开头要向
 *    用户说明已自动匹配）；
 *  - 有点名、路由空或恰好一致：回落点名技能，无说明。
 */
export function arbitrateNamedVsRoutedSkill(input: {
  namedMatch: NamedSkillMatch | null;
  routedSkillId: string | null;
  routedDisplayName?: string;
}): { finalSkillIds: string[]; notice: SkillOverrideNotice | null } {
  const { namedMatch, routedSkillId } = input;
  if (!namedMatch) {
    return { finalSkillIds: routedSkillId ? [routedSkillId] : [], notice: null };
  }
  if (routedSkillId && routedSkillId !== namedMatch.skillKey) {
    return {
      finalSkillIds: [routedSkillId],
      notice: {
        namedSkillId: namedMatch.skillKey,
        routedSkillId,
        namedDisplayName: namedMatch.displayName,
        routedDisplayName: input.routedDisplayName?.trim() || routedSkillId,
      },
    };
  }
  return { finalSkillIds: [namedMatch.skillKey], notice: null };
}
