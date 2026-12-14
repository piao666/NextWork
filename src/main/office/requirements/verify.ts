/**
 * 产物回验器（P2.0d 最小执行契约；P2 首批支持项，非"已支持"泛称）。
 *
 * 首批检查器（每项：输入事实/规则/定位/实测值/uncheckable 条件见各 case 注释）：
 *  - section.exists：产物标题含指定章节名（结构检查）；
 *  - body.font_size：正文段落**直接** sz 事实等于目标 pt（继承不解析→uncheckable）；
 *  - page.margins.<side>：单节 sectPr pgMar 实测 mm（多节→uncheckable）；
 *  - field.*：值在产物全文存在（**仅存在性**；字段位置校验待 P2.2 字段映射）。
 * 其余：语义项 needs_review（人工），无检查器项 uncheckable。
 * 跨页表格版面检查需指定渲染器，首批不做（无渲染=uncheckable，不判通过）。
 *
 * bindingHash 覆盖：产物内容 + 要求文本/值/操作符/强制性 + 模板内容 + 验证器版本 + schema 版本；
 * 任一变化→结果失效（stale），须重验。
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  REQUIREMENTS_SCHEMA_VERSION,
  RequirementStrength,
  VerificationMethod,
  VerificationStatus,
} from '../../../shared/office/requirements/constants';
import type {
  Requirement,
  RequirementsTaskReport,
  SourceBlock,
  VerificationResult,
  VerifyBinding,
} from '../../../shared/office/requirements/types';
import { type EvidenceParseResult,parseDocxEvidence } from './parseAdapter';
import { buildReport, TOOL_LIMITATIONS } from './report';
import { withTaskLock } from './taskLock';
import { CN_FONT_SIZE_PT } from './validate';
import { loadTask, saveTaskFiles, workspaceRoot } from './workspace';

export const VERIFIER_VERSION = 'p2-first-batch-3'; // 复核 P0-1：字段位置校验 + 边距单位归一 + 空标题拦截
const TWIPS_PER_MM = 56.6929;
const MARGIN_TOLERANCE_MM = 0.5;

/** 长度单位归一（复核 P0-1）：厘米/毫米/米/英寸/磅/twips → mm；未知单位返回 null。 */
function lengthToMm(value: number, unit?: string): number | null {
  const u = (unit ?? 'mm').trim().toLowerCase();
  const table: Record<string, number> = {
    mm: 1, 毫米: 1, cm: 10, 厘米: 10, m: 1000, 米: 1000,
    inch: 25.4, in: 25.4, 英寸: 25.4, pt: 0.352778, 磅: 0.352778,
    twips: 1 / TWIPS_PER_MM,
  };
  const factor = table[u];
  if (factor === undefined) return null;
  return value * factor;
}

