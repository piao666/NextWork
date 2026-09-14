import { describe, expect, test } from 'vitest';

import { PRESET_AGENTS } from './presetAgents';

describe('preset agent persona contract', () => {
  test('keeps preset personas focused on role, goal, and scope', () => {
    for (const preset of PRESET_AGENTS) {
      for (const persona of [preset.identity, preset.identityEn]) {
        expect(persona, preset.id).toContain('## Role');
        expect(persona, preset.id).toContain('## Primary Goal');
        expect(persona, preset.id).toContain('## Scope');
        expect(persona, preset.id).not.toMatch(/\b(?:skill|tool|script|pip|npm|python)\b/i);
      }
      expect(preset.systemPrompt, preset.id).toBe('');
      expect(preset.systemPromptEn, preset.id).toBe('');
    }
  });
});
