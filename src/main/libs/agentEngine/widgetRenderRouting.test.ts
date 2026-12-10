import { describe, expect, test } from 'vitest';

import {
  briefRequestsColorChange,
  checkFlowBriefBudget,
  countBriefFlowDecisions,
  extractWidgetCode,
  isHtmlWidgetModule,
  looksLikeWidgetCode,
  parseWidgetInput,
  parseWidgetModule,
  resolveWidgetRenderModelChain,
  WIDGET_RENDER_FLASH_MODEL,
  WIDGET_RENDER_PRO_MODEL,
  WidgetDissatisfactionTracker,
  WidgetTurnQuota,
} from './widgetRenderRouting';

describe('parseWidgetInput', () => {
  test('完整代码原样放行', () => {
    expect(parseWidgetInput('<svg viewBox="0 0 10 10"></svg>')).toEqual({ kind: 'code' });
    expect(parseWidgetInput('  <!DOCTYPE html><html></html>')).toEqual({ kind: 'code' });
  });

  test('说明书读出两个判断标记', () => {
    const parsed = parseWidgetInput('修改上一张图: 是\n用户明确不满: 是\n图型：流程图');
    expect(parsed).toMatchObject({ kind: 'brief', revision: true, dissatisfied: true });
  });

  test('标记用中文冒号、带加粗符号也能读到；写「否」为 false', () => {
    const parsed = parseWidgetInput('**修改上一张图：** 否\n- 用户明确不满：否\n图型：柱状图');
    expect(parsed).toMatchObject({ kind: 'brief', revision: false, dissatisfied: false });
  });

  test('没写标记按「否」处理（宁可漏判）', () => {
    expect(parseWidgetInput('图型：时间线\n节点：A、B'))
      .toMatchObject({ kind: 'brief', revision: false, dissatisfied: false });
  });

  test('以 < 开头但不是图形代码的说明书仍按说明书处理', () => {
    expect(looksLikeWidgetCode('<说明>画个图')).toBe(false);
  });

  test('可选第三行「用户要求多图」：写了读成 true，没写为 false', () => {
    expect(parseWidgetInput('修改上一张图: 否\n用户明确不满: 否\n用户要求多图: 是\n图型：流程图'))
      .toMatchObject({ kind: 'brief', moreWidgets: true });
    expect(parseWidgetInput('修改上一张图: 否\n用户明确不满: 否\n图型：流程图'))
      .toMatchObject({ kind: 'brief', moreWidgets: false });
  });
});

// 2026-12-03 P0：模块决定输出格式（diagram / chart / mockup / interactive / art）。
describe('模块行（2026-12-03 P0）', () => {
  test('读出「模块: mockup」，大小写与中文冒号都认', () => {
    expect(parseWidgetModule('模块: mockup\n问题：新闻汇总')).toBe('mockup');
    expect(parseWidgetModule('**模块：** interactive\n问题：步骤')).toBe('interactive');
    expect(parseWidgetModule('- 模块: DIAGRAM')).toBe('diagram');
  });

  test('缺行或拼错返回 null（不猜，交回按代码形态判定）', () => {
    expect(parseWidgetModule('修改上一张图: 否\n图型：流程图')).toBeNull();
    expect(parseWidgetModule('模块: boards')).toBeNull();
  });

  test('只有 mockup / interactive 是 HTML 产物', () => {
    expect(isHtmlWidgetModule(parseWidgetModule('模块: mockup'))).toBe(true);
    expect(isHtmlWidgetModule(parseWidgetModule('模块: interactive'))).toBe(true);
    for (const module of ['diagram', 'chart', 'art']) {
      expect(isHtmlWidgetModule(parseWidgetModule(`模块: ${module}`))).toBe(false);
    }
    expect(isHtmlWidgetModule(null)).toBe(false);
  });

  test('HTML 模块不受流程图判定数预算约束', () => {
    // 循环流程按规范就该用 HTML 步进器画，不存在「推不完连线」的问题。
    const brief = [
      '修改上一张图: 否',
      '用户明确不满: 否',
      '模块: interactive',
      '图型：流程图',
      '- A？ → B （是）',
      '- B？ → C （是）',
      '- C？ → D （是）',
      '- D？ → E （是）',
      '- E？ → F （是）',
    ].join('\n');
    expect(checkFlowBriefBudget('循环流程', brief)).toBeNull();
    // 同一份说明书去掉模块行，照旧按上限拦。
    expect(checkFlowBriefBudget('循环流程', brief.replace('模块: interactive\n', ''))).toContain('个判定');
  });
});

