import { z } from 'zod';

import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { DistillationError } from '../errors';

export class OutputStructureError extends DistillationError {
  constructor(detail: string) { super(DistillationErrorCode.InvalidOutput, detail); }
}

export interface OutputContract {
  schema: z.ZodType;
  prepare?: (value: unknown) => unknown;
  evidenceLeaf?: (value: unknown) => { value: string; evidence: string; src: string; confidence: string } | undefined;
}

const recordOf = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;

function innerSchema(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault || schema instanceof z.ZodReadonly) {
    return innerSchema(schema.unwrap() as z.ZodType);
  }
  return schema;
}

export function normalizeContractOutput(contract: OutputContract, input: unknown): unknown {
  let evidenceReady = false;
  const visit = (schema: z.ZodType, value: unknown): unknown => {
    if (value === null || value === undefined) return value;
    const target = innerSchema(schema);
    if (target instanceof z.ZodUnion) {
      const matches = target.options.flatMap(option => {
        const candidate = visit(option as z.ZodType, value);
        return (option as z.ZodType).safeParse(candidate).success ? [candidate] : [];
      });
      return matches.length && matches.every(candidate => JSON.stringify(candidate) === JSON.stringify(matches[0])) ? matches[0] : value;
    }
    if (target instanceof z.ZodArray) {
      if (Array.isArray(value)) return value.map(item => visit(target.element as z.ZodType, item));
      const item = visit(target.element as z.ZodType, value);
      return (target.element as z.ZodType).safeParse(item).success ? [item] : value;
    }
    const record = recordOf(value);
    if (target instanceof z.ZodObject && record) {
      const result = { ...record };
      for (const [key, childSchema] of Object.entries(target.shape) as Array<[string, z.ZodType]>) {
        if (!Object.hasOwn(record, key)) continue;
        const child = record[key];
        if (innerSchema(childSchema) instanceof z.ZodString && Object.hasOwn(target.shape, 'evidence') && recordOf(child)) {
          const leaf = evidenceReady ? contract.evidenceLeaf?.(child) : undefined;
          if (leaf) {
            for (const field of ['evidence', 'src', 'confidence'] as const) {
              if (!Object.hasOwn(target.shape, field)) continue;
              if (result[field] !== undefined && result[field] !== leaf[field]) {
                throw new Error(`Conflicting ${field} in wrapped ${key}; preserve both sources and repair this field explicitly`);
              }
              result[field] = leaf[field];
            }
            result[key] = leaf.value;
            continue;
          }
        }
        result[key] = visit(childSchema, child);
      }
      return result;
    }
    if (record && Object.keys(record).length === 1 && Object.hasOwn(record, 'value')
      && (target instanceof z.ZodString || target instanceof z.ZodNumber || target instanceof z.ZodBoolean || target instanceof z.ZodEnum)) {
      return target.safeParse(record.value).success ? record.value : value;
    }
    return value;
  };
  const normalized = visit(contract.schema, input);
  evidenceReady = true;
  return visit(contract.schema, contract.prepare ? contract.prepare(normalized) : normalized);
}

export function parseContractOutput(contract: OutputContract, value: unknown): unknown {
  return contract.schema.parse(normalizeContractOutput(contract, value));
}

export function outputContractInstructions(contract: OutputContract): string {
  const schema = z.toJSONSchema(contract.schema, { io: 'input', unrepresentable: 'any', reused: 'ref' });
  return `\n# 程序输出结构契约\n以下结构与程序校验来自同一份定义，字段类型以它为准，不沿用其他字段的形状。不要猜测缺失内容或来源，不增加未声明字段。修复轮次中它描述修复完成后的结果，回复方式仍遵循当轮的完整结果或patches协议。\n${JSON.stringify(schema)}`;
}
