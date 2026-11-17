import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { DistillationErrorCode, DistillationLimits, DistillationStage } from '../../../shared/agentDistillation/contracts';
import { EvidenceConfidence, EvidenceSource, extractionSchemaV13, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ExtractionContract } from '../../../shared/agentDistillation/v133';
import { checkCancelled, DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import type { DistillationPrompts } from '../prompts';
import { compactEvidenceReferences, type EvidenceInput, normalizeExtractionEvidence, validateExtractionEvidence, validateExtractionReferences } from '../v13/evidence';
import { extractionOutputContract } from '../v13/extractionOutput';
import { runPrompt, type ValidationFeedback } from '../v13/model';
import { parseContractOutput } from '../v13/outputContract';
import { assertRenderable } from '../v13/rendering';
import { sourceCatalog, sourceReferenceInstructions } from '../v13/sourceReferences';
import { extractionAdapter } from '../v133/compatibility';
import { restoreDerivationProvenance } from '../v133/provenance';
import { type BusinessRiskReview, reviewBusinessRisk } from './businessRisk';
import { isExecutableSkill, partialExperiencePolicy } from './partialSkills';
import { buildProgramAudit, type ProgramAudit } from './programAudit';

export const businessDecisionPolicy = 'single-business-result-v1';
export interface BusinessDecisionCheckpoint {
  policy: string; fingerprint: string; candidate?: ExtractionV13; result?: ExtractionV13; audit?: ProgramAudit;
  reviews: BusinessRiskReview[]; rejected?: { candidate: ExtractionV13; detail: string };
}

function restoreFormMission(candidate: ExtractionV13, sources: EvidenceInput[]): ExtractionV13 {
  const goal = sources.find(source => source.src === EvidenceSource.Form && source.label === '希望帮你做什么' && source.text.trim());
  if (!candidate.agents.mission.responsible && goal) {
    candidate.agents.mission.responsible = compactEvidenceReferences({
      value: goal.text.trim(), src: EvidenceSource.Form, evidence: `${goal.label}：${goal.text.trim()}`, confidence: EvidenceConfidence.High,
    }, sources);
  }
  if (!candidate.agents.mission.tasks.length && !candidate.skills.length && candidate.agents.mission.responsible) {
    candidate.agents.mission.tasks = [{ name: candidate.agents.mission.responsible.value,
      skill_id: null, evidence: candidate.agents.mission.responsible.evidence }];
  }
  return candidate;
}

function normalizeCandidate(value: unknown, original: ExtractionV13, sources: EvidenceInput[], allowDerivations: boolean): ExtractionV13 {
  let candidate = parseContractOutput(extractionOutputContract(extractionSchemaV13, sources, allowDerivations), value) as ExtractionV13;
  candidate.identity.name = original.identity.name;
  candidate.user.observed = original.user.observed;
  candidate.agents.mission.responsible ??= original.agents.mission.responsible;
  if (!candidate.agents.mission.tasks.length && original.agents.mission.tasks.length) {
    candidate.agents.mission.tasks = original.agents.mission.tasks.map((task): ExtractionV13['agents']['mission']['tasks'][number] => ({ ...task, skill_id: null,
      evidence: task.evidence ?? original.skills.find(skill => skill.id === task.skill_id)?.name?.evidence ?? original.agents.mission.responsible?.evidence }));
  }
  restoreFormMission(candidate, sources);
  const skills = new Set(candidate.skills.filter(isExecutableSkill).map(skill => skill.id));
  for (const task of candidate.agents.mission.tasks) {
    if (task.skill_id && !skills.has(task.skill_id)) task.skill_id = null;
    if (!task.skill_id && !task.evidence) task.evidence = candidate.agents.mission.responsible?.evidence;
  }
  for (const route of candidate.agents.routing) if (route.skill_id && !skills.has(route.skill_id)) route.skill_id = null;
  candidate.skills.forEach(skill => skill.steps.forEach((step, index) => { step.no = index + 1; }));
  candidate = normalizeExtractionEvidence(candidate, sources);
  if (allowDerivations) candidate = restoreDerivationProvenance(candidate, original, sources);
  validateExtractionEvidence(candidate, sources, '', allowDerivations);
  validateExtractionReferences(candidate, true);
  assertRenderable(candidate, true);
  return compactEvidenceReferences(candidate, sources);
}

export async function decideBusiness(options: {
  original: ExtractionV13; prompts: DistillationPrompts; sources: EvidenceInput[]; generate: GenerateText; signal: AbortSignal; directory: string;
  checkpoint?: BusinessDecisionCheckpoint; previous?: unknown; save: (checkpoint: BusinessDecisionCheckpoint) => void;
  onStage: (stage: DistillationStage) => void; onValidationError?: (feedback: ValidationFeedback) => void;
  validateCandidate?: (candidate: ExtractionV13) => void;
}): Promise<BusinessDecisionCheckpoint> {
  const allowDerivations = Boolean(options.prompts.v13?.extractionContract);
  const deferProfileCompletion = options.prompts.v13?.extractionContract === ExtractionContract.V140;
  const original = compactEvidenceReferences(options.original, options.sources);
  const reviewBaseline = restoreFormMission(structuredClone(original), options.sources);
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([businessDecisionPolicy, original, sourceCatalog(options.sources), options.prompts])).digest('hex');
  const checkpoint = options.checkpoint ?? { policy: businessDecisionPolicy, fingerprint, reviews: [] };
  if (checkpoint.fingerprint !== fingerprint) throw new DistillationError(DistillationErrorCode.SourceMismatch, 'Business decision checkpoint differs from its inputs');
  const save = () => options.save(checkpoint);
  const accept = async (value: unknown): Promise<ExtractionV13> => {
    delete checkpoint.result;
    delete checkpoint.audit;
    let candidate: ExtractionV13;
    try { candidate = normalizeCandidate(value, original, options.sources, allowDerivations); }
    catch (error) {
      if (error instanceof DistillationError && error.code === DistillationErrorCode.MissingFacts) throw new Error(error.message);
      throw error;
    }
    checkpoint.candidate = candidate;
    save();
    try {
      options.validateCandidate?.(candidate);
      await reviewBusinessRisk({ original: reviewBaseline, candidate, sources: options.sources, generate: options.generate, signal: options.signal,
        history: checkpoint.reviews, save, allowDerivations, deferProfileCompletion, onStage: options.onStage, onValidationError: options.onValidationError });
    } catch (error) {
      if (!(error instanceof DistillationError)) { checkpoint.rejected = { candidate, detail: error instanceof Error ? error.message : String(error) }; save(); }
      throw error;
    }
    checkCancelled(options.signal);
    checkpoint.audit = buildProgramAudit(original, candidate);
    checkpoint.result = candidate;
    save();
    return candidate;
  };
  const cached = checkpoint.result ?? checkpoint.candidate ?? options.previous;
  if (cached) {
    try { await accept(cached); }
    catch (error) { if (error instanceof DistillationError && error.code !== DistillationErrorCode.InvalidOutput && error.code !== DistillationErrorCode.MissingFacts) throw error; }
  }
  if (!checkpoint.result) {
    await runPrompt({ generate: request => {
      options.onStage(DistillationStage.Resolve);
      return options.generate({ ...request, stage: DistillationStage.Resolve, maxOutputTokens: request.maxOutputTokens ?? DistillationLimits.ResolvedOutputTokens });
    }, signal: options.signal, structuredRepair: true, allowDerivations, deferProfileCompletion, onValidationError: options.onValidationError,
    initialCandidate: checkpoint.rejected?.candidate, initialFeedback: checkpoint.rejected?.detail,
    outputContract: extractionOutputContract(extractionSchemaV13, options.sources, allowDerivations),
    prompt: `${options.prompts.v13!.resolve}\n\n# 平台单一结果协议（覆盖旧输出格式）\n你负责根据岗位目标、任务安排与资料决定最终业务口径。识别真实矛盾并自动判断版本、适用范围、条件和优先级；不要求人工裁决。没有依据时保留限制、说明条件或保留待补充任务，不编造事实或权限。普通重复、分类和表述差异无需作为失败或冲突。\n只返回最终 extraction 对象的 identity、soul、user、agents、skills 五个字段；不要返回 decisions、changes、notices、conflicts、路径审计或 Markdown。程序从结果生成审计、编号和文档，你不需要维护两份一致结果。保留已有结构与 Skill id。所有原文业务数字、条件和必要的职责必须能从结果及引用资料中执行；不能只写空泛步骤。cross_task_candidates 可以归入规则或保留，由程序在最终文档中完整呈现。${sourceReferenceInstructions}`,
    schema: `${options.prompts.v13!.schema.split('## 4. 输入变量')[0]}\n平台输出格式覆盖：只返回包含 identity、soul、user、agents、skills 的最终对象，不返回审计或 Markdown。${sourceReferenceInstructions}\n${partialExperiencePolicy}${`\n${extractionAdapter(options.prompts.v13!)}`}`,
    variables: { 'extraction.json': original, 'conflicts.json': { conflicts: [] }, sources: sourceCatalog(options.sources),
      ...(checkpoint.rejected ? { previousFeedback: checkpoint.rejected.detail } : {}) },
    validate: text => accept(JSON.parse(text)) });
  }
  checkCancelled(options.signal);
  const directory = path.join(options.directory, 'decision-v2');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  for (const [name, value] of Object.entries({ 'extraction.resolved.json': checkpoint.result, 'audit.json': checkpoint.audit,
    'sources.json': sourceCatalog(options.sources), 'review.json': checkpoint.reviews })) {
    await fs.writeFile(path.join(directory, name), JSON.stringify(value, null, 2), { mode: 0o600 });
    checkCancelled(options.signal);
  }
  return checkpoint;
}