// 2026-11-25 用户要求：每轮最多 4 张图，用户明确要更多才多画。
describe('WidgetTurnQuota', () => {
  const fresh = (title: string) => ({ title, revision: false, moreWidgets: false });

  test('同一条用户消息第 5 张新图被拦；新消息到来后重新计数', () => {
    const quota = new WidgetTurnQuota(4);
    for (const title of ['A', 'B', 'C', 'D']) expect(quota.admit('s1', 'm1', fresh(title))).toBe(true);
    expect(quota.admit('s1', 'm1', fresh('E'))).toBe(false);
    expect(quota.admit('s1', 'm2', fresh('E'))).toBe(true);
  });

  test('几何重驱 / 改图重画已有标题、或标了修改上一张图：不占名额、不拦', () => {
    const quota = new WidgetTurnQuota(2);
    expect(quota.admit('s1', 'm1', fresh('A'))).toBe(true);
    expect(quota.admit('s1', 'm1', fresh('B'))).toBe(true);
    expect(quota.admit('s1', 'm1', fresh(' a '))).toBe(true);
    expect(quota.admit('s1', 'm1', { title: 'A 改名', revision: true, moreWidgets: false })).toBe(true);
    expect(quota.admit('s1', 'm1', fresh('C'))).toBe(false);
  });

  test('本轮任一张写了「用户要求多图: 是」，本轮不再拦', () => {
    const quota = new WidgetTurnQuota(1);
    expect(quota.admit('s1', 'm1', { title: 'A', revision: false, moreWidgets: true })).toBe(true);
    expect(quota.admit('s1', 'm1', fresh('B'))).toBe(true);
    expect(quota.admit('s1', 'm1', fresh('C'))).toBe(true);
    expect(quota.admit('s1', 'm2', fresh('D'))).toBe(true);
    expect(quota.admit('s1', 'm2', fresh('E'))).toBe(false);
  });

  test('拿不到用户消息 id 时不拦；不同会话分开计数', () => {
    const quota = new WidgetTurnQuota(1);
    expect(quota.admit('s1', null, fresh('A'))).toBe(true);
    expect(quota.admit('s1', null, fresh('B'))).toBe(true);
    expect(quota.admit('s1', 'm1', fresh('A'))).toBe(true);
    expect(quota.admit('s2', 'm9', fresh('B'))).toBe(true);
    expect(quota.admit('s1', 'm1', fresh('B'))).toBe(false);
  });
});

describe('briefRequestsColorChange（2026-11-25 诊断包 79739252）', () => {
  test.each([
    '用户原话：「把 A、B 的柱子颜色改深一点」',
    '要改的地方：两根柱子在原配色基础上整体加深',
    '柱子太浅了，调深一些',
    '把配色换一下',
    '把 B 柱换成红色',
  ])('改色要求：%s', (brief) => {
    expect(briefRequestsColorChange(brief)).toBe(true);
  });

  test.each([
    '图型：柱状图\n- 产品 A：100\n- 产品 B：95（由上一版 80 改为 95）',
    '沿用上一版的深色柱体配色与整体版式',
    '强调：产品 A 为最大值',
  ])('不是改色要求：%s', (brief) => {
    expect(briefRequestsColorChange(brief)).toBe(false);
  });
});

describe('WidgetDissatisfactionTracker', () => {
  test('同一张图连续两次明确不满累计到 2', () => {
    const tracker = new WidgetDissatisfactionTracker();
    expect(tracker.record('s1', 'm1', { revision: true, dissatisfied: true })).toBe(1);
    expect(tracker.record('s1', 'm2', { revision: true, dissatisfied: true })).toBe(2);
  });

  test('同一条用户消息里多次出图不重复计数', () => {
    const tracker = new WidgetDissatisfactionTracker();
    tracker.record('s1', 'm1', { revision: true, dissatisfied: true });
    expect(tracker.record('s1', 'm1', { revision: true, dissatisfied: true })).toBe(1);
    expect(tracker.record('s1', 'm1', { revision: false, dissatisfied: false })).toBe(1);
  });

  test('中间一次没表达不满或改画新图，连续性断开清零', () => {
    const tracker = new WidgetDissatisfactionTracker();
    tracker.record('s1', 'm1', { revision: true, dissatisfied: true });
    expect(tracker.record('s1', 'm2', { revision: true, dissatisfied: false })).toBe(0);
    expect(tracker.record('s1', 'm3', { revision: true, dissatisfied: true })).toBe(1);
    expect(tracker.record('s1', 'm4', { revision: false, dissatisfied: true })).toBe(0);
  });

  test('会话之间互不影响', () => {
    const tracker = new WidgetDissatisfactionTracker();
    tracker.record('a', 'm1', { revision: true, dissatisfied: true });
    expect(tracker.peek('b')).toBe(0);
  });
});

