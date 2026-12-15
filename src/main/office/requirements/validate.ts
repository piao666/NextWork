/**
 * 确定性校验（P1 步骤 1.2，审查修复轮）。
 *
 * 审查问题 2：**引文可定位 ≠ 抽取内容已确认**。本模块把两件事拆开：
 *  - sourceVerified：schema + 来源块存在 + 引文可检索 + 锚点一致；
 *  - contentChecks：value/unit/日期/字号等可确定项与引文的一致性校验；
 *    语义与强制性无明确依据时标 unverifiable。
 * extractionStatus=confirmed 仅当 sourceVerified 且全部 contentChecks 为 consistent；
 * 任何 inconsistent/unverifiable → needs_review。模型填错值不得因引文存在而 confirmed。
 */
import {
  ContentCheckStatus,
  ExtractionStatus,
  RequirementCategory,
  RequirementOperator,
  RequirementOrigin,
  RequirementsErrorClass,
  RequirementsTaskStage,
  RequirementStrength,
  SourceBlockType,
  SourceDocumentRole,
  VerificationMethod,
  VerificationStatus,
} from '../../../shared/office/requirements/constants';
import type {
  ContentCheck,
  ProposedRequirement,
  Requirement,
  SourceBlock,
  SourceDocument,
  TaskError,
} from '../../../shared/office/requirements/types';
import {
  CN_FONT_SIZE_PT, extractFontSizePts, extractIdentifierTokens, extractQuoteDates, extractQuoteNumbers,
  inferredUnit, isIdentifier, lengthToMm, numericValue, quantity, quoteQuantities,
} from './normalizeValue';
import { quoteMatchesText } from './quoteMatch';

export { chineseNumberToValue, CN_FONT_SIZE_PT, extractFontSizePts, extractQuoteNumbers } from './normalizeValue';
export interface ValidationResult {
  requirement: Requirement;
  errors: TaskError[];
}

function normalizeForSearch(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const CATEGORIES = new Set<string>(Object.values(RequirementCategory));
const OPERATORS = new Set<string>(Object.values(RequirementOperator));
const STRENGTHS = new Set<string>(Object.values(RequirementStrength));
const ORIGINS = new Set<string>(Object.values(RequirementOrigin));

// ---------------------------------------------------------------------------
// 数值/单位/日期/字号一致性（可确定项）
// ---------------------------------------------------------------------------

const LTE_MARKERS = /(不得高于|不得超过|不得大于|不大于|不高于|不超过|最多|上限|≤)/;
const GTE_MARKERS = /(不得低于|不得少于|不得小于|不小于|不低于|至少|下限|≥)/;

function quoteDirection(quote: string) {
  if (LTE_MARKERS.test(quote)) return RequirementOperator.LessOrEqual;
  if (GTE_MARKERS.test(quote)) return RequirementOperator.GreaterOrEqual;
  return null;
}

const ValueKind = {
  Identifier: 'identifier', Field: 'field', Font: 'font_size', Date: 'date', General: 'general',
} as const;

function valueKind(subject: string) {
  if (isIdentifier(subject)) return ValueKind.Identifier;
  if (subject.startsWith('field.')) return ValueKind.Field;
  if (subject === 'body.font_size' || subject.endsWith('.font_size')) return ValueKind.Font;
  if (/(截止|期限|日期|deadline|date|time|时间)/i.test(subject)) return ValueKind.Date;
  return ValueKind.General;
}

/** 统一数值校验：数字串与 number 走同一方向/量纲/对象路径（复核 P0-3）。 */
function checkNumericValue(
  proposed: ProposedRequirement,
  numericValue: number,
  quote: string,
): ContentCheck {
  const { operator, unit } = proposed;
  const base = quantity(numericValue, unit);
  if (proposed.subject.startsWith('page.margins.') && lengthToMm(numericValue, unit) === null) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '边距缺少明确长度单位' };
  }
  if (LTE_MARKERS.test(quote) && GTE_MARKERS.test(quote)) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '上下界须分别引用' };
  }
  const candidates = extractQuoteNumbers(quote);
  const direction = quoteDirection(quote);

  // 比较方向：引文有明确方向标记时，操作符必须一致；无标记时 gte/lte 无法确认方向
  if (direction !== null) {
    if (operator !== direction) {
      return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: `引文比较方向为${direction === RequirementOperator.LessOrEqual ? '不大于' : '不小于'}，提交操作符 ${operator} 方向不符` };
    }
  } else if (operator === RequirementOperator.GreaterOrEqual || operator === RequirementOperator.LessOrEqual) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '引文无比较方向标记，无法确认 gte/lte 方向，需人工复核' };
  }

  const quantities = quoteQuantities(quote);
  if (quantities.length && unit) {
    const compatible = quantities.filter(q => q.dimension === base.dimension);
    if (!compatible.length) {
      return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: '提交单位与原文量纲不符' };
    }
    if (compatible.length > 1) {
      return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '多个同量纲数值，须定位具体对象' };
    }
    if (Math.abs(compatible[0].value - base.value) < 1e-9) {
      return { field: 'value', status: ContentCheckStatus.Consistent };
    }
  } else if (new Set(candidates).size > 1) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '无法唯一确定数值归属' };
  } else if (candidates.some(c => Math.abs(c - base.value) < 1e-9)) {
    return { field: 'value', status: ContentCheckStatus.Consistent };
  }
  return candidates.length || quantities.length
    ? { field: 'value', status: ContentCheckStatus.Inconsistent, detail: '提交值与引文数值不一致' }
    : { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '引文无可提取数值' };
}

