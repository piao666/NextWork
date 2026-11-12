import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const source = readFileSync(new URL('./InlineSkillEditor.tsx', import.meta.url), 'utf8');

test('removes inline skill and kit nodes before synchronizing selection state', () => {
  expect(source).toMatch(/const kitId = adjacent\.getAttribute\(KIT_ATTRIBUTE\)[\s\S]*?adjacent\.remove\(\);[\s\S]*?onRemoveKit\?\.\(kitId\);/);
  expect(source).toMatch(/const skillId = adjacent\.getAttribute\(SKILL_ATTRIBUTE\)[\s\S]*?adjacent\.remove\(\);[\s\S]*?onRemoveSkill\(skillId\);/);
  expect(source).toMatch(/const kitId = kitNode\.getAttribute\(KIT_ATTRIBUTE\)[\s\S]*?kitNode\.remove\(\);[\s\S]*?onRemoveKit\?\.\(kitId\);/);
  expect(source).toMatch(/const skillId = skillNode\.getAttribute\(SKILL_ATTRIBUTE\)[\s\S]*?skillNode\.remove\(\);[\s\S]*?onRemoveSkill\(skillId\);/);
});

test('guards delegated badge clicks to real elements', () => {
  expect(source).toContain('event.target instanceof Element ? event.target : null');
});

test('fills the 16px skill icon box with the fitted artwork bounds', () => {
  expect(source).toContain("skillIcon.setAttribute('viewBox', '151.304 89.043 786.552 786.552')");
  expect(source).toContain("skillIcon.setAttribute('class', 'icon-NW_icon_jineng1 absolute inset-0 h-4 w-4 scale-[0.875]");
  expect(source).toContain("kitIcon.style.fontSize = '14px'");
});