describe('resolveWidgetRenderModelChain', () => {
  test('默认 flash，原模型作回落', () => {
    expect(resolveWidgetRenderModelChain(0, 'lobsterai-server/kimi-k3')).toEqual([
      `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`,
      'lobsterai-server/kimi-k3',
    ]);
  });

  test('连续两次不满改 pro', () => {
    expect(resolveWidgetRenderModelChain(1, null)[0]).toBe(`lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`);
    expect(resolveWidgetRenderModelChain(2, 'kimi-k3')[0]).toBe(`lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`);
  });

  test('原模型恰好就是固定模型时，回落到另一个出图模型，不重试同一个（裸 id 与带前缀视为同一个）', () => {
    const flash = `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`;
    const pro = `lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`;
    expect(resolveWidgetRenderModelChain(0, WIDGET_RENDER_FLASH_MODEL)).toEqual([flash, pro]);
    expect(resolveWidgetRenderModelChain(0, flash)).toEqual([flash, pro]);
    expect(resolveWidgetRenderModelChain(2, pro)).toEqual([pro, flash]);
  });

  test('拿不到原模型时同样回落到另一个出图模型', () => {
    expect(resolveWidgetRenderModelChain(0, null)).toEqual([
      `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`,
      `lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`,
    ]);
  });

  test('原模型是 pro、本次用 flash 时 pro 作回落', () => {
    expect(resolveWidgetRenderModelChain(0, WIDGET_RENDER_PRO_MODEL)).toEqual([
      `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`,
      `lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`,
    ]);
  });
});

describe('extractWidgetCode', () => {
  test('取代码围栏里的 SVG', () => {
    const reply = '好的\n```svg\n<svg viewBox="0 0 10 10"><rect/></svg>\n```\n完成';
    expect(extractWidgetCode(reply)).toBe('<svg viewBox="0 0 10 10"><rect/></svg>');
  });

  test('没有围栏时取正文里的完整 svg，并忽略 think 段', () => {
    const reply = '<think>先想想 <svg> 怎么画</think>结果：<svg><g/></svg>';
    expect(extractWidgetCode(reply)).toBe('<svg><g/></svg>');
  });

  test('HTML 文档整份取出', () => {
    expect(extractWidgetCode('```html\n<!DOCTYPE html><html><body>x</body></html>\n```'))
      .toBe('<!DOCTYPE html><html><body>x</body></html>');
  });

  test('被截断的输出（没有闭合 svg）视为失败', () => {
    expect(extractWidgetCode('```svg\n<svg viewBox="0 0 10 10"><rect')).toBeNull();
    expect(extractWidgetCode('抱歉，我无法画这张图')).toBeNull();
  });

  // 2026-12-03 P0：HTML 卡片里允许内联小图标（`<svg>` 画箭头 / 图标）。
  test('HTML 卡片整段取出，不被内联小图标截断', () => {
    const card = [
      '<div style="display:grid;gap:12px">',
      '<h2 class="sr-only">今日资讯</h2>',
      '<article style="border:1px solid var(--border-strong)">',
      '<svg width="12" height="12"><path d="M2 6h8"/></svg>',
      '标题文字',
      '</article>',
      '</div>',
    ].join('\n');
    expect(extractWidgetCode(`\`\`\`html\n${card}\n\`\`\``)).toBe(card);
  });

  test('以 <h2 class="sr-only"> / <form> / <ul> 开头的片段也算代码', () => {
    expect(looksLikeWidgetCode('<h2 class="sr-only">步进器</h2><div></div>')).toBe(true);
    expect(looksLikeWidgetCode('<form><input/></form>')).toBe(true);
    expect(looksLikeWidgetCode('<ul><li>a</li></ul>')).toBe(true);
    // HTML 文档与 SVG 行为不变。
    expect(looksLikeWidgetCode('<svg viewBox="0 0 10 10"></svg>')).toBe(true);
    expect(looksLikeWidgetCode('画个流程图')).toBe(false);
    expect(looksLikeWidgetCode('<说明>画个图')).toBe(false);
  });
});

