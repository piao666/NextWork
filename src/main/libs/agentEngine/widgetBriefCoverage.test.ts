import { describe, expect, test } from 'vitest';

import { validateSvgAgainstBrief, validateSvgGeometry } from './canvasGeometryValidator';
import {
  findBriefCoverageIssues,
  isPlainFlowBrief,
  nodeNameScore,
  parseBriefSkeleton,
} from './widgetBriefCoverage';
import {
  LOGIN_CLEAN_BRIEF,
  LOGIN_CLEAN_SVG,
  LOGIN_REDRAW_BRIEF,
  LOGIN_REDRAW_SVG,
  PAYMENT_REDRAW_BRIEF,
  PAYMENT_REDRAW_SVG,
} from './widgetBriefCoverage.test.helpers';
import { PHONE_FLOW_REDRAW_BRIEF, PHONE_FLOW_WIRES_ONLY_SVG } from './widgetPhoneFlow.test.helpers';

const NEW_KINDS = new Set(['node-missing', 'brief-edge-missing', 'node-empty']);
const newIssues = (svg: string, brief: string, title?: string) =>
  validateSvgAgainstBrief(svg, { brief, title }).filter(issue => NEW_KINDS.has(issue.kind));

describe('parseBriefSkeleton', () => {
  test('「A → 标签 → B」里的短标签不当节点，空步骤截断链条', () => {
    const chains = parseBriefSkeleton([
      '图型：流程图',
      '- 开始 → 输入账号密码 → 格式校验',
      '- 格式校验 → 不通过 → 提示格式错误 → 结束',
    ].join('\n'));
    expect(chains.map(chain => chain.map(token => token && `${token.name}:${token.role}`))).toEqual([
      [null, '输入账号密码:node', '格式校验:node'],
      ['格式校验:node', '不通过:label', '提示格式错误:node', null],
    ]);
  });

  test('排版问题修正段、带坐标的排版指令、括注里的箭头都不进骨架', () => {
    const chains = parseBriefSkeleton([
      '- 系统审核（判定 → 是/否 → 下一步）→ 通知用户',
      '- Q (180, 142) → MatMul 左边 (240, 148)',
      '排版问题修正：',
      '- 格式校验 → 提示格式错误',
    ].join('\n'));
    expect(chains.map(chain => chain.map(token => token?.name ?? null))).toEqual([['系统审核', '通知用户']]);
  });

  test('分号分开的几句话各算一条链，后一句的行首是条件', () => {
    const chains = parseBriefSkeleton('分支2：判定「账号正常？」出边「否」→ 提示账号受限；出边「是」→ 生成登录凭证');
    expect(chains.map(chain => chain.map(token => token && `${token.name}:${token.role}`))).toEqual([
      ['账号正常？:node', '提示账号受限:node'],
      // 「出边「是」」取引号里的「是」：只有是 / 否的词是分支标签。
      ['是:label', '生成登录凭证:node'],
    ]);
  });
});

describe('nodeNameScore', () => {
  test('缩写、多行拼接都算对上；无关词不算', () => {
    expect(nodeNameScore('通知商家发货', '通知发货')).toBeGreaterThan(0);
    expect(nodeNameScore('取消订单', '取消订单释放库存')).toBeGreaterThan(0);
    // 上下标按 NFKC 规范化后比较：「headᵢ」与「headi」是同一个名字。
    expect(nodeNameScore('headᵢ', 'headi')).toBe(1);
    expect(nodeNameScore('锁定账号', '登录成功')).toBe(0);
  });
});

describe('isPlainFlowBrief', () => {
  test('只认普通流程图：泳道 / 架构 / 时序不查', () => {
    expect(isPlainFlowBrief('图型：流程图')).toBe(true);
    expect(isPlainFlowBrief('图型：泳道流程图')).toBe(false);
    expect(isPlainFlowBrief('图型：架构图（从左到右的数据流程图）')).toBe(false);
    expect(isPlainFlowBrief('骨架：A → B', '用户登录流程图')).toBe(true);
    expect(isPlainFlowBrief('图型：柱状图')).toBe(false);
  });
});