function checkValueAgainstQuote(
  proposed: ProposedRequirement,
  quote: string,
): ContentCheck {
  const { operator, value } = proposed;
  const kind = valueKind(proposed.subject);
  if ((typeof value === 'string' && !value.trim()) || (proposed.subject === 'section.exists' && typeof value !== 'string')) {
    return { field: 'value', status: ContentCheckStatus.Inconsistent, detail: '缺少非空值' };
  }
  // 存在性要求仍须定位原文中的具体对象，不能替代字号、边距等属性的取值校验。
  if (operator === RequirementOperator.Exists && (
    !proposed.subject.endsWith('.exists') || kind !== ValueKind.General
    || typeof value !== 'string' || numericValue(value) !== null || proposed.unit
  )) {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: 'exists 需要存在性 subject（如 section.exists）和引文中的具体对象名称' };
  }
  if (operator === RequirementOperator.Custom || value == null || typeof value === 'boolean') {
    return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '语义值无法确定性核验' };
  }
  if (kind === ValueKind.Identifier) {
    return typeof value === 'string' && extractIdentifierTokens(quote).includes(value.trim())
      ? { field: 'value', status: ContentCheckStatus.Consistent }
      : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: '编号须为与原文逐字一致的字符串' };
  }
  const normalizedQuote = normalizeForSearch(quote);
  const str = String(value).trim();
  const number = numericValue(value);
  if (kind === ValueKind.Field) {
    const found = number === null ? normalizedQuote.includes(str) : extractQuoteNumbers(quote).includes(number);
    return { field: 'value', status: found ? ContentCheckStatus.Consistent : ContentCheckStatus.Unverifiable };
  }
  if (kind === ValueKind.Font) {
    const pts = extractFontSizePts(quote);
    const target = number ?? CN_FONT_SIZE_PT[str];
    if (!pts.length || target === undefined || new Set(pts).size > 1) {
      return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '字号无法唯一确定' };
    }
    return pts.includes(target)
      ? { field: 'value', status: ContentCheckStatus.Consistent }
      : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: '字号与引文不符' };
  }
  if (number !== null && !(kind === ValueKind.Date && extractQuoteDates(quote).length)) {
    return checkNumericValue(proposed, number, quote);
  }
  if (kind === ValueKind.Date || /^\d{4}-\d{2}-\d{2}/.test(str)) {
    const dates = extractQuoteDates(quote);
    if (dates.length !== 1 || (dates[0].includes('T') && !str.includes('T'))) {
      return { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '日期时间不唯一或精度不足' };
    }
    return dates[0] === str
      ? { field: 'value', status: ContentCheckStatus.Consistent }
      : { field: 'value', status: ContentCheckStatus.Inconsistent, detail: '日期或时间与引文不符' };
  }
  return normalizedQuote.includes(normalizeForSearch(str))
    ? { field: 'value', status: ContentCheckStatus.Consistent }
    : { field: 'value', status: ContentCheckStatus.Unverifiable, detail: '字符串未逐字见于引文' };
}

