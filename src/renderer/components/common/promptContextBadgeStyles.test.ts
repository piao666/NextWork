import { expect, test } from 'vitest';

import { PROMPT_CONTEXT_BADGE_CLASS, PROMPT_KIT_BADGE_CLASS, PROMPT_SKILL_BADGE_CLASS } from './promptContextBadgeStyles';

test('prompt kit and skill badges share the requested compact geometry', () => {
  for (const className of [PROMPT_KIT_BADGE_CLASS, PROMPT_SKILL_BADGE_CLASS]) {
    expect(className).toContain(PROMPT_CONTEXT_BADGE_CLASS);
    for (const token of ['inline-flex', 'items-center', 'h-[22px]', 'px-2', 'py-[3px]', 'gap-1', 'rounded-[10px]', 'leading-[16px]', 'my-0.5']) {
      expect(className.split(' ')).toContain(token);
    }
    // 垂直对齐必须是 align-top：align-middle 要靠父字体的 x-height 定位，
    // 换字体/换 DPI 就会下沉（2026-10-30 ARM Mac 现场）。别改回 align-middle。
    expect(className.split(' ')).toContain('align-top');
    expect(className.split(' ')).not.toContain('align-middle');
  }
});

test('kits and skills keep their colors with matching medium text', () => {
  expect(PROMPT_KIT_BADGE_CLASS).toContain('bg-[rgba(22,119,255,0.15)]');
  expect(PROMPT_KIT_BADGE_CLASS).toContain('text-[#006AFF]');
  expect(PROMPT_SKILL_BADGE_CLASS).toContain('bg-[#E1E3E8]');
  expect(PROMPT_SKILL_BADGE_CLASS).toContain('hover:bg-[#E1E3E8]');
  expect(PROMPT_SKILL_BADGE_CLASS).toContain('dark:bg-surface-raised');
  expect(PROMPT_SKILL_BADGE_CLASS).toContain('text-black');
  expect(PROMPT_SKILL_BADGE_CLASS).toContain('dark:text-foreground');
  expect(PROMPT_SKILL_BADGE_CLASS).toContain('font-medium');
  expect(PROMPT_KIT_BADGE_CLASS).toContain('font-medium');
});
