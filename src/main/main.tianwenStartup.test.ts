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

const startupRestoreCalls = findNodes((node) => {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== 'tianwenAutoConnector') {
    return false;
  }
  if (callee.name.text !== 'schedule') return false;
  const [reason] = node.arguments;
  return Boolean(reason && ts.isStringLiteral(reason) && reason.text === 'startup-session-restore');
});

const declaration = findNodes(node => ts.isVariableDeclaration(node)
  && ts.isIdentifier(node.name)
  && node.name.text === 'initApp')[0] as ts.VariableDeclaration;
const initializer = declaration.initializer as ts.ArrowFunction;
const startupBody = initializer.body as ts.Block;

describe('tianwen knowledge-base startup restore ordering', () => {
  test('schedules the startup restore exactly once', () => {
    expect(startupRestoreCalls).toHaveLength(1);
  });

  test('schedules inside initApp rather than during module evaluation', () => {
    expect(startupRestoreCalls[0].parent.parent === startupBody).toBe(true);
  });

  test('schedules after the store is assigned', () => {
    const statements = startupBody.statements.map(statement => statement.getText(source));
    const storeIndex = statements.indexOf('store = await initStore();');
    const scheduleIndex = startupBody.statements.indexOf(
      startupRestoreCalls[0].parent as ts.Statement,
    );
    expect(storeIndex).toBeGreaterThanOrEqual(0);
    expect(scheduleIndex).toBeGreaterThan(storeIndex);
  });
});
