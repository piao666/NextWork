import crypto from 'node:crypto';

import { z } from 'zod';

import { ExtractionKey, skillSchema, sliceSchemas, V13Limits } from '../../../shared/agentDistillation/v13';
import { checkCancelled, InvalidModelJsonError, TruncatedModelOutputError } from '../errors';
import { type EvidenceInput, normalizeExtractionEvidence, validateExtractionEvidence } from './evidence';
import { extractionOutputContract } from './extractionOutput';
import { extractionFragmentRules } from './extractionRequest';
import { runPrompt } from './model';
import { OutputStructureError } from './outputContract';
import { prepareReferenceFields } from './sourceReferences';
import { parseModelJson } from './structuredRepair';

export interface BaseExtractionRecoveryCheckpoint {
  fingerprint: string;
  split: string[];
  parts: Record<string, unknown>;
}

const recoveryPolicy = 'base-extraction-parts-v2';
const skillPlanEntrySchema = skillSchema.pick({ id: true, name: true, description: true });
const skillPlanSchema = z.array(skillPlanEntrySchema).max(V13Limits.Skills)
  .refine(skills => new Set(skills.map(skill => skill.id)).size === skills.length, 'Duplicate skill IDs');
const skillPlanInstructions = '只列出原始输入有依据的技能清单，每项仅含 id、name、description，不展开步骤；清单覆盖全部有依据的任务，不因后续分段而增加、删除或合并技能。';
const fragmentInstructions = '本次是基础提取的分段恢复，不是重新定义员工。保留原始输入、字段语义、全部业务条件和来源约束。只提取 extractionPart 指定的栏目或单个技能，不输出其他栏目；不要复制整份 schema 或推理过程。分段输出必须是完整 JSON，不能用空值、空数组或删掉限制来绕过长度上限。原始输入没有依据的内容仍保持原有空值规则，不编造技能。';

function canSplit(error: unknown): boolean {
  return error instanceof TruncatedModelOutputError || error instanceof InvalidModelJsonError || error instanceof OutputStructureError;
}

