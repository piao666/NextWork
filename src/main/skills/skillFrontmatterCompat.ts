/**
 * 11-16:密文技能 frontmatter 与 runtime 解析器的兼容层(装机侧)。
 *
 * 事故(2026-11-16 product-survey):市场包明文 frontmatter 里 `version:1.0.0`
 * (冒号后无空格)——app 装机侧 js-yaml 走宽容路径(解析失败→空 frontmatter 照装,
 * skillManager.parseFrontmatter 的 catch),runtime 侧严格解析(失败→技能整个被跳过,
 * 日志 "Skipping invalid skill")。结果"装得进、跑不起":模型拿不到技能内容,
 * 对话不按技能走,读文件还漏密文乱码。
 *
 * 本模块在装机解密后对明文 frontmatter 做两件事:
 * 1. 规范化:修 `key:value`(冒号后无空格)→ `key: value`;自由文本字段
 *    (description/read_when/summary)的未引号冒号富文本加引号——与 runtime
 *    parseYamlFrontmatter 的恢复逻辑同款(双保险:即使 runtime 恢复不到,装机侧
 *    已产出合法 YAML)。
 * 2. 门禁:规范化后仍无法解析/非映射 → 返回失败,装机方据此 fail-loud 拒装,
 *    不再产出"装得进、runtime 必丢"的技能。
 *
 * 只处理 frontmatter 块(--- ... ---),正文一律不动;无 frontmatter 的明文直接
 * 放行(runtime 对无 frontmatter 技能按目录名加载,行为不变)。
 */
import yaml from 'js-yaml';

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/;
const KEY_LINE_NO_SPACE_RE = /^([A-Za-z_][\w.-]*):(\S.*)$/;
const KEY_LINE_RE = /^([A-Za-z_][\w.-]*):\s*(.*)$/;
/** runtime markdown-core frontmatter.ts 的 FREEFORM_TEXT_FIELDS 同款集合。 */
const FREEFORM_FIELDS = new Set(['description', 'read_when', 'summary']);
const MAX_RECOVERY_ROUNDS = 3;

export type FrontmatterCompatResult = { ok: true; plain: string } | { ok: false; reason: string };

function isQuoted(value: string): boolean {
  return /^(['"]).*\1$/.test(value);
}

/**
 * 规范化明文的 frontmatter 使 runtime 严格解析器可接受;不可修复时返回
 * ok:false + 具体行内容(行内容是技能作者需要的信息,允许出现在装机错误里;
 * 不包含正文)。返回的 plain 仅 frontmatter 块可能被改写(CRLF 归一为 LF,
 * 与 runtime normalizeFrontmatterContent 行为一致)。
 */
export function normalizeFrontmatterForRuntime(raw: string): FrontmatterCompatResult {
  const match = raw.match(FRONTMATTER_RE);
  if (!match) return { ok: true, plain: raw };
  const lines = match[1].split(/\r?\n/);

  // 1) `key:value`(冒号后无空格)→ `key: value`。YAML 把整行当普通标量,
  //    runtime 的 parseDocument 直接报 MISSING_CHAR,且不在其恢复覆盖范围内。
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(KEY_LINE_NO_SPACE_RE);
    if (m) lines[i] = `${m[1]}: ${m[2]}`;
  }
  let block = lines.join('\n');

  // 2) 解析校验 + 自由文本字段恢复(引号化),与 runtime 恢复同构但更保守:
  //    恢复产物必然是合法 YAML,任何解析器都能过。
  for (let round = 0; ; round += 1) {
    let parseError: (Error & { mark?: { line?: number } }) | null = null;
    let isMapping = false;
    try {
      const doc = yaml.load(block);
      isMapping = doc !== null && typeof doc === 'object' && !Array.isArray(doc);
    } catch (error) {
      parseError = error as Error & { mark?: { line?: number } };
    }
    if (!parseError && isMapping) break;

    if (parseError) {
      const lineNo = parseError.mark?.line;
      if (lineNo === undefined || lineNo < 0 || lineNo >= lines.length) {
        return { ok: false, reason: `frontmatter YAML 解析失败:${parseError.message}` };
      }
      const line = lines[lineNo];
      const fm = line.match(KEY_LINE_RE);
      const key = fm?.[1];
      const value = fm?.[2]?.trim();
      const recoverable = key !== undefined
        && value !== undefined
        && value.includes(': ')
        && !isQuoted(value)
        && FREEFORM_FIELDS.has(key)
        && round < MAX_RECOVERY_ROUNDS;
      if (recoverable && key !== undefined && value !== undefined) {
        lines[lineNo] = `${key}: ${JSON.stringify(value)}`;
        block = lines.join('\n');
        continue;
      }
      return {
        ok: false,
        reason: `frontmatter 第 ${lineNo + 1} 行无法被运行时解析器接受:"${line}"(${parseError.message})`,
      };
    }
    // 解析成功但不是映射(标量/序列):runtime parseYamlFrontmatterOnce 同样判
    // INVALID_ROOT 丢弃,装机侧一致拒绝。
    return { ok: false, reason: 'frontmatter 必须是 YAML 键值映射' };
  }

  return { ok: true, plain: raw.replace(match[1], block) };
}
