import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

const styles = postcss.parse(readFileSync(path.resolve('src/renderer/index.css'), 'utf8'));
const board = readFileSync(new URL('./ProposalBoard.tsx', import.meta.url), 'utf8');

test('constrains the pending grid column independently of thumbnail content width', () => {
  const declarations: Record<string, string> = {};
  styles.walkRules(rule => {
    if (rule.selector !== "[data-workshop-tab='pending'] .workshop-body:has(.workshop-board)") return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  expect(declarations).toMatchObject({
    display: 'grid',
    'grid-template-columns': 'minmax(0, 1fr)',
    'grid-template-rows': 'auto minmax(28px, 1fr) auto 20px 330px minmax(0, 1fr) auto',
  });
});

test('keeps excess thumbnails inside their existing horizontal scroll container', () => {
  const stripClassName = board.match(/className="(workshop-board-strip[^\"]*)"/)?.[1];
  expect(stripClassName).toContain('overflow-x-auto');
  expect(stripClassName).toContain('snap-x');
  expect(stripClassName).toContain('-mx-6');
  expect(stripClassName).toContain('px-6');
  expect(board).toContain('onPointerMove={handleStripPointerMove}');
  expect(board).toContain('onClick={() => onIndexChange(idx)}');
});
