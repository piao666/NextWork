import { describe, expect, test } from 'vitest';

import { FLOW_SEMANTIC_ISSUE_KINDS, validateSvgAgainstBrief } from './canvasGeometryValidator';
import { checkLaneBriefAssignments, findLaneAssignmentIssues, findLaneBriefGaps, parseBriefLaneAssignments } from './widgetLaneAssignment';

/** 2026-11-27 会话 6b3aed25 首版说明书（原文）。 */
const PURCHASE_BRIEF = [
  '修改上一张图: 否',
  '用户明确不满: 否',
  '',
  '问题：采购申请流程经过申请人、部门主管、总监、采购四个角色的流转路径与审批规则',
  '图型：泳道图',
  '',
  '四条泳道（从上到下）：申请人、部门主管、总监、采购',
  '',
  '节点（共5个）：',
  '- 申请人泳道：「提交采购单」「修改采购单」',
  '- 部门主管泳道：「审批（金额判定）」——复合节点，包含审批动作和金额判定',
  '- 总监泳道：「双审批」',
  '- 采购泳道：「采购下单」',
  '',
  '连线与判定分支：',
  '- 提交采购单 → 审批（金额判定）',
  '- 审批（金额判定）出边：',
  '  - 「≤5000」→ 采购下单',
  '  - 「＞5000」→ 双审批',
  '  - 「驳回」→ 修改采购单',
  '- 双审批出边：',
  '  - 「通过」→ 采购下单',
  '  - 「驳回」→ 修改采购单',
  '- 修改采购单 → 提交采购单（同泳道内回环）',
  '- 采购下单：终点，无出边',
  '',
  '强调：金额 5000 元是审批流程的关键判定阈值',
].join('\n');

const LANES_SVG = `
  <g style="fill:color-mix(in srgb, var(--info) 4%, var(--card));stroke:var(--border-strong);stroke-width:1">
    <rect x="20" y="20" width="640" height="96"/>
    <rect x="20" y="116" width="640" height="96"/>
    <rect x="20" y="212" width="640" height="96"/>
    <rect x="20" y="308" width="640" height="96"/>
  </g>
  <g style="fill:var(--muted);font-size:12px">
    <text x="32" y="68" text-anchor="start" dominant-baseline="central">申请人</text>
    <text x="32" y="164" text-anchor="start" dominant-baseline="central">部门主管</text>
    <text x="32" y="260" text-anchor="start" dominant-baseline="central">总监</text>
    <text x="32" y="356" text-anchor="start" dominant-baseline="central">采购</text>
  </g>`;

/** 首版成图（关思考回落）：「修改采购单」被画进部门主管泳道（y=142）。 */
const PURCHASE_WRONG_SVG = `<svg viewBox="0 0 680 444" xmlns="http://www.w3.org/2000/svg">
  <defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>
  ${LANES_SVG}
  <g style="stroke:var(--info);stroke-width:1">
    <rect x="92" y="46" width="106" height="44" rx="8"/>
    <rect x="92" y="142" width="106" height="44" rx="8"/>
    <rect x="366" y="238" width="90" height="44" rx="8"/>
    <rect x="366" y="334" width="90" height="44" rx="8"/>
  </g>
  <g style="stroke:var(--warn);stroke-width:1"><rect x="240" y="142" width="130" height="44" rx="8"/></g>
  <g style="font-size:13px" text-anchor="middle">
    <text x="145" y="68" dominant-baseline="central">提交采购单</text>
    <text x="145" y="164" dominant-baseline="central">修改采购单</text>
    <text x="305" y="164" dominant-baseline="central">审批（金额判定）</text>
    <text x="411" y="260" dominant-baseline="central">双审批</text>
    <text x="411" y="356" dominant-baseline="central">采购下单</text>
  </g>
  <g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
    <path d="M198,68 L305,68 L305,142"/>
    <path d="M370,164 L411,164 L411,238"/>
    <path d="M370,172 L480,172 L480,356 L456,356"/>
    <path d="M240,164 L198,164"/>
    <path d="M411,282 L411,334"/>
    <path d="M366,260 L145,260 L145,186"/>
    <path d="M92,164 L64,164 L64,68 L92,68"/>
  </g>
</svg>`;

