import fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, test } from 'vitest';

const source = ts.createSourceFile(
  'main.ts',
  fs.readFileSync(path.resolve('src/main/main.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
);

function findNodes(predicate: (node: ts.Node) => boolean): ts.Node[] {
  const matches: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return matches;
}

const registrations = findNodes(node => ts.isCallExpression(node)
  && ts.isIdentifier(node.expression)
  && node.expression.text === 'registerDistillationHandlers');
const declaration = findNodes(node => ts.isVariableDeclaration(node)
  && ts.isIdentifier(node.name)
  && node.name.text === 'initApp')[0] as ts.VariableDeclaration;
const initializer = declaration.initializer as ts.ArrowFunction;
const startupBody = initializer.body as ts.Block;

describe('distillation startup ordering', () => {
  test('publishes through the session-aware outer transaction boundary', () => {
    expect(registrations[0].getText(source)).toContain('transaction: operation => getCoworkStore().runSessionTransaction(operation)');
    const integration = fs.readFileSync(path.resolve('src/main/agentDistillation/integration.ts'), 'utf8');
    expect(integration).not.toContain('deps.db.transaction');
  });

  test('registers once inside initApp rather than during module evaluation', () => {
    expect(registrations).toHaveLength(1);
    expect(registrations[0].parent.parent === startupBody).toBe(true);
  });

  test('waits for app readiness and database assignment before registration', () => {
    const statements = startupBody.statements.map(statement => statement.getText(source));
    const readyIndex = statements.indexOf('await app.whenReady();');
    const storeIndex = statements.indexOf('store = await initStore();');
    const registrationIndex = startupBody.statements.indexOf(registrations[0].parent as ts.Statement);
    expect(readyIndex).toBeGreaterThanOrEqual(0);
    expect(storeIndex).toBeGreaterThan(readyIndex);
    expect(registrationIndex).toBeGreaterThan(storeIndex);
  });

  test('registers recovery and IPC before creating the main window', () => {
    const registrationIndex = startupBody.statements.indexOf(registrations[0].parent as ts.Statement);
    const windowIndex = startupBody.statements.findIndex(statement => statement.getText(source) === 'createWindow();');
    expect(registrationIndex).toBeGreaterThanOrEqual(0);
    expect(windowIndex).toBeGreaterThan(registrationIndex);
  });
});