describe('流程图说明书判定数预算（2026-11-26 诊断包 fef1484c）', () => {
  // 现场原文（登录图第一版说明书骨架）：4 个判定。
  const LOGIN_BRIEF = [
    '修改上一张图: 否',
    '用户明确不满: 否',
    '图型：流程图',
    '骨架内容：',
    '- 输入账号密码 → 校验格式 → 格式正确？→ 是/否',
    '- 否 → 提示格式错误 → 返回输入',
    '- 是 → 验证密码 → 密码正确？→ 是/否',
    '- 是 → 检查账号状态 → 账号正常？→ 是/否',
    '- 是 → 是否首次登录？→ 是/否',
  ].join('\n');
  // 现场原文（退款图说明书骨架）：3 个判定。
  const REFUND_BRIEF = [
    '修改上一张图: 否',
    '用户明确不满: 否',
    '图型：流程图',
    '- 提交退款申请 → 验证订单 → 订单存在？→ 是/否',
    '- 是 → 检查退款期限 → 在期限内？→ 是/否',
    '- 是 → 平台审核 → 审核通过？→ 是/否',
  ].join('\n');
  const detailed = (brief: string) => brief.replace('图型：', '用户要求完整流程: 是\n图型：');

  test('按「问句 → 是/否」数判定，同一问句只算一次', () => {
    expect(countBriefFlowDecisions(LOGIN_BRIEF)).toBe(4);
    expect(countBriefFlowDecisions(REFUND_BRIEF)).toBe(3);
    expect(countBriefFlowDecisions(`${REFUND_BRIEF}\n- 再次：审核通过？→ 是/否`)).toBe(3);
  });

  test('常识流程 4 个判定 → 退回，理由写明上限与精简方法', () => {
    const reason = checkFlowBriefBudget('登录流程图', LOGIN_BRIEF);
    expect(reason).toContain('4 个判定');
    expect(reason).toContain('上限 3');
    expect(reason).toContain('用户要求完整流程: 是');
    expect(reason).toContain('不是用户反馈');
  });

  test('3 个判定放行；写了「用户要求完整流程: 是」时 4 个也放行', () => {
    expect(checkFlowBriefBudget('退款流程图', REFUND_BRIEF)).toBeNull();
    expect(checkFlowBriefBudget('登录流程图', detailed(LOGIN_BRIEF))).toBeNull();
  });

  test('完整流程也有上限：5 个判定仍退回', () => {
    const five = `${detailed(LOGIN_BRIEF)}\n- 是 → 风控通过？→ 是/否`;
    expect(checkFlowBriefBudget('登录流程图', five)).toContain('上限 4');
  });

  test('连线清单写法「问句？ → 目标 （标签：是）」也算判定（2026-11-30 诊断包 ab1cc7b3）', () => {
    // 现场原文（耳机选购筛选链路）：5 个判定，旧判据一个都数不到。
    const EARPHONE_BRIEF = [
      '修改上一张图: 否',
      '用户明确不满: 否',
      '图型：流程图（决策树，单一主链、两条分支支线）',
      '连线（起点 → 终点，判定出边写 2 字标签）：',
      '- 预算 ≤500 元 → 优先入耳式？',
      '- 优先入耳式？ → 降噪 ≥35dB？ （标签：是）',
      '- 优先入耳式？ → 整机 ≤280g？ （标签：否）',
      '- 降噪 ≥35dB？ → 单次续航 ≥6h？ （标签：是）',
      '- 降噪 ≥35dB？ → 淘汰出局 （标签：否）',
      '- 单次续航 ≥6h？ → 双麦通话降噪？ （标签：是）',
      '- 单次续航 ≥6h？ → 淘汰出局 （标签：否）',
      '- 整机 ≤280g？ → 双麦通话降噪？ （标签：是）',
      '- 整机 ≤280g？ → 淘汰出局 （标签：否）',
      '- 双麦通话降噪？ → 地铁实测通过？ （标签：是）',
      '- 双麦通话降噪？ → 淘汰出局 （标签：否）',
      '- 地铁实测通过？ → 锁定下单',
    ].join('\n');
    expect(countBriefFlowDecisions(EARPHONE_BRIEF)).toBe(5);
    expect(checkFlowBriefBudget('500 元以内通勤降噪耳机筛选链路', EARPHONE_BRIEF)).toContain('5 个判定');
    // 简写「（是）」同样认；没带是/否标签的问句出边不算。
    expect(countBriefFlowDecisions('- 格式正确？ → 验证密码 （是）\n- 地铁实测通过？ → 锁定下单')).toBe(1);
  });

  test('不是流程图不查（状态机）', () => {
    expect(checkFlowBriefBudget('订单状态机', LOGIN_BRIEF.replace('图型：流程图', '图型：状态机'))).toBeNull();
  });
});
