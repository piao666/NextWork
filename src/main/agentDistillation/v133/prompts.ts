import { ResolutionContract } from '../../../shared/agentDistillation/v131';
import { RenderingContract } from '../../../shared/agentDistillation/v132';
import { ExtractionContract } from '../../../shared/agentDistillation/v133';
import { v13PromptsSchema } from '../v13/prompts';
import decisions from './prompts/decisions.json';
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
import resolve from './prompts/resolve.json';
import schema from './prompts/schema.json';

export const v133PromptVersion = 'engineer-v1.3.3-adapter.1';
export const v133Prompts = v13PromptsSchema.parse({
  resolutionContract: ResolutionContract.V131, renderingContract: RenderingContract.V132, extractionContract: ExtractionContract.V133,
  resolve: resolve.text, decisions: decisions.text,
  extract: { identity: extractIdentity.text, soul: extractSoul.text, user: extractUser.text, agents: extractAgents.text, skills: extractSkill.text },
  render: { identity: renderIdentity.text, soul: renderSoul.text, user: renderUser.text, agents: renderAgents.text, skills: renderSkill.text },
  reconcile: reconcile.text, schema: schema.text,
});
