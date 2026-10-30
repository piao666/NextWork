import crypto from 'node:crypto';
import fs from 'node:fs';

import { z } from 'zod';

import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import defaults from './prompts.v1.json';
import { v13PromptsSchema } from './v13/prompts';
import { v133Prompts, v133PromptVersion } from './v133/prompts';

const promptSchema = z.object({
  version: z.string().min(1).max(100),
  plan: z.string().min(20).max(20000), extract: z.string().min(20).max(20000),
  reconcile: z.string().min(20).max(20000), vision: z.string().min(20).max(20000),
  repair: z.string().min(10).max(5000),
  v13: v13PromptsSchema.optional(),
}).strict();
export type DistillationPrompts = z.infer<typeof promptSchema>;
export const legacyDistillationPrompts = promptSchema.parse(defaults);

export function loadDistillationPrompts(overridePath?: string): DistillationPrompts {
  try {
    if (overridePath && fs.existsSync(overridePath)) {
      if (fs.statSync(overridePath).size > 256 * 1024) throw new DistillationError(DistillationErrorCode.TooLarge);
      return promptSchema.parse(JSON.parse(fs.readFileSync(overridePath, 'utf8').replace(/^\uFEFF/, '')));
    }
    return promptSchema.parse({ ...defaults, version: v133PromptVersion, v13: v133Prompts });
  } catch (error) {
    if (error instanceof DistillationError) throw error;
    throw new DistillationError(DistillationErrorCode.InvalidInput, 'Invalid distillation prompt configuration');
  }
}

export function promptFingerprint(prompts: DistillationPrompts): string {
  return `${prompts.version}:${crypto.createHash('sha256').update(JSON.stringify(prompts)).digest('hex').slice(0, 12)}`;
}
