import { describe, expect, test } from 'vitest';

import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import { leaf, makeExtraction, profileOutputs } from './fixtures.test.helpers';
import { v13Prompts } from './prompts';
import { renderFixedProfile } from './renderingFastPath';

describe('fixed profile rendering', () => {
  test('matches the supplied identity and empty USER templates without inventing defaults', () => {
    const extraction = makeExtraction();
    expect(renderFixedProfile(ProfileFile.Identity, v13Prompts.render.identity, extraction)).toBe(profileOutputs.identity);
    expect(renderFixedProfile(ProfileFile.User, v13Prompts.render.user, extraction)).toBe(profileOutputs.user);
    extraction.identity.creature = leaf('数字助手');
    extraction.identity.vibe = leaf('沉稳');
    const content = renderFixedProfile(ProfileFile.Identity, v13Prompts.render.identity, extraction)!;
    expect(content).toContain('- **Creature:** 数字助手\n- **Vibe:** 沉稳');
    expect(content).not.toContain('Emoji');
    expect(extraction.identity.avatar).toBeNull();
  });

  test('retains model rendering for custom prompts, populated USER, and invalid fixed output', () => {
    const extraction = makeExtraction();
    expect(renderFixedProfile(ProfileFile.Identity, `${v13Prompts.render.identity}\nCustom rule`, extraction)).toBeUndefined();
    extraction.user.basic.push(leaf('称呼：老师'));
    expect(renderFixedProfile(ProfileFile.User, v13Prompts.render.user, extraction)).toBeUndefined();
    extraction.user.basic = [];
    extraction.user.observed = null;
    expect(renderFixedProfile(ProfileFile.User, v13Prompts.render.user, extraction)).toBeUndefined();
    extraction.identity.name!.value = '<!-- hidden -->';
    expect(renderFixedProfile(ProfileFile.Identity, v13Prompts.render.identity, extraction)).toBeUndefined();
    expect(renderFixedProfile(ProfileFile.Agents, v13Prompts.render.agents, extraction)).toBeUndefined();
  });
});