/** 用户不满后的重画版（开思考）：「修改采购单」在申请人泳道。 */
const PURCHASE_RIGHT_SVG = `<svg viewBox="0 0 680 424" xmlns="http://www.w3.org/2000/svg">
  <defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>
  ${LANES_SVG}
  <g style="stroke:var(--info);stroke-width:1">
    <rect x="110" y="46" width="130" height="44" rx="8"/>
    <rect x="510" y="46" width="130" height="44" rx="8"/>
    <rect x="510" y="238" width="130" height="44" rx="8"/>
    <rect x="310" y="334" width="130" height="44" rx="8"/>
  </g>
  <g style="stroke:var(--warn);stroke-width:1"><rect x="310" y="142" width="130" height="44" rx="8"/></g>
  <g style="font-size:13px" text-anchor="middle" dominant-baseline="central">
    <text x="175" y="68">提交采购单</text>
    <text x="575" y="68">修改采购单</text>
    <text x="375" y="164">审批（金额判定）</text>
    <text x="575" y="260">双审批</text>
    <text x="375" y="356">采购下单</text>
  </g>
  <g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
    <path d="M175,90 V164 H310"/>
    <path d="M375,142 V104 H575 V90"/>
    <path d="M440,164 H575 V238"/>
    <path d="M375,186 V334"/>
    <path d="M575,282 V356 H440"/>
    <path d="M575,46 V32 H175 V46"/>
  </g>
</svg>`;

const laneIssues = (svg: string, brief: string) =>
  validateSvgAgainstBrief(svg, { brief, title: '采购申请审批流程' }).filter(issue => issue.kind === 'node-wrong-lane');

describe('parseBriefLaneAssignments', () => {
  test('「L泳道：「A」「B」」写法：泳道清单 + 每个节点的泳道', () => {
    const { lanes, assignments } = parseBriefLaneAssignments(PURCHASE_BRIEF);
    expect(lanes).toEqual(['申请人', '部门主管', '总监', '采购']);
    expect(Object.fromEntries([...assignments.values()].map(({ name, lane }) => [name, lane]))).toEqual({
      提交采购单: '申请人',
      修改采购单: '申请人',
      '审批': '部门主管',
      双审批: '总监',
      采购下单: '采购',
    });
  });

  test('「L泳道节点：」下的编号列表、「[L] A」、「L「A」」写法（历史说明书原文）', () => {
    const sectioned = parseBriefLaneAssignments([
      '图型：泳道图',
      '泳道：客户、客服、仓储',
      '',
      '客户泳道节点：',
      '1. 提交退货申请',
      '2. 寄回商品',
      '',
      '客服泳道节点（3个）：',
      '- 审核申请（判定菱形：通过/拒绝）',
      '',
      '连线：',
      '客服「通知仓储」→ 仓储「签收质检」',
      '判定菱形「通过」→ 客服「通知仓储」',
    ].join('\n'));
    expect(Object.fromEntries([...sectioned.assignments.values()].map(({ name, lane }) => [name, lane]))).toEqual({
      提交退货申请: '客户',
      寄回商品: '客户',
      审核申请: '客服',
      通知仓储: '客服',
      签收质检: '仓储',
    });

    const bracketed = parseBriefLaneAssignments([
      '图型：泳道图',
      '泳道（3条，从上到下）：客户、客服、仓储',
      '1. [客户] 提交退货申请 →',
      '  - 否 → [客服] 驳回通知 → [客户] 结束',
      '4. [仓储] 签收验货 →',
      '- 客服泳道：判定：审核是否通过',
    ].join('\n'));
    expect(Object.fromEntries([...bracketed.assignments.values()].map(({ name, lane }) => [name, lane]))).toEqual({
      提交退货申请: '客户',
      驳回通知: '客服',
      签收验货: '仓储',
      审核是否通过: '客服',
    });
  });

  test('同一节点写进两条泳道：拿不准，不收', () => {
    const { assignments } = parseBriefLaneAssignments([
      '图型：泳道图',
      '- 客户泳道：「提交申请」「通知结果」',
      '- 客服泳道：「审核」「通知结果」',
    ].join('\n'));
    expect([...assignments.values()].map(entry => entry.name)).toEqual(['提交申请', '审核']);
  });
});

