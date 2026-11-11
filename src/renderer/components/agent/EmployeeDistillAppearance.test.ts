import { readFileSync } from 'node:fs';

import postcss from 'postcss';
import { describe, expect, test } from 'vitest';

const source = readFileSync('src/renderer/components/agent/AgentDistillCreateModal.tsx', 'utf8');

test('places the default model after experience uploads and notes at the end of the basic form', () => {
  const basicForm = source.slice(source.indexOf('{activeTab === DistillTab.Basic && ('), source.indexOf('{activeTab === DistillTab.Settings && ('));
  const uploadPosition = basicForm.indexOf('className="employee-distill-upload-section"');
  const notePosition = basicForm.indexOf('className="employee-distill-material-note"');
  const modelPosition = basicForm.indexOf('className="employee-distill-model-section"');
  expect(uploadPosition).toBeGreaterThan(-1);
  expect(notePosition).toBeGreaterThan(uploadPosition);
  expect(modelPosition).toBeGreaterThan(notePosition);
  expect(basicForm.match(/<DigitalTwinModelSelector/g)).toHaveLength(1);
  expect(basicForm.slice(modelPosition)).toMatch(/compactMenu\s*\/>\s*<\/div>\s*<\/div>\s*<\/div>\s*\)\}/);
});

const generatedIcon = readFileSync('src/renderer/components/artifacts/GeneratedFileTypeIcon.tsx', 'utf8');
const modelSelector = readFileSync('src/renderer/components/agent/DigitalTwinModelSelector.tsx', 'utf8');
const appearance = postcss.parse(readFileSync('src/renderer/components/agent/employeeDistillAppearance.css', 'utf8'));
const createAppearance = postcss.parse(readFileSync('src/renderer/components/agent/employeeCreateAppearance.css', 'utf8'));
const modelAppearance = postcss.parse(readFileSync('src/renderer/components/agent/digitalTwinModelSelector.css', 'utf8'));