export async function extractBaseWithRecovery<Result>(options: {
  request: Parameters<typeof runPrompt<Result>>[0];
  key: ExtractionKey;
  sources: EvidenceInput[];
  usesReferences: boolean;
  checkpoint?: BaseExtractionRecoveryCheckpoint;
  save: (checkpoint: BaseExtractionRecoveryCheckpoint) => void;
}): Promise<Result> {
  const { request, key, sources } = options;
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({ policy: recoveryPolicy, key,
    prompt: request.prompt, schema: request.schema, variables: request.variables, sources,
    usesReferences: options.usesReferences, allowDerivations: request.allowDerivations })).digest('hex');
  const checkpoint = options.checkpoint?.fingerprint === fingerprint ? options.checkpoint
    : { fingerprint, split: [], parts: {} };
  const save = () => { checkCancelled(request.signal); options.save(checkpoint); };
  const markSplit = (location: string) => {
    if (!checkpoint.split.includes(location)) {
      checkpoint.split.push(location);
      save();
      console.warn(`[Distillation] Splitting base extraction task=${key} part=${location}`);
    }
  };
  if (!checkpoint.split.includes(key)) {
    try { return await runPrompt({ ...request, stopAtOutputLimit: true }); }
    catch (error) {
      if (!canSplit(error)) throw error;
      markSplit(key);
    }
  }

  const parse = (schema: z.ZodType, value: unknown, root: string): unknown => {
    const prepared = options.usesReferences ? prepareReferenceFields(value, sources) : value;
    const result = normalizeExtractionEvidence(schema.parse(prepared), sources);
    validateExtractionEvidence(result, sources, root, request.allowDerivations);
    return result;
  };
  const ask = async (schema: z.ZodType, location: string, root: string, context?: unknown): Promise<unknown> => {
    checkCancelled(request.signal);
    if (Object.hasOwn(checkpoint.parts, location)) return parse(schema, checkpoint.parts[location], root);
    const envelope = z.object({ value: schema }).strict();
    const result = await runPrompt({ ...request, initialCandidate: undefined, initialFeedback: undefined,
      outputContract: extractionOutputContract(envelope, sources, request.allowDerivations),
      structuredRepair: false, stopAtOutputLimit: true,
      prompt: `${request.prompt}\n\n${fragmentInstructions}`,
      schema: `${extractionFragmentRules(request.schema ?? '', key)}\n\n本次只返回下列分段 schema，覆盖原完整切片的输出形状；原证据与业务约束继续有效：\n${JSON.stringify(z.toJSONSchema(envelope, { unrepresentable: 'any' }))}`,
      variables: { ...request.variables, extractionPart: { path: location, context } },
      onValidationError: feedback => request.onValidationError?.({ ...feedback, detail: `[${location}] ${feedback.detail}` }),
      validate: text => {
        const raw = parseModelJson(text);
        const shell = z.object({ value: z.unknown() }).strict().parse(raw);
        return parse(schema, shell.value, root);
      },
    });
    checkpoint.parts[location] = result;
    save();
    return result;
  };

  const recover = async (schema: z.ZodType, location: string, root: string, context?: unknown): Promise<unknown> => {
    checkCancelled(request.signal);
    if (Object.hasOwn(checkpoint.parts, location)) return parse(schema, checkpoint.parts[location], root);
    if (!checkpoint.split.includes(location)) {
      try { return await ask(schema, location, root, context); }
      catch (error) {
        if (!canSplit(error) || !(schema instanceof z.ZodObject) || 'evidence' in schema.shape) throw error;
        markSplit(location);
      }
    }
    if (!(schema instanceof z.ZodObject)) throw new Error(`Unsupported extraction split: ${location}`);
    const fields: Record<string, unknown> = {};
    for (const [field, child] of Object.entries(schema.shape)) {
      fields[field] = await recover(child as z.ZodType, `${location}.${field}`, `${root}.${field}`, context);
    }
    const value = parse(schema, fields, root);
    checkpoint.parts[location] = value;
    save();
    return value;
  };

  let slice: unknown;
  if (key === ExtractionKey.Skills) {
    let plan = Object.hasOwn(checkpoint.parts, 'skills.plan')
      ? parse(skillPlanSchema, checkpoint.parts['skills.plan'], 'skills') as z.infer<typeof skillPlanSchema> : undefined;
    if (!plan && !checkpoint.split.includes('skills.plan')) {
      try { plan = await ask(skillPlanSchema, 'skills.plan', 'skills', skillPlanInstructions) as z.infer<typeof skillPlanSchema>; }
      catch (error) {
        if (!canSplit(error)) throw error;
        markSplit('skills.plan');
      }
    }
    if (!plan) {
      const count = await ask(z.number().int().min(0).max(V13Limits.Skills), 'skills.plan.count', 'skills',
        `${skillPlanInstructions} 本次只统计技能数量，value 为整数，不输出清单或解释；原始输入无可提取任务时才允许为0。`) as number;
      plan = [];
      for (let index = 0; index < count; index += 1) {
        const id = `skill-${String(index + 1).padStart(2, '0')}`;
        const entry = await recover(skillPlanEntrySchema.extend({ id: z.literal(id) }), `skills.plan.${index}`, `skills[${index}]`, {
          instruction: skillPlanInstructions, total: count, index, id, previousSkills: plan,
        });
        plan.push(entry as z.infer<typeof skillPlanEntrySchema>);
      }
      plan = parse(skillPlanSchema, plan, 'skills') as z.infer<typeof skillPlanSchema>;
      checkpoint.parts['skills.plan'] = plan;
      save();
    }
    const skills: unknown[] = [];
    for (const [index, entry] of plan.entries()) {
      const fixedSchema = skillSchema.extend({ id: z.literal(entry.id) });
      const skill = await recover(fixedSchema, `skills.${index}`, `skills[${index}]`, { skill: entry, skillCatalog: plan });
      skills.push(skill);
    }
    slice = skills;
  } else {
    const schema = (sliceSchemas[key].shape as Record<string, z.ZodType>)[key];
    slice = await recover(schema, key, key);
  }
  checkCancelled(request.signal);
  try {
    const result = await request.validate(JSON.stringify({ [key]: slice }));
    checkCancelled(request.signal);
    return result;
  } catch (error) {
    checkCancelled(request.signal);
    checkpoint.parts = {};
    save();
    throw error;
  }
}
