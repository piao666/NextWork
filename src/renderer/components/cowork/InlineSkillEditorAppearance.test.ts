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

test('uses compact 14px badge icons without enlarging the artwork bounds', () => {
  expect(source).toContain("skillIcon.setAttribute('viewBox', '0 0 1104 1024')");
  expect(source).toContain("skillIcon.setAttribute('class', 'icon-NW_icon_jineng1 absolute inset-0 h-3.5 w-3.5");
  expect(source).toContain("kitIcon.style.fontSize = '14px'");
});

test('centers smaller close glyphs without shrinking the badge click target', () => {
  expect(source).toContain('absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2');
  expect(source).toContain("iconWrap.className = 'relative inline-flex h-3.5 w-3.5");
});