function sha(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** 领域规则内容哈希提供者（主进程接线注入；规则内容变化→结果失效；读不到=null 显式报告）。 */
let rulesHashProvider: (() => string | null) | null = null;
export function configureVerifyContext(deps: { getRulesHash?: () => string | null }): void {
  rulesHashProvider = deps.getRulesHash ?? null;
}

export function computeBindingHash(
  artifactBuffer: Buffer,
  requirements: readonly Requirement[],
  templateBuffer?: Buffer,
): string {
  return sha(Buffer.from(JSON.stringify({
    artifact: sha(artifactBuffer),
    // 审查修复：覆盖影响检查器选择与结论的全部字段（subject/category/operator/…）
    requirements: requirements.map(r => [r.id, r.subject, r.category, r.source.quote, r.value, r.operator, r.strength, r.unit]),
    template: templateBuffer ? sha(templateBuffer) : null,
    verifier: VERIFIER_VERSION,
    schema: REQUIREMENTS_SCHEMA_VERSION,
    rulesHash: rulesHashProvider?.() ?? null,
  })));
}

function baseResult(requirement: Requirement, method: VerificationMethod, artifactPath: string): VerificationResult {
  return {
    requirementId: requirement.id,
    method,
    status: VerificationStatus.NotChecked,
    artifactAnchor: { kind: 'docx', bodyIndex: -1, artifactPath },
    toolVersion: VERIFIER_VERSION,
    checkedAt: Date.now(),
  };
}

/** 检查器支持的操作符；不支持→uncheckable（审查修复 5：不得按 equals 误比 gte/lte）。 */
const SUPPORTED_OPERATORS: Record<string, readonly string[]> = {
  'section.exists': ['equals', 'contains'],
  'body.font_size': ['equals'],
  'page.margins': ['equals', 'gte', 'lte'],
  field: ['equals', 'contains'],
};

function checkerKeyOf(subject: string): string | null {
  if (subject === 'section.exists' || subject === 'body.font_size') return subject;
  if (/^page\.margins\.(top|bottom|left|right)$/.test(subject)) return 'page.margins';
  if (subject.startsWith('field.')) return 'field';
  return null;
}

/** 正文范围定义：顶层段落（bodyIndex>=0 且非页眉页脚 part）；表格/页眉页脚不属于正文。 */
function bodyParagraphs(parsed: EvidenceParseResult): SourceBlock[] {
  return parsed.blocks.filter(b => b.type === 'paragraph' && b.anchor.kind === 'docx' && b.anchor.bodyIndex >= 0 && !b.anchor.part);
}

function checkRequirement(
  requirement: Requirement,
  parsed: EvidenceParseResult | null,
  artifactPath: string,
): VerificationResult {
  const result = baseResult(requirement, VerificationMethod.ManualReview, artifactPath);
  if (!parsed) {
    result.status = VerificationStatus.Uncheckable;
    result.limitation = '首批回验仅支持 DOCX 产物；其他格式无法检查';
    return result;
  }
  // 审查四轮 3：解析失败不能证明缺失；部分解析按检查器可用覆盖范围判断
  if (parsed.document.readStatus === 'failed') {
    result.status = VerificationStatus.Uncheckable;
    result.limitation = `产物解析失败（${parsed.document.readFailureReason ?? '未知'}），不能证明缺失或符合`;
    return result;
  }
  const partial = parsed.document.readStatus === 'partial';
  const subject = requirement.subject;
  const value = requirement.value;
  const key = checkerKeyOf(subject);
  if (key && !SUPPORTED_OPERATORS[key].includes(requirement.operator)) {
    result.status = VerificationStatus.Uncheckable;
    result.limitation = `检查器 ${key} 不支持操作符 ${requirement.operator}（支持：${SUPPORTED_OPERATORS[key].join('/')}）`;
    return result;
  }
  if (partial && key !== 'field') {
    result.status = VerificationStatus.Uncheckable;
    result.limitation = '产物部分解析（覆盖不完整），未读到不等于不存在，结构/字号/边距不判通过或失败';
    return result;
  }

  if (subject === 'section.exists') {
    result.method = VerificationMethod.SectionStructure;
    const headings = parsed.blocks.filter(b => b.type === 'heading');
    const hit = headings.find(b => typeof value === 'string' && b.text.trim().includes(value));
    result.measuredValue = hit?.text.trim() ?? null;
    if (hit) result.artifactAnchor = { kind: 'docx', bodyIndex: hit.anchor.kind === 'docx' ? hit.anchor.bodyIndex : -1, artifactPath };
    result.status = hit ? VerificationStatus.Passed : VerificationStatus.Failed;
    return result;
  }

  if (subject === 'body.font_size') {
    result.method = VerificationMethod.DocxStyleCheck;
    const target = typeof value === 'number' ? value : typeof value === 'string' ? CN_FONT_SIZE_PT[value] : undefined;
    if (target === undefined) {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = '目标字号无法归一（非 pt 数值/中文字号名）';
      return result;
    }
    const paragraphs = bodyParagraphs(parsed);
    if (paragraphs.length === 0) {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = '产物无正文段落（正文=顶层段落，不含表格/页眉页脚）';
      return result;
    }
    // 混合字号：失败（实测值列出）；任一非空 run 字号无法确定：uncheckable
    const unresolved = paragraphs.filter(p => p.formatting?.szUnresolved);
    if (unresolved.length > 0) {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = '存在非空文本 run 字号无法确定（样式继承不解析），不得凭其他 run 判整段通过';
      result.artifactAnchor = { kind: 'docx', bodyIndex: unresolved[0].anchor.kind === 'docx' ? unresolved[0].anchor.bodyIndex : -1, artifactPath };
      return result;
    }
    const mixed = paragraphs.filter(p => p.formatting?.szMixed);
    if (mixed.length > 0) {
      result.status = VerificationStatus.Failed;
      result.measuredValue = mixed.map(p => (p.formatting?.szHalfPtValues ?? []).map(v => v / 2).join('/')).join('|');
      result.artifactAnchor = { kind: 'docx', bodyIndex: mixed[0].anchor.kind === 'docx' ? mixed[0].anchor.bodyIndex : -1, artifactPath };
      result.limitation = '存在混合字号段落（首 run 不代表整段）';
      return result;
    }
    const inherited = paragraphs.filter(p => p.formatting?.szHalfPt === undefined);
    if (inherited.length > 0) {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = '存在无直接字号事实的段落（样式继承不解析），首批不判通过';
      result.artifactAnchor = { kind: 'docx', bodyIndex: inherited[0].anchor.kind === 'docx' ? inherited[0].anchor.bodyIndex : -1, artifactPath };
      return result;
    }
    const measured = [...new Set(paragraphs.map(p => (p.formatting!.szHalfPt as number) / 2))];
    result.measuredValue = measured.join('|');
    const bad = paragraphs.find(p => Math.abs((p.formatting!.szHalfPt as number) / 2 - target) > 1e-9);
    const anchorBlock = bad ?? paragraphs[0];
    result.artifactAnchor = { kind: 'docx', bodyIndex: anchorBlock.anchor.kind === 'docx' ? anchorBlock.anchor.bodyIndex : -1, artifactPath };
    result.status = bad ? VerificationStatus.Failed : VerificationStatus.Passed;
    return result;
  }

  const marginMatch = /^page\.margins\.(top|bottom|left|right)$/.exec(subject);
  if (marginMatch) {
    result.method = VerificationMethod.PageMargins;
    const layout = parsed.layout;
    const side = marginMatch[1] as 'top' | 'bottom' | 'left' | 'right';
    if (!layout || layout.sectionCount !== 1 || !layout.marginsTwips[0] || layout.marginsTwips[0][side] === null) {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = '多节（含段落 pPr 内前节）、缺 pgMar 或目标侧属性缺失/非法，无法确认，不判通过';
      return result;
    }
    if (typeof value !== 'number') {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = '页边距目标须为数值';
      return result;
    }
    // 复核 P0-1：目标按 unit 归一 mm（2 厘米 → 20mm）；未知单位降级 uncheckable
    const targetMm = lengthToMm(value, requirement.unit);
    if (targetMm === null) {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = `页边距目标单位 ${requirement.unit ?? '(无)'} 无法归一，不判通过/失败`;
      return result;
    }
    const measuredMm = (layout.marginsTwips[0][side] as number) / TWIPS_PER_MM;
    result.measuredValue = Number(measuredMm.toFixed(2));
    const ok = requirement.operator === 'gte' ? measuredMm >= targetMm - MARGIN_TOLERANCE_MM
      : requirement.operator === 'lte' ? measuredMm <= targetMm + MARGIN_TOLERANCE_MM
        : Math.abs(measuredMm - targetMm) <= MARGIN_TOLERANCE_MM;
    result.status = ok ? VerificationStatus.Passed : VerificationStatus.Failed;
    return result;
  }

  if (subject.startsWith('field.')) {
    result.method = VerificationMethod.FieldValue;
    const needle = String(value ?? '').replace(/\s+/g, '');
    if (!needle) {
      result.status = VerificationStatus.Uncheckable;
      result.limitation = 'field.* 值为空，无法执行存在性检查';
      return result;
    }
    // 复核 P0-1：字段无唯一目标锚点时不得 passed。产物中命中该 needle 的块 > 1 个或 0 个
    // → 定位不清归 uncheckable 并列缺口；仅当唯一命中且该块确为字段定位时才可判。
    const hitBlocks = parsed.blocks.filter(b => b.text.replace(/\s+/g, '').includes(needle));
    result.measuredValue = needle;
    if (hitBlocks.length === 0) {
      result.status = partial ? VerificationStatus.Uncheckable : VerificationStatus.Failed;
      result.limitation = partial
        ? '部分解析：未读到不等于不存在；字段位置校验待 P2.2 字段映射'
        : '字段值未在产物中出现';
      return result;
    }
    if (hitBlocks.length > 1) {
      // 多个同名标签/多处命中 → 无法确定唯一目标位置，不得 passed
      result.status = VerificationStatus.Uncheckable;
      result.limitation = `字段值在产物中命中 ${hitBlocks.length} 处，无法确定唯一目标锚点，需字段映射定位`;
      return result;
    }
    const hitBlock = hitBlocks[0];
    result.artifactAnchor = { kind: 'docx', bodyIndex: hitBlock.anchor.kind === 'docx' ? hitBlock.anchor.bodyIndex : -1, artifactPath };
    result.status = VerificationStatus.Uncheckable;
    result.limitation = '字段存在但无字段级位置映射（应填位置 vs 实际位置未核对），不判通过；待 P2.2 字段映射';
    return result;
  }

  // 语义/资格/评分/程序类：人工复核；其余无检查器项：无法检查
  if (['qualification', 'scoring', 'procedure', 'submission'].includes(requirement.category)
    || requirement.strength === RequirementStrength.Unknown) {
    result.status = VerificationStatus.NeedsReview;
    result.limitation = '语义项须人工复核，机器不越权确认';
    return result;
  }
  result.status = VerificationStatus.Uncheckable;
  result.limitation = `首批无对应检查器：${subject}`;
  return result;
}

export interface VerifyTaskResult {
  report: RequirementsTaskReport;
  results: VerificationResult[];
  binding: VerifyBinding;
  /** 解析期间任务版本变化：结果未保存，调用方须重试 */
  retryRequired?: boolean;
}

/** 读取存储提交版本（覆盖每次快照提交，含不递增 ledgerVersion 的拒绝决定）。 */
function readStorageVersion(cwd: string, taskId: string): number | null {
  try {
    const pointer = JSON.parse(fs.readFileSync(path.join(workspaceRoot(cwd), taskId, 'current.json'), 'utf8')) as { storageVersion?: number };
    return Number.isSafeInteger(pointer.storageVersion) ? pointer.storageVersion as number : null;
  } catch {
    return null;
  }
}

/** 回验入口：任务级串行化 → 解析产物 → 逐项检查 → 存储版本+产物/模板/规则重核 → 同快照保存 → 交付门报告。 */
export async function verifyTask(
  cwd: string,
  taskId: string,
  artifactPath: string,
  templatePath?: string,
): Promise<VerifyTaskResult> {
  return withTaskLock(taskId, async () => {
    const files = loadTask(cwd, taskId);
    if (!files) throw new Error(`task not found: ${taskId}`);
    const loadedStorageVersion = readStorageVersion(cwd, taskId);
    const artifactBuffer = fs.readFileSync(artifactPath);
    const templateBuffer = templatePath ? fs.readFileSync(templatePath) : undefined;
    const parsed = artifactPath.toLowerCase().endsWith('.docx')
      ? await parseDocxEvidence(artifactBuffer, path.basename(artifactPath), artifactPath)
      : null;
    // 审查修复 5：已被可信确认替代的旧要求不作现行要求回验（历史证据保留在台账）
    const active = files.requirements.filter(r => !r.supersededBy);
    const results = active.map(r => checkRequirement(r, parsed, artifactPath));
    const rulesHash = rulesHashProvider?.() ?? null;
    const bindingHash = computeBindingHash(artifactBuffer, active, templateBuffer);
    for (const r of results) r.bindingHash = bindingHash;
    const binding: VerifyBinding = { bindingHash, artifactPath, templatePath, checkedAt: Date.now() };
    const parseGaps: string[] = [];
    if (parsed && parsed.document.readStatus === 'partial') {
      parseGaps.push(`产物部分解析：${(parsed.coverage.unparsedRegions ?? []).join('、') || '覆盖不完整'}（未读到不等于不存在）`);
    } else if (parsed && parsed.document.readStatus === 'failed') {
      parseGaps.push(`产物解析失败：${parsed.document.readFailureReason ?? '未知'}（不能证明缺失或符合）`);
    }
    const retry = (): VerifyTaskResult => {
      const fresh = loadTask(cwd, taskId);
      // 只从已提交快照读取历史缺口；本次 binding 尚未提交。
      const priorGaps = fresh?.verifyBinding?.parseGaps ?? files.verifyBinding?.parseGaps ?? [];
      const historicalGaps = priorGaps.map(g => `[上次回验历史缺口] ${g}（当前产物待重验，覆盖状态未知）`);
      return {
        report: buildReport(fresh?.task ?? files.task, fresh?.coverage ?? files.coverage, fresh?.requirements ?? files.requirements, fresh?.conflicts ?? files.conflicts, TOOL_LIMITATIONS, [], undefined, true, rulesIdentityMissing(), historicalGaps),
        results: [] as VerificationResult[], binding, retryRequired: true,
      };
    };
    // 审查四轮 1：存储版本覆盖每次快照提交（含拒绝决定）；解析期间任何提交/确认/拒绝 → 拒绝写回
    if (readStorageVersion(cwd, taskId) !== loadedStorageVersion) return retry();
    // 审查四轮 2：保存/返回前重核产物、模板、规则身份；变化 → 拒绝写回并要求重验
    try {
      const freshArtifact = fs.readFileSync(artifactPath);
      const freshTemplate = templatePath ? fs.readFileSync(templatePath) : undefined;
      if (computeBindingHash(freshArtifact, active, freshTemplate) !== bindingHash) return retry();
    } catch {
      return retry();
    }
    if ((rulesHashProvider?.() ?? null) !== rulesHash) return retry();
    binding.parseGaps = parseGaps;
    files.verification = results;
    files.verifyBinding = binding;
    const report = buildReport(files.task, files.coverage, files.requirements, files.conflicts, TOOL_LIMITATIONS, results, bindingHash, false, rulesHash === null, parseGaps);
    saveTaskFiles({ ...files, report });
    return { report, results, binding };
  });
}

 export function rulesIdentityMissing(): boolean {
  return (rulesHashProvider?.() ?? null) === null;
}

/** 结果失效判定：当前产物/要求/模板重算哈希与已存 binding 不一致 → stale。 */
export function isVerificationStale(files: {
  requirements: Requirement[];
  verifyBinding?: VerifyBinding;
}): boolean {
  const binding = files.verifyBinding;
  if (!binding) return false;
  try {
    const artifactBuffer = fs.readFileSync(binding.artifactPath);
    const templateBuffer = binding.templatePath ? fs.readFileSync(binding.templatePath) : undefined;
    return computeBindingHash(artifactBuffer, files.requirements.filter(r => !r.supersededBy), templateBuffer) !== binding.bindingHash;
  } catch {
    return true; // 产物/模板不可读 = 结果失效
  }
}

