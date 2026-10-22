import { readFileSync } from 'node:fs';

import ts from 'typescript';
import { describe, expect, test, vi } from 'vitest';

const source = readFileSync('src/renderer/components/agent/AgentCreateModal.tsx', 'utf8');
const ast = ts.createSourceFile('AgentCreateModal.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const createHandler = (overrides: Record<string, unknown> = {}) => {
  let handler: ts.ArrowFunction | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'handleCreate') handler = node.initializer as ts.ArrowFunction;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (!handler) throw new Error('Creation handler not found');
  const dependencies = {
    name: ' New employee ',
    description: ' Description ',
    systemPrompt: ' Prompt ',
    identity: ' Identity ',
    icon: 'employee-avatars/employee-03.webp',
    FALLBACK_AGENT_AVATAR_FILENAME: 'avatar-one.webp',
    agentModel: 'provider/model',
    defaultWorkingDirectory: 'D:/projects',
    skillIds: ['spreadsheet'],
    boundPlatforms: new Set(['feishu:instance-a', 'weixin']),
    imConfig: { settings: { platformAgentBindings: { 'feishu:instance-b': 'existing-employee' } } },
    agentService: { createAgent: vi.fn().mockResolvedValue({ id: 'new-employee' }), switchAgent: vi.fn() },
    imService: { persistConfig: vi.fn().mockResolvedValue(undefined), saveAndSyncConfig: vi.fn().mockResolvedValue(undefined) },
    setCreating: vi.fn(),
    showRequiredFieldToast: vi.fn(),
    i18nService: { t: vi.fn((key: string) => key) },
    onClose: vi.fn(),
    resetForm: vi.fn(),
    onCreateSuccess: vi.fn(),
    ...overrides,
  };
  const run = new Function(...Object.keys(dependencies), `return (${handler.getText(ast)});`)(...Object.values(dependencies)) as () => Promise<void>;
  return { run, dependencies };
};

describe('employee creation modal dismissal', () => {
  test('backdrop clicks stop propagation without closing the modal', () => {
    let backdrop: ts.JsxOpeningElement | undefined;
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) && node.attributes.getText(ast).includes("inline ? 'absolute' : 'fixed'")) {
        backdrop = node;
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
    expect(backdrop).toBeDefined();
    const click = backdrop!.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'onClick') as ts.JsxAttribute;
    const expression = (click.initializer as ts.JsxExpression).expression!;
    const onClose = vi.fn();
    const stopPropagation = vi.fn();
    const handler = new Function('onClose', `return (${expression.getText(ast)});`)(onClose);
    handler({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  test('keeps explicit close buttons and successful creation dismissal', () => {
    const closeButtons: ts.JsxOpeningElement[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'button' && node.attributes.getText(ast).includes('onClick={onClose}')) {
        closeButtons.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
    expect(closeButtons).toHaveLength(2);
    expect(source).toContain('onClose();');
    expect(source).toContain('return inline ? modalContent : createPortal(modalContent, document.body);');
  });
});

describe('employee creation behavior after restyling', () => {
  test('preserves form values, default working directory and full IM binding keys', async () => {
    const { run, dependencies } = createHandler();
    await run();
    expect(dependencies.agentService.createAgent).toHaveBeenCalledWith({
      name: 'New employee', description: 'Description', systemPrompt: 'Prompt', identity: 'Identity',
      icon: 'employee-avatars/employee-03.webp', model: 'provider/model', workingDirectory: 'D:/projects',
      skillIds: ['spreadsheet'], dialogMainTitle: 'New employee', dialogSubTitle: 'Description',
    });
    expect(dependencies.imService.persistConfig).toHaveBeenCalledWith({
      settings: { platformAgentBindings: {
        'feishu:instance-b': 'existing-employee', 'feishu:instance-a': 'new-employee', weixin: 'new-employee',
      } },
    });
    expect(dependencies.imService.saveAndSyncConfig).toHaveBeenCalledOnce();
    expect(dependencies.agentService.switchAgent).toHaveBeenCalledWith('new-employee');
    expect(dependencies.onClose).toHaveBeenCalledOnce();
    expect(dependencies.resetForm).toHaveBeenCalledOnce();
    expect(dependencies.onCreateSuccess).toHaveBeenCalledOnce();
    expect(dependencies.setCreating.mock.calls).toEqual([[true], [false]]);
  });

  test.each([{ name: ' ' }, { description: ' ' }])('does not submit missing required fields: %o', async (fields) => {
    const { run, dependencies } = createHandler(fields);
    await run();
    expect(dependencies.showRequiredFieldToast).toHaveBeenCalledOnce();
    expect(dependencies.agentService.createAgent).not.toHaveBeenCalled();
    expect(dependencies.onClose).not.toHaveBeenCalled();
  });

  test.each([{ name: 'x'.repeat(21) }, { description: 'x'.repeat(101) }])('keeps length validation: %o', async (fields) => {
    const { run, dependencies } = createHandler(fields);
    await run();
    expect(dependencies.agentService.createAgent).not.toHaveBeenCalled();
  });
});