describe('说明书 ↔ 成图核对（2026-11-26 会话 5c1b705d）', () => {
  test('登录图重画版：漏画两个节点、留下空框、「验证密码 → 生成登录凭证」没连上', () => {
    const issues = newIssues(LOGIN_REDRAW_SVG, LOGIN_REDRAW_BRIEF, '用户登录流程');
    expect(issues.filter(issue => issue.kind === 'node-missing').map(issue => issue.description))
      .toEqual([expect.stringContaining('提示账号异常'), expect.stringContaining('锁定账号')]);
    expect(issues.some(issue => issue.kind === 'node-empty' && issue.description.includes('x=366 y=220'))).toBe(true);
    expect(issues.some(issue => issue.kind === 'brief-edge-missing'
      && issue.description.includes('「验证密码」→「生成登录凭证」'))).toBe(true);
    expect(issues.every(issue => issue.severe)).toBe(true);
  });

  test('支付图重画版：「发起支付」三条出边、「更新订单状态 → 通知发货」都没连上', () => {
    const edges = newIssues(PAYMENT_REDRAW_SVG, PAYMENT_REDRAW_BRIEF, '订单支付流程')
      .filter(issue => issue.kind === 'brief-edge-missing')
      .map(issue => /「([^」]+)」→「([^」]+)」/.exec(issue.description)?.slice(1, 3).join('→'));
    expect(edges).toEqual([
      '发起支付→更新订单状态',
      '更新订单状态→通知发货',
      '发起支付→提示支付失败',
      '发起支付→取消订单释放库存',
    ]);
  });

  test('说明书类问题排在最前（反馈只列前 8 条），几何问题一条不少', () => {
    const geometry = validateSvgGeometry(PAYMENT_REDRAW_SVG);
    const combined = validateSvgAgainstBrief(PAYMENT_REDRAW_SVG, { brief: PAYMENT_REDRAW_BRIEF });
    expect(combined.slice(0, 4).every(issue => issue.kind === 'brief-edge-missing')).toBe(true);
    expect(combined.slice(4)).toEqual(geometry);
  });

  test('画对了的图不误报（说明书骨架 + 连线标签重复列一遍、回退线用汇流线画）', () => {
    expect(newIssues(LOGIN_CLEAN_SVG, LOGIN_CLEAN_BRIEF, '用户登录流程图')).toEqual([]);
  });

  test('不是流程图、没有说明书、说明书本身就是代码：只做几何校验', () => {
    const asArchitecture = LOGIN_REDRAW_BRIEF.replace('图型：流程图', '图型：架构图');
    expect(newIssues(LOGIN_REDRAW_SVG, asArchitecture).filter(issue => issue.kind !== 'node-empty')).toEqual([]);
    expect(validateSvgAgainstBrief(LOGIN_REDRAW_SVG)).toEqual(validateSvgGeometry(LOGIN_REDRAW_SVG));
    expect(validateSvgAgainstBrief(LOGIN_REDRAW_SVG, { brief: LOGIN_REDRAW_SVG }))
      .toEqual(validateSvgGeometry(LOGIN_REDRAW_SVG));
  });

  test('大半节点对不上（换了说法 / 英文图）时不报漏画', () => {
    const issues = findBriefCoverageIssues({
      brief: '图型：流程图\n- Login → Validate → Done\n- Validate → Retry',
      texts: ['登录', '校验', '重试'],
      nodes: [],
      wires: [],
      hasCurvedWires: false,
    });
    expect(issues).toEqual([]);
  });

  test('图里有曲线连线时不核对连线（读不出走向），漏画节点照报', () => {
    const curved = LOGIN_REDRAW_SVG.replace('</g>\n</g>\n</svg>', '<path d="M10,10 C20,20 30,30 40,40"/></g>\n</g>\n</svg>');
    const kinds = newIssues(curved, LOGIN_REDRAW_BRIEF).map(issue => issue.kind);
    expect(kinds).toContain('node-missing');
    expect(kinds).not.toContain('brief-edge-missing');
  });

  test('回退线（终点是「返回…」）漏画只提示、不打回', () => {
    const issues = findBriefCoverageIssues({
      brief: [
        '图型：流程图',
        '- 提交订单 → 支付处理 → 支付成功',
        '- 支付处理 → 失败 → 提示用户',
        '- 提示用户 → 返回选择支付方式',
      ].join('\n'),
      texts: ['提交订单', '支付处理', '支付成功', '提示用户', '返回选择支付方式'],
      nodes: [
        { x: 0, y: 0, w: 80, h: 44, label: '提交订单' },
        { x: 120, y: 0, w: 80, h: 44, label: '支付处理' },
        { x: 240, y: 0, w: 80, h: 44, label: '支付成功' },
        { x: 120, y: 100, w: 80, h: 44, label: '提示用户' },
        { x: 0, y: 100, w: 80, h: 44, label: '返回选择支付方式' },
      ],
      wires: [
        { points: [[80, 22], [120, 22]], arrow: true },
        { points: [[200, 22], [240, 22]], arrow: true },
        { points: [[160, 44], [160, 100]], arrow: true },
      ],
      hasCurvedWires: false,
    });
    expect(issues).toEqual([expect.objectContaining({ kind: 'brief-edge-missing', severe: false })]);
  });

  test('链尾的成功收尾（「跳转首页」）漏画只提示、不打回', () => {
    const issues = findBriefCoverageIssues({
      brief: '图型：流程图\n- 输入账号密码 → 校验账号密码\n- 校验账号密码 → 登录成功 → 跳转首页',
      texts: ['输入账号密码', '校验账号密码', '登录成功'],
      nodes: [],
      wires: [],
      hasCurvedWires: false,
    });
    expect(issues).toEqual([expect.objectContaining({ kind: 'node-missing', severe: false })]);
  });

  // 2026-12-02 诊断包 832d2314：重画版只剩连线、一个字都没有，原先整图报 0 个问题。
  test('图上一个字都没有（只剩连线）：报 severe 的节点全部漏画', () => {
    const issues = newIssues(PHONE_FLOW_WIRES_ONLY_SVG, PHONE_FLOW_REDRAW_BRIEF, '手机选购筛选主链路');
    expect(issues).toEqual([expect.objectContaining({ kind: 'node-missing', severe: true })]);
    expect(issues[0].description).toContain('图上没有任何文字');
    expect(issues[0].description).toContain('「设定预算区间」');
  });

  test('图上没有文字、但说明书读不出 3 个以上节点：不报', () => {
    expect(findBriefCoverageIssues({
      brief: '图型：流程图\n- 提交 → 审核',
      texts: [],
      nodes: [],
      wires: [],
      hasCurvedWires: false,
    })).toEqual([]);
  });
});