const declarationsFor = (selector: string): Record<string, string> => {
  const declarations: Record<string, string> = {};
  appearance.walkRules(selector, (rule) => {
    if (rule.selector !== selector || rule.parent?.type === 'atrule') return;
    rule.walkDecls((decl) => { declarations[decl.prop] = decl.value; });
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

const createDeclarationsFor = (selector: string): Record<string, string> => {
  const declarations: Record<string, string> = {};
  createAppearance.walkRules(selector, (rule) => {
    if (rule.selector !== selector || rule.parent?.type === 'atrule') return;
    rule.walkDecls((decl) => { declarations[decl.prop] = decl.value; });
  });
  return declarations;
};

describe('digital twin distillation create appearance', () => {
  test('omits model, upload privacy, and settings preview helper text', () => {
    expect(source).not.toContain("i18nService.t('distillation.modelHint')");
    expect(source).not.toContain("i18nService.t('distillation.privacy')");
    expect(source).not.toContain("i18nService.t('distillation.editAfter')");
  });

  test('matches the MasterGo modal and tab proportions', () => {
    expect(declarationsFor('.employee-distill-modal')).toMatchObject({
      width: 'min(720px, calc(100vw - 32px))',
      height: 'min(700px, calc(100vh - 32px))',
      'max-height': 'calc(100vh - 32px)',
      'border-radius': '16px',
      overflow: 'hidden',
    });
    expect(declarationsFor(".employee-distill-modal[data-active-tab]")).toMatchObject({
      height: 'min(700px, calc(100vh - 32px))',
    });
    expect(declarationsFor('.employee-distill-tabs')).toMatchObject({ gap: '16px', height: '48px' });
    expect(declarationsFor('.employee-distill-tabs button')).toMatchObject({ padding: '0 24px' });
    expect(declarationsFor('.employee-distill-basic-form')).toMatchObject({ gap: '16px', padding: '0 24px' });
    expect(source).toContain('employeeDistillIntroTitle');
    expect(source).not.toContain('disabled={tab.key !== DistillTab.Basic');
    expect(source).toContain('activeTab === DistillTab.Skills');
    expect(source).toContain('activeTab === DistillTab.Collaboration');
    expect(source).toContain('activeTab === DistillTab.IM');
    expect(source).toContain('<AgentSkillSelector selectedSkillIds={skillIds} onChange={setSkillIds} />');
    expect(source).toContain('PlatformRegistry.get(platform).logo');
    expect(source).toContain('getVisibleIMPlatforms(i18nService.getLanguage())');
    expect(source).not.toContain('employeeDistillSkillExcel');
    expect(source).not.toContain('employeeDistillCollaboratorDaily');
    expect(source).not.toContain('employee-distill-im-logo-weixin');
  });

  test('uses the required basic fields and exact control sizes', () => {
    expect(source).toContain('employeeDistillNameRequired');
    expect(source).toContain('employeeDistillGoalRequired');
    expect(source).toContain('maxLength={MAX_NAME_LENGTH}');
    expect(source).toContain('<DigitalTwinModelSelector');
    expect(source).toContain('modelOverride === undefined ? currentModel : modelOverride');
    expect(source).toContain('useState<Model | null | undefined>(undefined)');
    expect(source).toContain('if (selectedModel && !model)');
    expect(source).toContain('toOpenClawModelRef(selectedModel)');
    expect(modelSelector).toContain('getModelSelectorModels(availableModels).orderedModels');
    expect(modelSelector).toContain('lastManualModelRef');
    expect(modelSelector).toContain('if (fallbackModel) onChange(fallbackModel);');
    expect(modelSelector).toContain("i18nService.t('modelAutoModeLabel')");
    expect(modelSelector).toContain('onChange(null)');
    expect(source).not.toContain('value={item.note}');
    expect(source).not.toContain('note: string;');
    expect(source).toContain('note: materialNote.slice(0, DistillationLimits.Note)');
    expect(source).not.toContain('workingDirectory');
    expect(declarationsFor('.employee-distill-input-wrap input')).toMatchObject({ height: '40px' });
    expect(declarationsFor('.employee-distill-form-section textarea')).toMatchObject({ height: '120px' });
    expect(createDeclarationsFor('.employee-create-avatar')).toMatchObject({
      width: '64px',
      height: '64px',
      border: '3px solid #FFFFFF',
      'border-radius': '20px',
      'box-shadow': '0 4px 12px rgba(0, 0, 0, 0.08)',
    });
  });

  test('matches upload, tooltip, and filled file states', () => {
    expect(source).toContain('MAX_FILE_COUNT = DistillationLimits.FileCount');
    expect(source).toContain('MAX_FILE_SIZE = DistillationLimits.FileBytes');
    expect(source).toContain('<EmployeeTaskErrorIcon />');
    expect(source).toContain('multiple');
    expect(declarationsFor('.employee-distill-dropzone')).toMatchObject({
      height: '100px',
      border: '1px dashed #d3d2d2',
      'border-radius': '8px',
      background: '#fafafa',
    });
    expect(source).toContain('fileRequirementsTooltip');
    expect(source).toContain('showFileRequirementsTooltip');
    expect(declarationsFor('.employee-distill-requirements-tooltip')).toMatchObject({
      position: 'fixed',
      'z-index': '1200',
      width: '265px',
      height: '60px',
      'border-radius': '4px',
      'white-space': 'pre',
      overflow: 'visible',
    });
    expect(declarationsFor('.employee-distill-file-row')).toMatchObject({
      height: '36px',
      'grid-template-columns': '16px minmax(0, 1fr) max-content 16px',
    });
    expect(declarationsFor(".employee-distill-file-row[data-status='uploading']")).toMatchObject({
      'grid-template-columns': '16px minmax(0, 1fr) 120px 30px 16px',
    });
    expect(declarationsFor('.employee-distill-file-progress')).toMatchObject({
      width: '120px',
      height: '3px',
      background: '#ebebeb',
    });
    expect(declarationsFor(".employee-distill-file-row[data-status='error'] > small")).toMatchObject({ color: '#f00e0e' });
    expect(source).toContain("Uploading: 'uploading'");
    expect(source).toContain('data-status={item.status}');
    expect(source).toContain("i18nService.t('employeeDistillUploadFailed')");
    expect(source).toContain('<GeneratedFileTypeIcon fileName={item.file.name}');
    expect(generatedIcon).toContain('getArtifactFileIcon(fileName)?.cardIcon');
    expect(generatedIcon).toContain('iconfont/artifacts/${iconName}.svg');
    expect(source).not.toContain('<DocumentTextIcon />');
    expect(source).not.toContain("i18nService.t('employeeDefaultModel')");
    expect(declarationsFor('.employee-distill-model-section')).toMatchObject({
      gap: '8px',
    });
    expect(declarationsFor('.employee-distill-model-section')).not.toHaveProperty('margin-top');
    expect(declarationsFor('.employee-distill-model-section .digital-twin-model-selector')).toMatchObject({
      width: '100%',
    });
    expect(source).toContain('<DigitalTwinModelSelector availableModels={availableModels} value={selectedModel} onChange={setModelOverride}');
    expect(source).toContain('disabled={starting || Boolean(jobId)} compactMenu');
    expect(modelSelector).toContain('getModelSelectorModels(availableModels).orderedModels');
    expect(modelDeclarationsFor('.digital-twin-model-trigger')).toMatchObject({
      width: '100%',
      height: '40px',
      padding: '0 16px',
      border: '1px solid #ebebeb',
      'border-radius': '8px',
    });
    expect(modelDeclarationsFor('.digital-twin-model-menu')).toMatchObject({
      padding: '8px',
      'border-radius': '8px',
      'box-shadow': '0 4px 12px rgba(0, 0, 0, 0.08)',
    });
    expect(modelDeclarationsFor(".digital-twin-model-trigger[aria-expanded='true']")).toMatchObject({
      'border-color': '#b5b5b5',
    });
    expect(modelSelector).not.toContain('data-selected={Boolean(value)}');
    expect(modelDeclarationsFor(".digital-twin-model-menu[data-compact-menu='true'] > button")).toMatchObject({
      height: '36px',
      'flex-basis': '36px',
    });
    expect(modelSelector).toContain('const menuWidth = rect.width;');
    expect(modelDeclarationsFor(".digital-twin-model-menu > button[aria-pressed='true']")).toMatchObject({ background: '#eaedf3' });
  });

  test('matches the four settings designs', () => {
    expect(source).toContain("Role: 'role'");
    expect(source).toContain("Identity: 'identity'");
    expect(source).toContain("Soul: 'soul'");
    expect(source).toContain("User: 'user'");
    expect(source).toContain('limit: 8000');
    expect(source).toContain('limit: 600');
    expect(source).toContain('limit: 3000');
    expect(source).toContain('limit: 4000');
    expect(declarationsFor('.employee-distill-settings-switch')).toMatchObject({
      width: '306px',
      height: '38px',
      gap: '6px',
      'grid-template-columns': '88px 60px 60px 74px',
    });
    expect(declarationsFor(".employee-distill-settings-switch button[aria-selected='true']")).toMatchObject({
      background: '#ffffff',
      color: '#000000',
    });
    expect(declarationsFor('.employee-distill-settings-editor textarea')).toMatchObject({
      height: '454px',
      padding: '12px 16px',
    });
    expect(declarationsFor('.employee-distill-actions')).toMatchObject({
      flex: '0 0 32px',
      margin: '16px 24px 24px',
    });
  });

  test('matches the skill, collaboration, and IM designs without mock data', () => {
    expect(source).toContain('state.agent.agents');
    expect(source).toContain("agent.enabled && agent.id !== 'main'");
    expect(source).toContain('availableCollaborators.map((agent)');
    expect(source).toContain('getAgentDisplayName(agent)');
    expect(source).toContain('value={agent.icon}');
    expect(source).toContain("i18nService.t('agentIMBindHint')");
    expect(source).toContain('PlatformRegistry.get(platform).logo');
    expect(source).not.toContain('AI????????');
    expect(source).not.toContain('??AI????');

    expect(declarationsFor('.employee-distill-real-skills [data-employee-skill-hint] .employee-task-error-icon')).toMatchObject({
      width: '14px',
      height: '14px',
    });
    expect(declarationsFor('.employee-distill-real-skills [data-employee-skill-search] input')).toMatchObject({
      height: '36px',
      'border-radius': '8px',
    });
    expect(declarationsFor('.employee-distill-real-skills [data-employee-skill-card]')).toMatchObject({
      'min-height': '84px',
      padding: '12px 16px',
      border: '0.5px solid #dedede',
    });
    expect(declarationsFor('.employee-distill-real-skills [data-employee-skill-toggle]')).toMatchObject({
      width: '26px',
      height: '16px',
      background: '#d3d2d2',
    });
    expect(declarationsFor(".employee-distill-real-skills [data-employee-skill-toggle][aria-pressed='true']")).toMatchObject({
      background: '#181818',
    });
    expect(declarationsFor('.employee-distill-real-skills [data-employee-skill-toggle] > div')).toMatchObject({
      position: 'absolute',
      top: '2px',
      left: '2px',
      width: '12px',
      height: '12px',
      transform: 'translateX(0)',
    });
    expect(declarationsFor(".employee-distill-real-skills [data-employee-skill-toggle][aria-pressed='true'] > div")).toMatchObject({
      transform: 'translateX(10px)',
    });
    expect(declarationsFor('.employee-distill-collaboration-card')).toMatchObject({
      'grid-template-columns': '40px minmax(0, 1fr) 20px',
      'min-height': '72px',
      padding: '16px',
    });
    expect(declarationsFor('.employee-distill-im-row')).toMatchObject({
      flex: '0 0 64px',
      width: '100%',
      height: '64px',
      padding: '12px 16px',
      background: '#ffffff',
    });
    expect(declarationsFor('.employee-distill-im-page')).toMatchObject({
      gap: '16px',
      overflow: 'hidden',
    });
    expect(declarationsFor('.employee-distill-im-list')).toMatchObject({
      flex: '1 1 472px',
      gap: '8px',
      'overflow-y': 'auto',
    });
  });

  test('keeps the modal usable in narrow windows', () => {
    const mediaSource = appearance.toString();
    expect(mediaSource).toContain('@media (max-width: 600px)');
    expect(mediaSource).toContain('width: calc(100vw - 16px)');
    expect(mediaSource).toContain('@media (max-width: 430px)');
    expect(mediaSource).toContain('flex-direction: column');
  });
});
