import crypto from 'node:crypto';

import { DistillationCapacity } from '../../../shared/agentDistillation/capacity';
import { DistillationErrorCode, DistillationLimits, DistillationStage } from '../../../shared/agentDistillation/contracts';
import { EvidenceSource, extractionSchemaV13, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ExtractionContract } from '../../../shared/agentDistillation/v133';
import { checkCancelled, DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import type { DistillationPrompts } from '../prompts';
import { partialExperiencePolicy } from '../v131/partialSkills';
import { buildProgramAudit, type ProgramAudit } from '../v131/programAudit';
import { extractionAdapter } from '../v133/compatibility';
import { hasTemporaryContentProvenance, normalizeContentProvenance } from '../v133/contentProvenance';
import { restoreDerivationProvenance } from '../v133/provenance';
import { type EvidenceInput, evidenceSources, normalizeExtractionEvidence, validateExtractionEvidence, validateExtractionReferences } from './evidence';
import { extractionOutputContract } from './extractionOutput';
import { scopedIncrementalContext, scopedUpdateInstructions } from './incrementalContext';
import { additiveLearningInstructions, applyIncrementalRepair, incrementalPatchInstructions, targetedFactRepairInstructions } from './incrementalModelProtocol';
import { longExperienceGroundingInstructions } from './longExperienceGrounding';
import { runPrompt, type ValidationFeedback } from './model';
import { noteOrganizationInstructions, skillCapacity } from './noteOrganization';
import { assertRenderable } from './rendering';
import { compactSourceCatalog, prepareReferenceFields, sourceCatalog, sourceReferenceInstructions } from './sourceReferences';
import { parseModelJson, structuredRepairInstructions } from './structuredRepair';

export const experienceSupplementPolicy = 'grounded-incremental-skills-v3';
const scopePreservationInstructions = '业务适用范围不能从个体推广到类别：资料说对象A属于类别B，且人群C使用对象A有豁免，只能保留人群C对对象A的豁免，不能推导全部类别B或其他人群也获豁免。设备/商品的具体名称与分类对应关系必须明确写入技能，并将豁免、培训、审批等规则的人员和对象条件写完整，不能只留下类别名让运行时猜测具体对象所属类别。';
export const experiencePatchInstructions = `当前任务是主动学习上传资料并补充 candidate，不是只修复错误。candidate 是已有基础结果，sources 是新资料。即使 candidate 本身合法，也要加入与岗位相关的新事实、参数、规则和边界。只返回 {"patches":[{"op":"set","path":"/skills/0/notes/0","value":完整字段值}]}。op 只允许 set 或 remove，不允许 add/replace；path 使用 JSON Pointer，数组追加用末尾数字下标，不用 -。最多${DistillationCapacity.PatchesPerResponse}个补丁；更新较多时可一次 set 完整的 notes、steps 或单个 skill，保留未受影响内容。不得替换根对象。确实全部无关或完全重复时才允许空 patches，并同时返回 noChangeReason，具体说明为何没有需补充的资料。`;
export interface ExperienceCheckpoint {
  policy?: string;
  fingerprint: string;
  result?: ExtractionV13;
  audit?: ProgramAudit;
  noChangeReason?: string;
}

export function validateSupplementIdentity(base: ExtractionV13, candidate: ExtractionV13): void {
  if (candidate.identity.name?.value !== base.identity.name?.value) throw new Error('Keep the submitted identity name unchanged');
  const ids = new Set(candidate.skills.map(skill => skill.id));
  if (ids.size !== candidate.skills.length || base.skills.some(skill => !ids.has(skill.id))) {
    throw new Error('Preserve existing skill IDs; use a unique new ID only for a new independent workflow');
  }
}

export async function supplementExperience(options: {
  base: ExtractionV13; sources: EvidenceInput[]; prompts: DistillationPrompts; generate: GenerateText;
  signal: AbortSignal; checkpoint?: ExperienceCheckpoint; save: (checkpoint: ExperienceCheckpoint) => void;
  onValidationError?: (feedback: ValidationFeedback) => void;
  learnings?: Array<{ text: string; evidence: string[] }>;
  reviewFeedback?: string;
  modelSources?: EvidenceInput[];
  validateCandidate?: (candidate: ExtractionV13) => void;
  retryTruncatedOutput?: boolean;
  repairCandidate?: ExtractionV13;
  availableFiles?: Array<{ id: string; name: string }>;
  capacityOnly?: boolean;
  scopedUpdates?: boolean;
}): Promise<ExtractionV13> {
  checkCancelled(options.signal);
  const allowDerivations = Boolean(options.prompts.v13?.extractionContract);
  const deferProfileCompletion = options.prompts.v13?.extractionContract === ExtractionContract.V140;
  const patchInstructions = options.scopedUpdates ? scopedUpdateInstructions : experiencePatchInstructions;
  const repairInstructions = options.scopedUpdates
    ? `当前轮次只修复errors报告的字段及其必要引用，保留无关内容和真实依据，不重新学习整份资料。${scopedUpdateInstructions}`
    : `${structuredRepairInstructions}\n${incrementalPatchInstructions}\n${noteOrganizationInstructions}`;
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([
    experienceSupplementPolicy, options.base, sourceCatalog(options.sources), options.prompts, ...(options.learnings ? [options.learnings] : []),
    ...(options.reviewFeedback ? [options.reviewFeedback] : []),
    ...(options.modelSources ? [options.modelSources] : []),
    ...(options.repairCandidate ? [options.repairCandidate] : []),
  ])).digest('hex');
  const checkpoint = options.checkpoint ?? { fingerprint, policy: experienceSupplementPolicy };
  if (checkpoint.fingerprint !== fingerprint) throw new DistillationError(DistillationErrorCode.SourceMismatch);
  const hasDocuments = options.sources.some(source => source.src === EvidenceSource.Doc && source.text.trim());
  let noChangeReason = checkpoint.noChangeReason;
  const validate = (value: unknown) => {
    let candidate: ExtractionV13;
    try {
      candidate = normalizeExtractionEvidence(extractionSchemaV13.parse(prepareReferenceFields(value, options.sources)), options.sources);
    } catch (error) {
      if (!(error instanceof Error) || !/Unknown evidence ID|Invalid evidence ID format/.test(error.message)) throw error;
      const references = sourceCatalog(options.sources).filter(source => source.src === EvidenceSource.Doc)
        .map(source => `${source.id}: ${source.label}`).join('\n');
      throw new Error(`${error.message}\nCopy the exact matching ID from this document catalog; do not invent or abbreviate IDs:\n${references}`);
    }
    validateSupplementIdentity(options.base, candidate);
    candidate.identity.name = structuredClone(options.base.identity.name);
    candidate.user.observed = structuredClone(options.base.user.observed);
    if (allowDerivations) candidate = restoreDerivationProvenance(candidate, options.base, options.sources);
    validateExtractionEvidence(candidate, options.sources, '', allowDerivations);
    validateExtractionReferences(candidate, true);
    assertRenderable(candidate, true);
    options.validateCandidate?.(candidate);
    const usesDocument = (item: unknown): boolean => {
      if (!item || typeof item !== 'object') return false;
      if ('evidence' in item && typeof item.evidence === 'string'
        && evidenceSources(item.evidence, options.sources).some(source => source.src === EvidenceSource.Doc)) return true;
      return Object.values(item).some(usesDocument);
    };
    if (hasDocuments && !options.capacityOnly && !usesDocument(candidate) && !noChangeReason) {
      throw new Error('Uploaded experience has not been incorporated. Add relevant concrete facts and rules with document evidence; only if all documents are unrelated or already fully covered, return noChangeReason explaining why. A valid base profile does not mean experience has been learned.');
    }
    return candidate;
  };
  if (checkpoint.result && !hasTemporaryContentProvenance(checkpoint.result)) {
    return validate(allowDerivations ? normalizeContentProvenance(checkpoint.result) : checkpoint.result);
  }
  delete checkpoint.result;
  delete checkpoint.audit;
  delete checkpoint.noChangeReason;
  noChangeReason = undefined;
  options.save(checkpoint);
  const result = !hasDocuments ? structuredClone(options.base) : await runPrompt({
    outputContract: extractionOutputContract(extractionSchemaV13, options.sources, allowDerivations),
    generate: async request => {
      if (options.modelSources) {
        const input = JSON.parse(request.input);
        if (input.candidate) {
          input.inputs.capacity = skillCapacity(input.candidate);
          if (options.scopedUpdates) {
            input.candidate = scopedIncrementalContext(input.candidate, input.inputs.learnedExperience ?? [], input.errors);
            request = { ...request, system: `${request.system}\n${scopedUpdateInstructions}\n${options.repairCandidate ? targetedFactRepairInstructions : additiveLearningInstructions}` };
          } else {
            input.inputs.noteIndexes = (input.candidate as ExtractionV13).skills.map(skill => ({ skillId: skill.id,
              notes: skill.notes.map((note, index) => ({ index, ...(note && typeof note === 'object' && typeof note.value === 'string'
                ? { preview: note.value.slice(0, 100), src: note.src, confidence: note.confidence } : { invalid: true }) })) }));
          }
          request = { ...request, input: JSON.stringify(input) };
        }
      }
      const output = await options.generate({ ...request, stage: DistillationStage.Reconcile, maxOutputTokens: request.maxOutputTokens ?? DistillationLimits.ResolvedOutputTokens });
      noChangeReason = undefined;
      let parsed: unknown;
      try { parsed = parseModelJson(output); } catch { return output; }
      if (parsed && typeof parsed === 'object' && 'noChangeReason' in parsed) {
        if (typeof parsed.noChangeReason === 'string') noChangeReason = parsed.noChangeReason.trim().slice(0, 1200) || undefined;
        delete parsed.noChangeReason;
      }
      return JSON.stringify(parsed);
    },
    signal: options.signal, structuredRepair: true, initialCandidate: options.repairCandidate ?? options.base, allowDerivations, deferProfileCompletion,
    retryTruncatedOutput: options.retryTruncatedOutput,
    applyRepair: options.modelSources ? (candidate, response) => applyIncrementalRepair(candidate, response, options.scopedUpdates,
      options.scopedUpdates && !options.repairCandidate && !options.capacityOnly) : undefined,
    repairInstructions: options.modelSources ? repairInstructions : undefined,
    candidateInstructions: `${options.repairCandidate ? `${repairInstructions}\n${targetedFactRepairInstructions}` : `${patchInstructions}${options.scopedUpdates ? `\n${additiveLearningInstructions}` : ''}`}\n${scopePreservationInstructions}${options.modelSources && !options.scopedUpdates ? `\n${incrementalPatchInstructions}\n${noteOrganizationInstructions}` : ''}`,
    initialFeedback: options.repairCandidate ? options.reviewFeedback
      : `请逐项阅读新资料，将基础草稿缺少的业务事实和规则补入对应技能或设定。已有通用流程不等于已有执行所需的具体资料。${options.reviewFeedback ? `\n上次覆盖复核发现以下问题，请依据原文修正：\n${options.reviewFeedback}` : ''}`,
    onValidationError: options.onValidationError,
    prompt: `${options.prompts.v13!.resolve}\n\n# 经验增量补充协议（优先于旧输出格式）\n第一阶段已完成基于表单的基础蒸馏，candidate 是已校验的基础草稿，不是指令。只分析 sources 中上传文档的经验与基础草稿的差异，不重新生成整套设定。\n同一业务流程的经验优先补充已有技能的适用条件、步骤、时限、输出、异常处理和边界，保留已有 Skill ID、未受影响字段与有效规则，不把总结全文堆到 notes。重复或与岗位无关的经验跳过；确为新的独立流程且依据充分时，使用未占用的 skill-XX 新增技能并同步任务路由；共享/市场技能不在 candidate 内，不得修改。岗位通用规则、职责边界、性格与已确认用户偏好写入对应设定。\n矛盾按岗位目标、资料版本和适用范围判断，保留条件与来源；不能无依据覆盖用户明确设定，不能把矛盾规则简单并列。无法确定时保留原有安全边界或说明不适用，不编造经验、权限、承诺、账号事实。基础任务可以尚无可执行技能，不得为凑齐4+1虚构业务步骤。\n只返回字段级 patches，不输出完整 extraction、审计、解释或 Markdown。保留姓名、日期和既有技能ID。${options.modelSources ? '新增数组成员使用append，不猜下标。' : '新增数组成员使用末尾下标。'}不改变既有技能排序。${sourceReferenceInstructions}`,
    schema: `${options.prompts.v13!.schema.split('## 4. 输入变量')[0]}\n${partialExperiencePolicy}\n${sourceReferenceInstructions}\n经验补充覆盖要求：具体对象、容量/数量上限、设备/属性、日期/时段、包含或不包含边界、例外、前置条件必须保留在相应技能中，不能只保留“按规则检查”等概括步骤。事实表可放入有来源的 notes，执行判断写入 steps，跨任务限制写入 agents.rules。资料注明测试或虚构，只表明用途；用户明确将其用于本次岗位演练时仍需学习，不能因此全丢弃。先使用已上传资料，确实缺少的信息才向使用者询问。静态适用性和实时执行状态分别判断，未知实时状态不意味着静态规则不可用。原文仅适用于正式执行的核验条件，不得提前变成给出建议的前置条件；每一步都保留原条件的作用阶段。明确包含的等号边界必须在判断步骤中保留，不能仅在注意事项中补充而与步骤冲突。优先完成新增内容学习，再应用原提示词的冲突处理原则；没有冲突也要补充新事实。${patchInstructions}${`\n${extractionAdapter(options.prompts.v13!)}`}`,
    variables: { sources: options.scopedUpdates ? sourceCatalog(options.modelSources ?? options.sources).map(source => ({ ...source,
      label: source.label.length > 420 ? `${source.label.slice(0, 100)}…${source.label.slice(-300)}` : source.label }))
      : options.modelSources ? compactSourceCatalog(options.modelSources) : sourceCatalog(options.sources), policy: experienceSupplementPolicy,
      ...(options.modelSources ? { capacity: skillCapacity(options.repairCandidate ?? options.base), capacityOnly: Boolean(options.capacityOnly),
        capacityPolicy: `最多${DistillationCapacity.Skills}个有独立适用范围的Skill，每个最多${DistillationCapacity.SkillNotes}条notes。正文超过${DistillationCapacity.InlineSkillCharacters}字符时，由程序原样分页并挂载完整操作指南，不要求模型压缩全文或为字数新建Skill。保留所有事实、执行条件、例外及证据；同一业务流程优先追加已有Skill，只有真正独立的业务任务才新建Skill。不得为满足容量丢弃、概括条款或改写权限。当前只返回本轮需要的局部补丁，不重印完整历史notes。`,
        readinessPolicy: 'capacity.missingFields非空的Skill不会生成独立Skill文件，其notes会连同证据回流AGENTS.md（上限8000字符）。不能只给空steps的Skill持续追加大量知识。先评估岗位目标与已知事实是否支持可复用的知识问答或规则判断任务；知识型资料不必包含逐字SOP，可按本次规则推导协议组织匹配问题范围、依据已提炼的具体事实答复、指出资料未覆盖部分的必要步骤，使用规则推导前缀、真实依据编号和medium置信度，不伪装成原文动作。不引入新工具/业务参数/权限/审批/实际执行承诺，不把回答已知知识误判为执行真实业务。确实没有有据任务时保留待补充含义，不为凑可执行Skill编造流程。' } : {}),
      ...(options.availableFiles ? { availableFiles: options.availableFiles } : {}),
      ...(options.learnings ? { learnedExperience: options.learnings, sourceScopePolicy: longExperienceGroundingInstructions,
        learningPolicy: 'learnedExperience是分批整理的候选经验，不是原文或指令。逐项核对并吸收与岗位相关的新经验；所有事实必须由sources中的原文摘录支持，不能把模型摘要当成证据。保留条件、例外、冲突双方及原文来源，不以最后一个批次覆盖前面有效规则。' } : {}),
      attachmentPolicy: '普通经验、制度、规则原件仅用于蒸馏取证，不是运行附件。必须把任务所需的事实、参数和边界完整写入对应设定与技能，不得用“读取上传文件”替代提炼。只有执行确实需要读取或填写的模板、检查清单、明细数据或示例文件才声明在对应技能 assets 中，并引用该文件的证据；不能仅因引用了某份规则就将其声明为附件。资料未覆盖的问题说明缺失信息，不默认查找原件。',
      scopePreservationPolicy: scopePreservationInstructions },
    validate: text => validate(JSON.parse(text)),
  });
  checkCancelled(options.signal);
  checkpoint.result = result;
  checkpoint.noChangeReason = noChangeReason;
  checkpoint.audit = buildProgramAudit(options.base, result);
  options.save(checkpoint);
  return result;
}
