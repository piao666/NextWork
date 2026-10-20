import { readFileSync } from 'node:fs';

import ts from 'typescript';
import { describe, expect, test, vi } from 'vitest';

const source = readFileSync('src/renderer/components/agent/AgentCreateModal.tsx', 'utf8');
const ast = ts.createSourceFile('AgentCreateModal.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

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
