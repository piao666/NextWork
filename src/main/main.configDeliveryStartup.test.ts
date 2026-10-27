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

function findReadyCallbacks(node: ts.Node = source): ts.PropertyAssignment[] {
  const matches: ts.PropertyAssignment[] = [];
  if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'onGatewayClientReady') {
    matches.push(node);
  }
  ts.forEachChild(node, child => { matches.push(...findReadyCallbacks(child)); });
  return matches;
}

describe('gateway startup config delivery integration', () => {
  test('ready callback replays pending configuration through the sync gate and apply queue', () => {
    const callbacks = findReadyCallbacks();
    expect(callbacks).toHaveLength(1);
    const callback = callbacks[0].getText(source);
    expect(callback).toContain('trackConfigSync(openClawConfigApplyQueue.then(');
    expect(callback).toContain('flushPendingOpenClawConfigDelivery(manager.getConfigPath(), manager.getStatus().phase)');
    expect(callback).toContain('openClawConfigApplyQueue = replay.then(');
  });
});
