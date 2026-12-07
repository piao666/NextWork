import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const source = readFileSync(new URL('./CoworkPromptInput.tsx', import.meta.url), 'utf8');
const home = readFileSync(new URL('./CoworkHomePromptView.tsx', import.meta.url), 'utf8');
const footer = source.slice(source.indexOf('contextControls={'), source.indexOf('contextControls={') + source.slice(source.indexOf('contextControls={')).indexOf('              </>}'));
const trigger = home.slice(home.indexOf('export function CoworkHomeContextButton'));
const readOnlyContext = source.slice(source.indexOf('const readOnlyContextRow'), source.indexOf('const voiceQuotaLimitSeconds'));

test.each(['showFolderMenu', 'showAgentMenu'])('footer arrow follows %s with a rotation transition', (state) => {
  expect(trigger).toContain("transition-transform duration-200 ${expanded ? 'rotate-180' : ''}");
  expect(footer).toContain(`expanded={${state}}`);
  expect(trigger).toContain('aria-expanded={expanded}');
});

test('folder and agent triggers highlight without adding a hover background', () => {
  const triggers = trigger;
  expect(footer.match(/<CoworkHomeContextButton/g)).toHaveLength(2);
  expect(triggers).not.toContain('hover:bg-surface-raised');
  expect(triggers.match(/rounded-lg px-2/g)).toHaveLength(1);
  expect(triggers.match(/text-\[#585858\]/g)).toHaveLength(1);
  expect(triggers).toContain('icon-Nw_icon_wenjianjia1 inline-flex h-3.5 w-3.5');
  expect(triggers).toContain('style={{ fontSize: 14, lineHeight: 1 }}');
  expect(triggers).not.toContain('bg-background/80');
});

test('agent selection uses the same checkmark and reserved icon slot as chat models', () => {
  expect(footer).toContain('{isSelectedAgent && <ModelSelectionCheckIcon />}');
  expect(footer).toContain('flex h-4 w-4 shrink-0 items-center justify-center');
  expect(footer).toContain('aria-pressed={isSelectedAgent}');
  expect(footer).not.toContain('<CheckIcon');
});

test('footer restores the historical 42px visible height without extra bottom padding', () => {
  expect(home).toContain("'h-[42px] rounded-b-2xl pl-[13px] pr-4'");
  expect(home).toContain('flex h-full shrink-0 items-center text-[12px] leading-[22px] text-[#B5B5B5]');
  expect(source).not.toContain("'-mt-4 h-[50px]");
  expect(source).not.toContain('min-h-10 rounded-b-2xl pl-[22px] pr-4 pb-2');
});

test('footer background bridges the input bottom corners without moving its content', () => {
  expect(home).toContain('absolute inset-x-0 bottom-0 h-[58px] rounded-b-2xl bg-[#F3F4F6]');
  expect(home).toContain('relative z-10 flex flex-wrap items-center');
});

test('continuation context uses the reviewed colors, icon sizes, and Alibaba folder arrow', () => {
  expect(readOnlyContext.match(/text-\[#585858\]/g)).toHaveLength(2);
  expect(readOnlyContext).toContain('icon-Nw_icon_wenjianjia1 inline-flex h-3.5 w-3.5');
  expect(readOnlyContext).toContain('style={{ fontSize: 14, lineHeight: 1 }}');
  expect(readOnlyContext).toContain('iconfont icon-icon_xiala inline-flex h-3 w-3');
  expect(readOnlyContext).toContain("showFolderMenu ? 'rotate-180' : ''");
  expect(readOnlyContext).not.toContain('ChevronDownIcon');
});

test('continuation textarea has a dedicated reviewed placeholder color hook', () => {
  expect(source).toContain("'cowork-continuation-prompt'");
});