describe('泳道归属核对（2026-11-27 会话 6b3aed25「采购申请审批流程」）', () => {
  test('首版：「修改采购单」画进部门主管泳道 → node-wrong-lane（severe、计入流程语义）', () => {
    const issues = laneIssues(PURCHASE_WRONG_SVG, PURCHASE_BRIEF);
    expect(issues).toHaveLength(1);
    expect(issues[0].severe).toBe(true);
    expect(issues[0].description).toContain('「修改采购单」放在「申请人」泳道');
    expect(issues[0].description).toContain('画在了「部门主管」泳道');
    expect(issues[0].briefHint).toContain('「修改采购单」应画在「申请人」泳道');
    expect(FLOW_SEMANTIC_ISSUE_KINDS.has('node-wrong-lane')).toBe(true);
    // 放最前：反馈只列前 8 条。
    expect(validateSvgAgainstBrief(PURCHASE_WRONG_SVG, { brief: PURCHASE_BRIEF })[0].kind).toBe('node-wrong-lane');
  });

  test('重画版：每个节点都在说明书指定的泳道 → 不报', () => {
    expect(laneIssues(PURCHASE_RIGHT_SVG, PURCHASE_BRIEF)).toEqual([]);
  });

  test('不是泳道图、没有说明书：不核对', () => {
    expect(laneIssues(PURCHASE_WRONG_SVG, PURCHASE_BRIEF.replace('图型：泳道图', '图型：流程图'))).toEqual([]);
    expect(validateSvgAgainstBrief(PURCHASE_WRONG_SVG).some(issue => issue.kind === 'node-wrong-lane')).toBe(false);
  });

  test('泳道名写在泳道外的左侧表头：按同一行找泳道', () => {
    const issues = findLaneAssignmentIssues({
      brief: '图型：泳道图\n- 客户泳道：「提交申请」\n- 客服泳道：「审核申请」',
      texts: [{ x: 30, y: 60, content: '客户' }, { x: 30, y: 160, content: '客服' }],
      rects: [{ x: 80, y: 20, w: 560, h: 96 }, { x: 80, y: 116, w: 560, h: 96 }],
      nodes: [
        { x: 120, y: 142, w: 100, h: 44, label: '提交申请' },
        { x: 260, y: 142, w: 100, h: 44, label: '审核申请' },
      ],
    });
    expect(issues.map(issue => issue.description)).toEqual([expect.stringContaining('「提交申请」放在「客户」泳道')]);
  });

  test('认不出泳道区域（只用分隔线画、名字都落在整图底板里）：整张不核对', () => {
    const issues = findLaneAssignmentIssues({
      brief: '图型：泳道图\n- 客户泳道：「提交申请」\n- 客服泳道：「审核申请」',
      texts: [{ x: 30, y: 60, content: '客户' }, { x: 30, y: 160, content: '客服' }],
      rects: [{ x: 0, y: 0, w: 680, h: 240 }],
      nodes: [
        { x: 120, y: 142, w: 100, h: 44, label: '提交申请' },
        { x: 260, y: 142, w: 100, h: 44, label: '审核申请' },
      ],
    });
    expect(issues).toEqual([]);
  });
});

describe('出图前门禁：泳道图说明书必须写明节点归属', () => {
  test('按泳道分组写全了（会话 6b3aed25 原文）：放行', () => {
    expect(findLaneBriefGaps(PURCHASE_BRIEF)).toBeNull();
    expect(checkLaneBriefAssignments('采购申请审批流程', PURCHASE_BRIEF)).toBeNull();
  });

  test('叙述体（历史说明书原文，没有一条可读的归属）：退回并给出固定格式', () => {
    const brief = [
      '问题：退货流程涉及客户、客服、仓储三个角色的协作流程',
      '图型：泳道图',
      '泳道：客户、客服、仓储（3条泳道）',
      '',
      '流程步骤：',
      '1. 客户 → 提交退货申请',
      '2. 客服 → 审核退货信息 → 判定菱形：审核通过？',
      '   - 否 → 通知客户驳回原因 → 流程结束',
      '   - 是 → 发送退货地址',
      '3. 客户 → 寄回商品并填写物流单号',
    ].join('\n');
    const gap = findLaneBriefGaps(brief);
    expect(gap?.noAssignments).toBe(true);
    // 泳道名（客户 / 客服）不当成缺归属的节点。
    expect(gap?.unassigned).not.toContain('客户');
    const reason = checkLaneBriefAssignments('退货流程泳道图', brief);
    expect(reason).toContain('没有写明每个节点属于哪条泳道');
    expect(reason).toContain('泳道：客户、客服、仓储');
    expect(reason).toContain('- 客户泳道：');
    expect(reason).toContain('不要向用户提起');
  });

  test('分组写了一部分、连线里冒出没归属的节点：点名退回', () => {
    const brief = [
      '图型：泳道图',
      '泳道：申请人、部门主管',
      '- 申请人泳道：「提交采购单」',
      '- 部门主管泳道：「审批（金额判定）」',
      '连线：',
      '- 提交采购单 → 审批（金额判定）',
      '- 审批（金额判定） → 驳回 → 修改采购单',
      '- 修改采购单 → 提交采购单',
    ].join('\n');
    expect(findLaneBriefGaps(brief)).toEqual({ lanes: ['申请人', '部门主管'], unassigned: ['修改采购单'], noAssignments: false });
    expect(checkLaneBriefAssignments(undefined, brief)).toContain('「修改采购单」');
  });

  test('连线里用缩略名（「审批」↔「审批（金额判定）」）不算缺归属；不是泳道图不查', () => {
    const brief = [
      '图型：泳道图',
      '- 申请人泳道：「提交采购单」',
      '- 部门主管泳道：「审批金额判定」',
      '- 提交采购单 → 审批金额判定',
    ].join('\n');
    expect(findLaneBriefGaps(brief)).toBeNull();
    expect(checkLaneBriefAssignments(undefined, '图型：流程图\n- 输入账号 → 校验密码 → 登录成功')).toBeNull();
  });
});
