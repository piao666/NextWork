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

function collect(root: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node[] {
  const matches: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return matches;
}

const findNodes = (predicate: (node: ts.Node) => boolean): ts.Node[] => collect(source, predicate);

const isCallTo = (node: ts.Node, name: string): node is ts.CallExpression =>
  ts.isCallExpression(node)
  && ts.isIdentifier(node.expression)
  && node.expression.text === name;

const startResumeCalls = findNodes((node) => isCallTo(node, 'startKnowledgeAuditResume'));

const startResumeDeclaration = findNodes(
  (node) =>
    ts.isVariableDeclaration(node)
    && ts.isIdentifier(node.name)
    && node.name.text === 'startKnowledgeAuditResume',
)[0] as ts.VariableDeclaration;

const isFirstPaintOnCall = (node: ts.Node): node is ts.CallExpression => {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== 'ipcMain') return false;
  if (callee.name.text !== 'on') return false;
  const [eventName] = node.arguments;
  return Boolean(
    eventName
    && ts.isStringLiteral(eventName)
    && eventName.text === 'window:renderer-first-paint',
  );
};

const firstPaintHandler = (findNodes(isFirstPaintOnCall)[0] as ts.CallExpression).arguments[1];

const fallbackTimerDeclaration = findNodes(
  (node) =>
    ts.isVariableDeclaration(node)
    && ts.isIdentifier(node.name)
    && node.name.text === 'knowledgeAuditResumeFallbackTimer',
)[0] as ts.VariableDeclaration;

describe('knowledge audit resume startup wiring', () => {
  test('triggers the deferred resume exactly twice in main.ts', () => {
    expect(startResumeCalls).toHaveLength(2);
  });

  test('triggers the resume from the window:renderer-first-paint handler', () => {
    expect(firstPaintHandler).toBeDefined();
    const calls = collect(firstPaintHandler!, (node) => isCallTo(node, 'startKnowledgeAuditResume'));
    expect(calls).toHaveLength(1);
  });

  test('has a starvation fallback timer that also triggers the resume', () => {
    const initializer = fallbackTimerDeclaration.initializer;
    expect(initializer && ts.isCallExpression(initializer)).toBe(true);
    const timerCall = initializer as ts.CallExpression;
    expect(ts.isIdentifier(timerCall.expression) && timerCall.expression.text === 'setTimeout').toBe(true);
    const calls = collect(timerCall, (node) => isCallTo(node, 'startKnowledgeAuditResume'));
    expect(calls).toHaveLength(1);
    // 延迟用命名常量，与 showFallbackTimer 的 10s 兜底对齐。
    const delay = timerCall.arguments[1];
    expect(ts.isIdentifier(delay) && delay.text === 'KNOWLEDGE_AUDIT_RESUME_FALLBACK_DELAY_MS').toBe(true);
  });

  test('clears the fallback timer when the window closes', () => {
    const clearCalls = findNodes(
      (node) =>
        isCallTo(node, 'clearTimeout')
        && node.arguments.length === 1
        && ts.isIdentifier(node.arguments[0])
        && node.arguments[0].text === 'knowledgeAuditResumeFallbackTimer',
    );
    expect(clearCalls).toHaveLength(1);
  });

  test('gates the resume behind the knowledgeAuditResumeStarted one-shot flag', () => {
    const initializer = startResumeDeclaration.initializer;
    expect(initializer && ts.isArrowFunction(initializer)).toBe(true);
    const body = (initializer as ts.ArrowFunction).body;
    expect(ts.isBlock(body)).toBe(true);
    const block = body as ts.Block;

    // if (knowledgeAuditResumeStarted) return;
    const guard = block.statements.find(
      (statement) =>
        ts.isIfStatement(statement)
        && ts.isIdentifier(statement.expression)
        && statement.expression.text === 'knowledgeAuditResumeStarted'
        && ts.isReturnStatement(statement.thenStatement),
    );
    expect(guard).toBeDefined();

    // knowledgeAuditResumeStarted = true;
    const assigned = collect(
      block,
      (node) =>
        ts.isBinaryExpression(node)
        && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isIdentifier(node.left)
        && node.left.text === 'knowledgeAuditResumeStarted'
        && node.right.kind === ts.SyntaxKind.TrueKeyword,
    );
    expect(assigned).toHaveLength(1);
  });
});
