import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import identityV131 from '../v131/prompts/render-identity.json';
import userV131 from '../v131/prompts/render-user.json';
import identityPrompt from './prompts/render-identity.json';
import userPrompt from './prompts/render-user.json';
import { emptyUser, validateProfile, validDate } from './rendering';

export const fixedRenderingPolicy = 'fixed-profile-v1';

export function renderFixedProfile(file: ProfileFile, prompt: string, extraction: ExtractionV13): string | undefined {
  let content: string | undefined;
  if (file === ProfileFile.Identity && [identityPrompt.text, identityV131.text].includes(prompt)) {
    const fields = [['Name', extraction.identity.name], ['Creature', extraction.identity.creature],
      ['Vibe', extraction.identity.vibe], ['Emoji', extraction.identity.emoji], ['Avatar', extraction.identity.avatar]] as const;
    content = `# IDENTITY.md - Who Am I?\n\n${fields.flatMap(([label, value]) => value ? [`- **${label}:** ${value.value}`] : []).join('\n')}`;
  }
  if (file === ProfileFile.User && [userPrompt.text, userV131.text].includes(prompt)) {
    const user = extraction.user;
    if (user.observed && validDate(user.observed.value) && [user.basic, user.comm, user.context, user.rel, user.active, user.avoid].every(values => !values.length)) content = emptyUser;
  }
  if (content === undefined) return undefined;
  try { return validateProfile(file, content, extraction); }
  catch { return undefined; }
}
