import { z } from 'zod';

import { ResolutionContract } from '../../../shared/agentDistillation/v131';
import { RenderingContract } from '../../../shared/agentDistillation/v132';
import { ExtractionContract } from '../../../shared/agentDistillation/v133';
import { automaticResolutionPrompt, automaticVerificationPrompt } from './automaticResolution';
import extractAgents from './prompts/extract-agents.json';
import extractIdentity from './prompts/extract-identity.json';
import extractSkill from './prompts/extract-skill.json';
import extractSoul from './prompts/extract-soul.json';
import extractUser from './prompts/extract-user.json';
import reconcile from './prompts/reconcile.json';
import renderAgents from './prompts/render-agents.json';
import renderIdentity from './prompts/render-identity.json';
import renderSkill from './prompts/render-skill.json';
import renderSoul from './prompts/render-soul.json';
import renderUser from './prompts/render-user.json';
import schema from './prompts/schema.json';

const prompt = z.string().min(20).max(30000);
const group = z.object({ identity: prompt, soul: prompt, user: prompt, agents: prompt, skills: prompt }).strict();
export const v13PromptsSchema = z.object({
  extract: group, render: group, reconcile: prompt, schema: prompt, resolve: prompt.optional(), verify: prompt.optional(),
  resolutionContract: z.literal(ResolutionContract.V131).optional(), decisions: prompt.optional(),
  renderingContract: z.literal(RenderingContract.V132).optional(),
  extractionContract: z.literal(ExtractionContract.V133).optional(),
}).strict().superRefine((value, context) => {
  if (value.resolutionContract && (!value.resolve || !value.decisions)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'v1.3.1 requires resolve and decisions prompts' });
  }
  if (value.renderingContract && !value.resolutionContract) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'v1.3.2 rendering requires the business resolution contract' });
  }
  if (value.extractionContract && (!value.renderingContract || !value.resolutionContract)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'v1.3.3 extraction requires compatible rendering and business resolution' });
  }
});
export const v13Prompts = v13PromptsSchema.parse({
  resolve: automaticResolutionPrompt, verify: automaticVerificationPrompt,
  extract: { identity: extractIdentity.text, soul: extractSoul.text, user: extractUser.text, agents: extractAgents.text, skills: extractSkill.text },
  render: { identity: renderIdentity.text, soul: renderSoul.text, user: renderUser.text, agents: renderAgents.text, skills: renderSkill.text },
  reconcile: reconcile.text, schema: schema.text,
});
