import { readFileSync } from 'node:fs';

import postcss from 'postcss';
import { describe, expect, test } from 'vitest';

const source = readFileSync('src/renderer/components/agent/AgentSettingsPanel.tsx', 'utf8');
const collaboration = readFileSync('src/renderer/components/agent/AgentCollaborationSelector.tsx', 'utf8');
const modelSelector = readFileSync('src/renderer/components/agent/DigitalTwinModelSelector.tsx', 'utf8');
const appearance = postcss.parse(readFileSync('src/renderer/components/agent/employeeAppearance.css', 'utf8'));
const modelAppearance = postcss.parse(readFileSync('src/renderer/components/agent/digitalTwinModelSelector.css', 'utf8'));

const declarationsFor = (selector: string): Record<string, string> => {
  const declarations: Record<string, string> = {};
  appearance.walkRules(selector, rule => {
    if (rule.selector !== selector || rule.parent?.type === 'atrule') return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  return declarations;
};

const modelDeclarationsFor = (selector: string): Record<string, string> => {
  const declarations: Record<string, string> = {};
  modelAppearance.walkRules(selector, rule => {
    if (rule.selector !== selector || rule.parent?.type === 'atrule') return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  return declarations;
};

describe('digital twin sidebar edit appearance', () => {
  test('uses the five design tabs and fixed modal proportions', () => {
    expect(source).toContain('AgentDetailTab.Basic');
    expect(source).toContain('AgentDetailTab.Settings');
    expect(source).toContain('AgentDetailTab.Skills');
    expect(source).toContain('AgentDetailTab.Collaboration');
    expect(source).toContain('AgentDetailTab.Im');
    expect(declarationsFor('.agent-settings-modal')).toMatchObject({
      width: 'min(720px, calc(100vw - 32px))',
      height: 'min(700px, calc(100vh - 32px))',
      'border-radius': '16px',
    });
    expect(declarationsFor('.agent-settings-overlay')).toMatchObject({
      position: 'fixed',
      inset: '0',
      'justify-content': 'center',
      background: 'rgba(176, 176, 176, 0.64)',
      'backdrop-filter': 'blur(4px)',
    });
    expect(declarationsFor('.agent-settings-tabs')).toMatchObject({
      height: '48px',
      gap: '16px',
      margin: '20px 24px 0',
    });
    expect(declarationsFor('.agent-settings-content')).toMatchObject({ margin: '16px 24px' });
    expect(declarationsFor('.agent-settings-basic')).toMatchObject({ gap: '16px' });
    expect(declarationsFor('.agent-settings-model-field')).toMatchObject({ 'margin-top': '-8px' });
    expect(declarationsFor('.agent-settings-field textarea')).toMatchObject({ display: 'block' });
    expect(declarationsFor('.agent-settings-description-field small')).toMatchObject({
      width: '48px',
      height: '20px',
      'justify-content': 'flex-end',
    });
  });

  test('keeps real skills, IM bindings, and installed-agent collaboration data', () => {
    expect(source).toContain('<AgentSkillSelector selectedSkillIds={skillIds} onChange={setSkillIds} />');
    expect(source).toContain('handleToggleIMBinding');
    expect(source).toContain('<AgentCollaborationSelector');
    expect(source).not.toContain('<AgentWorkingDirectoryField');
    expect(source).toContain('<DigitalTwinModelSelector');
    expect(source).toContain('compactMenu');
    expect(source).not.toContain('agent-settings-editor-hint');
    expect(collaboration).toContain('!isDefaultAgentId(agent.id)');
    expect(collaboration).toContain('<AgentAvatarIcon value={candidate.icon}');
  });

  test('matches the design rows and requested delete label', () => {
    expect(declarationsFor('.employee-collaboration-row')).toMatchObject({
      'min-height': '72px',
      'grid-template-columns': '40px minmax(0, 1fr) 20px',
      padding: '16px',
    });
    expect(declarationsFor(".employee-collaboration-row[aria-pressed='true']")).toMatchObject({ background: '#f5f5f5' });
    expect(declarationsFor(".employee-collaboration-row[aria-pressed='true'] .employee-collaboration-check")).toMatchObject({
      'border-color': '#181818',
      background: '#181818',
    });
    expect(declarationsFor('.agent-settings-real-skills [data-employee-skill-card]')).toMatchObject({
      height: '84px',
      'min-height': '84px',
      padding: '12px 16px',
    });
    expect(declarationsFor(".agent-settings-real-skills [data-employee-skill-toggle] > div")).toMatchObject({
      position: 'absolute',
      top: '2px',
      left: '2px',
      transform: 'translateX(0)',
    });
    expect(declarationsFor(".agent-settings-real-skills [data-employee-skill-toggle][aria-pressed='true'] > div")).toMatchObject({
      transform: 'translateX(10px)',
    });
    expect(modelDeclarationsFor('.digital-twin-model-menu')).toMatchObject({ padding: '8px', 'border-radius': '8px' });
    expect(modelDeclarationsFor(".digital-twin-model-menu > button[aria-pressed='true']")).toMatchObject({
      background: '#eaedf3',
      'font-weight': '400',
    });
    expect(modelDeclarationsFor('.digital-twin-model-auto-switch')).toMatchObject({ width: '26px', height: '16px' });
    expect(modelDeclarationsFor(".digital-twin-model-auto[aria-checked='true'] .digital-twin-model-auto-switch")).toMatchObject({ background: '#000' });
    expect(declarationsFor('.agent-settings-tab-indicator')).toMatchObject({ height: '2px', background: '#181818' });
    expect(declarationsFor('.agent-settings-im-page')).toMatchObject({ gap: '16px', overflow: 'hidden' });
    expect(declarationsFor('.agent-settings-im-list')).toMatchObject({ gap: '8px', 'overflow-y': 'auto' });
    expect(declarationsFor('.agent-settings-im-row')).toMatchObject({
      height: '64px',
      padding: '12px 16px',
      border: '0.5px solid #dedede',
      'grid-template-columns': '32px minmax(0, 1fr) auto',
    });
    expect(declarationsFor('.agent-settings-im-switch')).toMatchObject({ width: '26px', height: '16px' });
    expect(declarationsFor('.agent-settings-im-row-single')).toMatchObject({
      'grid-template-columns': 'minmax(0, 1fr) auto',
    });
    expect(declarationsFor('.agent-settings-im-row-single .agent-settings-im-content')).toMatchObject({
      display: 'grid',
      'grid-template-columns': '32px minmax(0, 1fr) auto',
    });
    expect(declarationsFor('.agent-settings-im-status')).toMatchObject({
      display: 'flex',
      'justify-content': 'flex-end',
      gap: '8px',
    });
    expect(source).toContain("i18nService.t('employeeDefaultModel')");
    expect(source).toContain("i18nService.t('agentDescription')}<b>*</b>");
    expect(source).not.toContain("i18nService.t('employeeDistillDescription')");
    expect(source).toContain("i18nService.t('employeeDeleteTwin')");
    expect(source).toContain('<EmployeeDeleteDialog');
    expect(source).not.toContain('variant={AgentConfirmDialogVariant.Delete}');
    expect(modelSelector).toContain('lastManualModelRef');
    expect(modelSelector).toContain('if (fallbackModel) onChange(fallbackModel);');
    expect(modelSelector).toContain('setOpen(false);');
    expect(source).toContain('window.electron.agents.distillation.saveProfile');
    expect(source).not.toContain('writeBootstrapFile');
  });
});