// 义务/豁免/禁止/允许 极性（审查 E + 复核 P0-3）。
const EXEMPT_MARKERS = /(无须|无需|不必|免于|除非|不需|可免)/;
const PROHIBIT_MARKERS = /(不得|禁止|严禁|不可)/;
// 「可」表示允许，不是义务（「可提交」「可延期」）；复合词中的「应」不构成义务（负向后顾排除）。
const PERMIT_MARKERS = /(可提交|可延期|可免除|可不|可以选择|可自行|可另行)/;
const OBLIGATE_MARKERS = /(?<![供相适效反呼答对回响])应|必须|应当|务必|须|不得|禁止|严禁/;
const RECOMMENDED_MARKERS = /(宜|建议|参考|鼓励)/;

/** 分句主体识别（复核 P0-3 actor）：如「乙方」「甲方」等；无明确主体返回 null。 */
const SUBJECT_MARKERS = /(甲方|乙方|投标人|供应商|招标人|中标人|承包人|发包人|受托方|委托方|采购人)/;

/** 把一个义务引文按分句切分（。；，等）。 */
function splitClauses(quote: string): string[] {
  return quote.split(/[。；，;]/).map(s => s.trim()).filter(Boolean);
}

// 只让与同一主体、动作及取值同时匹配的分句支持强制结论。
function obligationClause(r: ProposedRequirement, quote: string): string | undefined {
  const claim = [r.subject, r.description].join(' ');
  const actor = claim.match(SUBJECT_MARKERS)?.[1];
  const actions = claim.match(/付款|支付|交货|交付|盖章|签字|提交|递交|提供|开票|验收|退还/g) ?? [];
  const clauses = splitClauses(quote);
  if (clauses.length === 1 && !actor && !actions.length) return quote;
  if (EXEMPT_MARKERS.test(quote)) return undefined;
  const matches = clauses.filter(clause => {
    const obligation = clause.search(OBLIGATE_MARKERS);
    if (obligation < 0) return false;
    if (actor && (!clause.slice(0, obligation).includes(actor)
      || clause.match(SUBJECT_MARKERS)?.[1] !== actor)) return false;
    const predicate = clause.slice(obligation);
    if (SUBJECT_MARKERS.test(predicate) && actor) return false;
    if (!actions.every(action => predicate.includes(action))) return false;
    return checkValueAgainstQuote(r, clause).status === ContentCheckStatus.Consistent;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function checkStrength(proposed: ProposedRequirement, quote: string): ContentCheck {
  const description = proposed.description?.trim() ?? '';
  if (proposed.strength === RequirementStrength.Mandatory) {
    const clause = obligationClause(proposed, quote);
    if (!clause) return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '主体、动作与取值无法绑定到同一义务分句' };
    quote = clause;
    if (EXEMPT_MARKERS.test(quote)) {
      return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文含豁免/否定表述（无须、无需、不必、免于、除非），不得据此确认强制性' };
    }
    // 允许表述（可提交/可延期）不构成强制义务
    if (PERMIT_MARKERS.test(quote)) {
      return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文为允许表述（可…），不构成强制义务' };
    }
    // 禁止 vs 正向义务极性冲突：引文「不得X」，描述却「必须X」→ 语义相反
    if (PROHIBIT_MARKERS.test(quote) && !quoteDirection(quote) && /(必须|应当|务必|须)/.test(description + proposed.subject)) {
      return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文为禁止表述（不得…），与描述的正向义务（必须…）极性相反，不得确认' };
    }
    return OBLIGATE_MARKERS.test(quote)
      ? { field: 'strength', status: ContentCheckStatus.Consistent, detail: '引文含义务性表述' }
      : { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文无明确义务性标记，强制性需人工确认' };
  }
  if (proposed.strength === RequirementStrength.Recommended || proposed.strength === RequirementStrength.Optional) {
    return RECOMMENDED_MARKERS.test(quote)
      ? { field: 'strength', status: ContentCheckStatus.Consistent, detail: '引文含弹性表述' }
      : { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: '引文无弹性标记，推荐/可选属性需人工确认' };
  }
  return { field: 'strength', status: ContentCheckStatus.Unverifiable, detail: 'strength=unknown 待人工确认' };
}

/**
 * 来源权威（审查 E + 复核 P0-3）：样本/业务数据/待审稿/未知来源，或 domain_default/template_observation
 * 起源，不能自行升级为强制标准。省略角色得到的 unknown 同样不确认强制项。
 */
const NON_AUTHORITATIVE_ROLES = new Set<SourceDocumentRole>([
  SourceDocumentRole.Sample,
  SourceDocumentRole.BusinessData,
  SourceDocumentRole.ReviewTarget,
  SourceDocumentRole.Unknown,
]);
const NON_EXPLICIT_ORIGINS = new Set<RequirementOrigin>([
  RequirementOrigin.DomainDefault,
  RequirementOrigin.TemplateObservation,
]);

// ---------------------------------------------------------------------------
// 主校验
// ---------------------------------------------------------------------------

export function validateProposedRequirement(
  proposed: ProposedRequirement,
  documents: readonly SourceDocument[],
  blocks: readonly SourceBlock[],
): ValidationResult {
  const errors: TaskError[] = [];
  const fail = (errorClass: TaskError['errorClass'], message: string): void => {
    errors.push({ stage: RequirementsTaskStage.Validate, errorClass, message, retryable: false, requirementId: proposed.id });
  };

  if (typeof proposed.id !== 'string' || !proposed.id.trim()) fail(RequirementsErrorClass.SchemaInvalid, 'requirement id 缺失');
  if (!CATEGORIES.has(proposed.category)) fail(RequirementsErrorClass.SchemaInvalid, `category 非法: ${String(proposed.category)}`);
  if (typeof proposed.subject !== 'string' || !proposed.subject.trim()) fail(RequirementsErrorClass.SchemaInvalid, 'subject 缺失');
  if (!OPERATORS.has(proposed.operator)) fail(RequirementsErrorClass.SchemaInvalid, `operator 非法: ${String(proposed.operator)}`);
  if (!STRENGTHS.has(proposed.strength)) fail(RequirementsErrorClass.SchemaInvalid, `strength 非法: ${String(proposed.strength)}`);
  if (!ORIGINS.has(proposed.origin)) fail(RequirementsErrorClass.SchemaInvalid, `origin 非法: ${String(proposed.origin)}`);

  if ((proposed.unit !== undefined && typeof proposed.unit !== 'string')
    || (proposed.description !== undefined && typeof proposed.description !== 'string')
    || (proposed.value != null && !['number', 'string', 'boolean'].includes(typeof proposed.value))
    || (typeof proposed.value === 'number' && !Number.isFinite(proposed.value))) {
    fail(RequirementsErrorClass.SchemaInvalid, '单位、描述或数值类型非法');
  }
  const doc = documents.find(d => d.id === proposed.source?.documentId);
  if (!doc) fail(RequirementsErrorClass.AnchorInvalid, `来源文件不存在: ${String(proposed.source?.documentId)}`);
  const block = blocks.find(b => b.sourceId === proposed.source?.documentId && b.blockId === proposed.source?.blockId);
  if (!block) fail(RequirementsErrorClass.AnchorInvalid, `来源块不存在: ${String(proposed.source?.blockId)}`);
  // 复核 P0-4：表级展示文本不能当连续引文，要求单元格证据（block.type === 'table' 拒绝）
  if (block && block.type === SourceBlockType.Table) {
    fail(RequirementsErrorClass.AnchorInvalid, '表级块是概览展示，不得作为连续引文锚点；引用须落到单元格（cell）块');
  }
  const quote = typeof proposed.source?.quote === 'string' ? proposed.source.quote : '';
  if (!quote.trim()) {
    fail(RequirementsErrorClass.QuoteNotFound, 'quote 缺失：每条要求必须指向原文');
  } else if (block && !quoteMatchesText(block.text, quote)) {
    fail(RequirementsErrorClass.QuoteNotFound, `quote 在来源块文本中不可检索: ${quote.slice(0, 60)}`);
  }
  if (block && proposed.source?.page !== undefined && block.anchor.kind === 'pdf' && block.anchor.page !== proposed.source.page) {
    fail(RequirementsErrorClass.AnchorInvalid, `页码与块锚点不一致: source.page=${proposed.source.page} anchor.page=${block.anchor.page}`);
  }

  // 来源锚点核验（与内容确认分离）
  const sourceVerified = errors.length === 0;

  // 内容一致性校验（仅当来源可核验时才有意义）
  const contentChecks: ContentCheck[] = [];
  if (sourceVerified) {
    proposed = { ...proposed, unit: inferredUnit(proposed, quote) };
    contentChecks.push(checkValueAgainstQuote(proposed, quote));
    contentChecks.push(checkStrength(proposed, quote));
    if (block?.needsReview) {
      contentChecks.push({ field: 'source', status: ContentCheckStatus.Unverifiable, detail: '来源块需要人工复核' });
    }
    // 来源权威（审查 E）：样本/业务数据/待审稿来源与默认/模板观察起源不能作为强制判据
    if (proposed.strength === RequirementStrength.Mandatory
      && ((!Object.values(SourceDocumentRole).includes(doc.role) || NON_AUTHORITATIVE_ROLES.has(doc.role)) || NON_EXPLICIT_ORIGINS.has(proposed.origin))) {
      contentChecks.push({
        field: 'authority',
        status: ContentCheckStatus.Unverifiable,
        detail: '来源权威不足：样本/业务数据/待审稿来源或默认/模板观察起源不能作为强制判据，须人工确认',
      });
    }
    if (proposed.unit) {
      const dimension = quantity(1, proposed.unit).dimension;
      const unitSeen = quoteQuantities(quote).some(q => q.dimension === dimension)
        || normalizeForSearch(quote).includes(proposed.unit)
        || (proposed.unit === 'pt' && /号|磅/.test(quote))
        || (proposed.unit === '元' && /万|亿|人民币/.test(quote));
      contentChecks.push(unitSeen
        ? { field: 'unit', status: ContentCheckStatus.Consistent }
        : { field: 'unit', status: ContentCheckStatus.Unverifiable, detail: `单位 ${proposed.unit} 未在引文明确出现` });
    }
    for (const check of contentChecks) {
      if (check.status === ContentCheckStatus.Inconsistent) {
        fail(RequirementsErrorClass.SchemaInvalid, `内容一致性校验失败[${check.field}]: ${check.detail ?? ''}`);
      }
    }
  }

  // 状态判定：confirmed 仅当来源已核验 + 全部可确定项一致 + 无待复核项
  let status: ExtractionStatus;
  if (!sourceVerified) {
    status = ExtractionStatus.NeedsReview;
  } else if (proposed.origin === RequirementOrigin.Inferred) {
    status = ExtractionStatus.NeedsReview; // 推断项永不自动确认
  } else if (contentChecks.some(c => c.status !== ContentCheckStatus.Consistent)) {
    status = ExtractionStatus.NeedsReview;
  } else {
    status = ExtractionStatus.Confirmed;
  }

  const requirement: Requirement = {
    ...proposed,
    sourceVerified,
    contentChecks,
    extractionStatus: status,
    verification: { method: VerificationMethod.ManualReview, status: VerificationStatus.NotChecked },
  };
  return { requirement, errors };
}

export function validateRequirementIds(requirements: readonly Requirement[]): TaskError[] {
  const seen = new Set<string>();
  const errors: TaskError[] = [];
  for (const requirement of requirements) {
    if (seen.has(requirement.id)) {
      errors.push({
        stage: RequirementsTaskStage.Validate,
        errorClass: RequirementsErrorClass.SchemaInvalid,
        message: `requirement id 重复: ${requirement.id}`,
        retryable: false,
        requirementId: requirement.id,
      });
    }
    seen.add(requirement.id);
  }
  return errors;
}
