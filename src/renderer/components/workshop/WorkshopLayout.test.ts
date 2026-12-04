import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

const styles = postcss.parse(readFileSync(path.resolve('src/renderer/index.css'), 'utf8'));
const board = readFileSync(new URL('./ProposalBoard.tsx', import.meta.url), 'utf8');

// 2026-12-04（终版）：大卡固定 360px 高，滚动只发生在卡片列里、整页不滚动（用户口径
//   「盒子最小 100、最大 360，里面的卡片固定 360px，只有里面的这部分滚动」）。
//   所以卡片行是 minmax(100px, 360px)：窗口矮时这一行能被压下去，整页才不会出滚动条。
//   这条断言守的就是这一点：谁把卡片行的下限调高，窗口一矮整页就会出滚动条，这里会红。
test('constrains the pending grid column independently of thumbnail content width', () => {
  const declarations: Record<string, string> = {};
  styles.walkRules(rule => {
    if (rule.selector !== "[data-workshop-tab='pending'] .workshop-body:has(.workshop-board)") return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  expect(declarations).toMatchObject({
    display: 'grid',
    'grid-template-columns': 'minmax(0, 1fr)',
    'grid-template-rows': 'auto 28px auto 20px minmax(100px, 360px) auto',
  });
});

// 2026-12-04（终版）：大卡自己固定 360px、不滚动；滚动在卡片列（`.workshop-board-column`）上。
// 谁把滚动加回卡片、或让卡片高度跟着外面被压，这里会红。
test('scrolls the fixed-height big card inside the card column', () => {
  const cardClassName = board.match(/className="(workshop-board-card [^"]*)"/)?.[1] ?? '';
  expect(cardClassName).toContain('h-[360px]');
  expect(cardClassName).toContain('shrink-0');
  expect(cardClassName).not.toContain('overflow-y-auto');
  expect(cardClassName).not.toMatch(/\b(h-full|min-h-full|flex-1)\b/);

  const columnClassName = board.match(/className=\{`workshop-board-column ([^`]*)`\}/)?.[1] ?? '';
  expect(columnClassName).toContain('overflow-y-auto');
  expect(columnClassName).toContain('min-h-0');
  expect(columnClassName).not.toContain('justify-center');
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
