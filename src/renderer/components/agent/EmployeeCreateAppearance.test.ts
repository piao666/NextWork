import { readFileSync } from 'node:fs';

import postcss from 'postcss';
import { describe, expect, test } from 'vitest';

const source = readFileSync('src/renderer/components/agent/AgentCreateModal.tsx', 'utf8');
const avatar = readFileSync('src/renderer/components/agent/EmployeeCreateAvatarPicker.tsx', 'utf8');
const skillSelector = readFileSync('src/renderer/components/agent/AgentSkillSelector.tsx', 'utf8');
const appearance = readFileSync('src/renderer/components/agent/employeeCreateAppearance.css', 'utf8').replace(/\r\n/g, '\n');

const declarationsFor = (selector: string) => {
  const declarations: Record<string, string> = {};
  postcss.parse(appearance).walkRules(rule => {
    if (rule.selector !== selector || rule.parent?.type === 'atrule') return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  return declarations;
};

describe('employee creation designs', () => {
  test('loads scoped styles for both inline and portal entry points', () => {
    expect(source).toContain("import './employeeCreateAppearance.css'");
    expect(source).toContain("inline ? 'absolute' : 'fixed'");
    expect(source).toContain('return inline ? modalContent : createPortal(modalContent, document.body)');
    expect(appearance).not.toContain('.employee-page');
    expect(declarationsFor('.employee-create-modal')).toMatchObject({
      width: '640px', height: '700px', 'max-width': '100%', 'max-height': '100%', padding: '24px', 'border-radius': '16px',
    });
  });

  test('keeps the calibrated backdrop and a scrollable content area with a fixed footer', () => {
    expect(declarationsFor('.employee-create-backdrop')).toMatchObject({
      background: 'rgba(176, 176, 176, 0.64)', 'backdrop-filter': 'blur(5px) saturate(150%)',
    });
    expect(declarationsFor('.employee-create-content')).toMatchObject({ 'min-height': '0', 'overflow-y': 'auto', flex: '1' });
    expect(declarationsFor('.employee-create-actions')).toMatchObject({ 'flex-shrink': '0', gap: '10px' });
    expect(declarationsFor('.employee-create-actions button')).toMatchObject({ height: '32px', 'min-width': '73px' });
  });

  test('places the 64px avatar beside the name, with a 120px description field', () => {
    expect(declarationsFor('.employee-create-name-row')).toMatchObject({ display: 'flex', gap: '32px' });
    expect(declarationsFor('.employee-create-avatar')).toMatchObject({ width: '64px', height: '64px', 'border-radius': '20px' });
    expect(declarationsFor('.employee-create-name label')).toMatchObject({ 'margin-bottom': '4px' });
    expect(declarationsFor('.employee-create-description textarea')).toMatchObject({ height: '120px' });
    expect(declarationsFor('.employee-create-model-trigger')).toMatchObject({ height: '40px' });
    expect(source).not.toContain('autoFocus');
  });

  test('uses the task error glyph consistently for creation hints', () => {
    expect(source).toContain('<EmployeeTaskErrorIcon className="employee-task-error-icon"');
    expect(skillSelector).toContain('<EmployeeHintIcon className="employee-task-error-icon mt-[3px] h-3.5 w-3.5 shrink-0"');
    expect(source).not.toContain('InformationCircleIcon');
    expect(skillSelector).not.toContain('icon-ico_warning');
    expect(declarationsFor([
      '.employee-create-hint .employee-task-error-icon',
      '.employee-create-content [data-employee-skill-hint] .employee-task-error-icon',
    ].join(',\n'))).toMatchObject({
      color: 'inherit',
      'font-size': '14px',
      'line-height': '14px',
      'margin-top': '3px',
    });
  });

  test('keeps tabs within the bordered strip without a vertical scrollbar', () => {
    expect(declarationsFor('.employee-create-tabs')).toMatchObject({
      height: '48px', 'overflow-x': 'auto', 'overflow-y': 'hidden', 'scrollbar-width': 'none',
    });
    expect(declarationsFor(".employee-create-tabs [role='tablist']")).toMatchObject({ height: '100%' });
    expect(declarationsFor(".employee-create-tabs [role='tab']")).toMatchObject({ height: '100%' });
  });

  test('keeps field and tab focus outlines inside their scroll containers', () => {
    expect(declarationsFor([
      '.employee-create-modal input:focus-visible',
      '.employee-create-modal textarea:focus-visible',
      ".employee-create-modal button[role='tab']:focus-visible",
    ].join(',\n'))).toMatchObject({ 'outline-offset': '-2px' });
    expect(appearance).toContain('outline: 2px solid #244BFF');
  });

  test('sizes creation skill cards to their descriptions without changing installed employee styles', () => {
    expect(declarationsFor('.employee-create-content [data-employee-skill-search] input')).toMatchObject({ height: '36px', 'border-radius': '8px' });
    expect(declarationsFor('.employee-create-content [data-employee-skill-card]')).toMatchObject({ height: 'auto', 'min-height': '0', padding: '12px 16px' });
    const descriptionStyles = declarationsFor('.employee-create-content [data-employee-skill-card] .line-clamp-2');
    expect(descriptionStyles).not.toHaveProperty('height');
    expect(descriptionStyles).toMatchObject({ '-webkit-line-clamp': '3' });
    expect(source).toContain('selectedSkillIds={skillIds}');
    expect(source).toContain('onChange={setSkillIds}');
  });

  test('shares a flexible settings editor while preserving independent drafts', () => {
    expect(declarationsFor('.employee-create-settings-switch')).toMatchObject({ height: '38px', padding: '3px', gap: '6px' });
    expect(declarationsFor('.employee-create-editor')).toMatchObject({ flex: '1', 'min-height': '120px' });
    expect(source).not.toContain("height: '418px'");
    expect(source).toContain('settingsSubTab === SettingsTab.SystemPrompt ? systemPrompt : identity');
    expect(source).toContain('setSystemPrompt(event.target.value) : setIdentity(event.target.value)');
    expect(source).toContain('maxLength={10000}');
    expect(source).toContain('setSettingsSubTab(SettingsTab.SystemPrompt)');
    expect(source).toContain('setIsModelDropdownOpen(false)');
  });

  test('keeps per-instance IM bindings with 64px rows and keyboard-operable switches', () => {
    expect(source).not.toContain('const IM_PLATFORMS');
    expect(source).toContain('getVisibleIMPlatforms(i18nService.getLanguage())');
    expect(source).toContain('PlatformRegistry.get(platform).logo');
    expect(source).toContain("platform + ':' + instance.instanceId");
    expect(source).toContain('handleToggleIMBinding(bindingKey)');
    expect(source).toContain('aria-checked={bound}');
    expect(source).toContain('aria-disabled={!configured}');
    expect(declarationsFor('.employee-create-im-instance')).toMatchObject({ height: '64px', padding: '12px 16px' });
    expect(declarationsFor('.employee-create-im-list [data-employee-create-toggle]')).toMatchObject({ width: '28px', height: '16px' });
  });

  test('reuses compressed avatars and portals their chooser outside the scrolling form', () => {
    expect(avatar).toContain('EMPLOYEE_AVATAR_PATHS.map');
    expect(avatar).toContain('createPortal(');
    expect(avatar).toContain('document.body');
    expect(avatar).toContain('window.innerWidth - width - 12');
    expect(avatar).toContain('window.innerHeight - height - 12');
    expect(avatar).toContain('file.size > 2 * 1024 * 1024');
    expect(avatar).toContain('image/jpeg,image/png,image/webp');
    expect(declarationsFor('.employee-create-avatar-picker')).toMatchObject({
      position: 'fixed', 'z-index': '1100', 'overflow-y': 'auto',
      width: '376px', padding: '32px', gap: '24px',
      'grid-template-columns': 'repeat(4, minmax(0, 1fr))',
    });
  });
});
