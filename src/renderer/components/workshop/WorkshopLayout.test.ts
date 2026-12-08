import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

const styles = postcss.parse(readFileSync(path.resolve('src/renderer/index.css'), 'utf8'));
const board = readFileSync(new URL('./ProposalBoard.tsx', import.meta.url), 'utf8');

// 2026-12-04（终版）：大卡固定 360px 高，滚动只发生在卡片列里、整页不滚动（用户口径
//   「盒子最小 100、最大 360，里面的卡片固定 360px，只有里面的这部分滚动」）。
//   所以卡片行的下限是 100px：窗口矮时这一行能被压下去，整页才不会出滚动条。
//   这条断言守的就是这一点：谁把卡片行的下限调高，窗口一矮整页就会出滚动条，这里会红。
// 2026-12-07（用户定方案）：计数行搬出网格，与卡片包在同一个盒子里整体居中 ⇒ 网格从 6 行
//   变成 4 行：横幅 / 横幅下方留白 28px / 卡片层（计数行 + 卡片）/ 缩略条。
//   卡片行是 minmax(100px, 1fr)：窗口高时吃掉全部多余高度，盒子才能把内容居中；
//   上限若写死（上一版 360px），多出来的高度会被网格平分给其余各行，横幅就被撑高。
test('constrains the pending grid column independently of thumbnail content width', () => {
  const declarations: Record<string, string> = {};
  styles.walkRules(rule => {
    if (rule.selector !== "[data-workshop-tab='pending'] .workshop-body:has(.workshop-board)") return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  expect(declarations).toMatchObject({
    display: 'grid',
    'grid-template-columns': 'minmax(0, 1fr)',
    'grid-template-rows': 'auto 28px minmax(100px, 1fr) auto',
  });
});

// 2026-12-07（用户定方案）：「计数行 + 卡片」整体居中。几个环节缺一个都会坏：
//   ① 计数行从 WorkshopView 通过 `header` 传给 ProposalBoard（不再是网格的独立一行）；
//   ② ProposalBoard 里有居中盒子（`data-workshop-board-stage`，flex 纵向 + `justify-center`）；
//   ③ 卡片列在盒子里不拉伸占满（`flex: 0 1 auto`），否则盒子被占满、等于没居中；
//      空间不够时卡片列让出高度、在自己内部滚动，计数行不会被挤出可视区；
//   ④ 横幅钉在所在行顶部、缩略条钉在底部，不被多余高度撑开；
//   ⑤ 【12-08】宽度、居中、左右留白**只在居中盒子上**：计数行与卡片都不再各带一套
//      「列宽 + 内边距」—— 各带一套时窗口缩小后两边收缩方式不同，左右边界对不齐
//      （用户：「左右布局跟下面的卡片对不上……按道理放到一个 div 盒子里面控制一个外面的 div 盒子就行了」）。
// 用户报过的坏法：计数行被网格撑高（「莫名其妙有个高度」）、内容整体顶到上面（「整体得居中」）、
//   计数行比卡片窄（左右对不齐）。
test('centers the count row together with the big card inside the pending card row', () => {
  const view = readFileSync(new URL('./WorkshopView.tsx', import.meta.url), 'utf8');
  const viewProps = readFileSync(new URL('./proposalView.ts', import.meta.url), 'utf8');
  const constantValue = (name: string): string => viewProps.match(new RegExp("export const " + name + " = '([^']*)';"))?.[1] ?? '';

  // ① 计数行通过 header 传入，且不再是网格的独立子项（网格里没有给它指定行号的规则）。
  expect(view).toMatch(/header=\{pendingCount > 0 \?/);
  const countRowGridRules: string[] = [];
  styles.walkRules(rule => {
    if (rule.selector.includes('> .workshop-board-count')) countRowGridRules.push(rule.selector);
  });
  expect(countRowGridRules).toEqual([]);

  // ② 居中盒子存在，且是纵向 flex + 居中（类名是「写死部分 + 两个常量」拼出来的，两段都要看）。
  const stageClassName = board.match(/data-workshop-board-stage="true"\s+className=\{`([^`]*)`\}/)?.[1] ?? '';
  expect(stageClassName).toContain('flex-col');
  expect(stageClassName).toContain('justify-center');
  expect(stageClassName).toMatch(/\bmin-h-0\b/);
  expect(board).toContain('{header}');
  // ⑤ 盒子是唯一带「列宽 + 左右留白」的地方。
  expect(stageClassName).toContain('${BOARD_CARD_COLUMN_CLASS}');
  expect(stageClassName).toContain('${BOARD_CARD_GUTTER_CLASS}');
  const COLUMN_CLASS = constantValue('BOARD_CARD_COLUMN_CLASS');
  const GUTTER_CLASS = constantValue('BOARD_CARD_GUTTER_CLASS');
  const gutterTokens = GUTTER_CLASS.split(/\s+/).filter(Boolean);
  for (const token of gutterTokens) expect(COLUMN_CLASS).not.toContain(token);

  // 计数行：不定宽，不带与盒子重复的那 24px 留白（带了就会和盒子的留白叠成 48px）。
  // 【12-08】计数行自己可以有**文字内缩**（用户要求左右各 12px，`px-3`）—— 那是文字相对卡片
  //   边缘的内缩量，与盒子的留白是两回事，这里不拦。只拦 `px-6` 这类与 `BOARD_CARD_GUTTER_CLASS`
  //   相同的留白。
  const countRowClassName = view.match(/className=\{`([^`]*)`\}>\s*<div className="text-\[14px\] font-medium leading-\[24px\]/)?.[1] ?? '';
  expect(countRowClassName).toContain('workshop-board-count-row');
  expect(countRowClassName).not.toContain('${BOARD_CARD_COLUMN_CLASS}');
  expect(countRowClassName).not.toContain('${BOARD_CARD_GUTTER_CLASS}');
  for (const token of gutterTokens) expect(countRowClassName).not.toMatch(new RegExp('\\b' + token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b'));

  // 卡片列与卡片外层：不定宽、不留白。（类名在源码里只出现一次，直接按开头匹配。）
  const columnClassName = board.match(/className="(workshop-board-column [^"]*)"/)?.[1] ?? '';
  expect(columnClassName).toContain('workshop-board-column');
  expect(columnClassName).not.toContain('${BOARD_CARD_COLUMN_CLASS}');
  const viewportClassName = board.match(/className="(workshop-board-card-viewport[^"]*)"/)?.[1] ?? '';
  expect(viewportClassName).toContain('workshop-board-card-viewport');
  expect(viewportClassName).not.toContain('${BOARD_CARD_GUTTER_CLASS}');
  for (const token of gutterTokens) expect(viewportClassName).not.toMatch(new RegExp('\\b' + token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b'));

  // ③ 卡片列在盒子里按内容高度排、可收缩。
  const columnFlex: string[] = [];
  styles.walkRules(rule => {
    if (rule.selector !== "[data-workshop-board-stage='true'] > .workshop-board-column") return;
    rule.walkDecls(declaration => { if (declaration.prop === 'flex') columnFlex.push(declaration.value); });
  });
  expect(columnFlex).toEqual(['0 1 auto']);

  // ④ 横幅与缩略条各自钉在所在行的上 / 下沿。
  const alignSelfOf = (selector: string): string | undefined => {
    let value: string | undefined;
    styles.walkRules(rule => {
      if (rule.selector !== selector) return;
      rule.walkDecls(declaration => {
        if (declaration.prop === 'align-self') value = declaration.value;
      });
    });
    return value;
  };
  expect(alignSelfOf("[data-workshop-tab='pending'] .workshop-body:has(.workshop-board) > section")).toBe('start');
  expect(alignSelfOf("[data-workshop-tab='pending'] .workshop-board > :last-child")).toBe('end');
});

// 2026-12-04（终版）：大卡高度不跟外面被压、自己不滚动；滚动在卡片列（`.workshop-board-column`）上。
// 谁把滚动加回卡片、或让卡片高度跟着外面被压，这里会红。
// 【12-08】高度从写死 360px 改成「下限 400、随屏幕高度增长、上限 940」（用户：大屏上卡片适当变高；
//   随后「再大 40px」，下限 360 → 400、上限 900 → 940）。
//   规则在 `index.css` 的 `.workshop-board-card` 里；这条断言守住三件事：
//   ① 下限是 400；
//   ② 随屏幕高度（100vh）增长 —— 写死高度就回到了「大屏上下留白过大」；
//   ③ 有上限 —— 没有上限的话 4K 以上卡片会被拉得过长。
test('scrolls the big card with a bounded screen-aware height inside the card column', () => {
  const cardClassName = board.match(/className="(workshop-board-card [^"]*)"/)?.[1] ?? '';
  // 高度只在样式表里给，组件类名上不能再写高度（两处都写会互相覆盖）。
  expect(cardClassName).not.toMatch(/\b(h-\[|min-h-\[|max-h-\[|h-full|min-h-full|flex-1)\b/);
  expect(cardClassName).toContain('shrink-0');
  expect(cardClassName).not.toContain('overflow-y-auto');

  const cardHeight: string[] = [];
  styles.walkRules(rule => {
    if (rule.selector !== '.workshop-board-card') return;
    rule.walkDecls(declaration => { if (declaration.prop === 'height') cardHeight.push(declaration.value); });
  });
  expect(cardHeight).toHaveLength(1);
  const height = cardHeight[0];
  expect(height).toMatch(/^clamp\(400px, /);
  expect(height).toMatch(/100vh/);
  expect(height).toMatch(/, 940px\)$/);

  // 卡片列的类名从「模板字符串」改成了普通字符串（宽度类已上移到居中盒子）。
  const columnClassName = board.match(/className="(workshop-board-column [^"]*)"/)?.[1] ?? '';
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
