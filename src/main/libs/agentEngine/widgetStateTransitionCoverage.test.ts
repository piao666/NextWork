import { describe, expect, test } from 'vitest';

import { countFlowSemanticIssues, validateSvgAgainstBrief } from './canvasGeometryValidator';
import { DEVICE_STATE_BRIEF, DEVICE_STATE_SVG } from './widgetDeviceState.test.helpers';
import {
  findStateTransitionCoverageIssues,
  type StateTransitionCoverageInput,
  StateTransitionIssueKind,
  type StateTransitionNode,
  type StateTransitionText,
} from './widgetStateTransitionCoverage';

const node = (label: string, x: number, y: number): StateTransitionNode => ({
  label,
  x,
  y,
  w: 100,
  h: 44,
});

const label = (content: string, x: number, y: number): StateTransitionText => ({
  content,
  x,
  y,
  bbox: { x: x - 18, y: y - 7, w: 36, h: 14 },
});

const wire = (points: Array<[number, number]>) => ({ points, arrow: true });

const brief = `
图型：状态机
状态：待受理、处理中、已驳回、已关闭
转移：
- 待受理 --驳回--> 已驳回
- 已驳回 --修改后重提--> 待受理
`;

const input = (overrides: Partial<StateTransitionCoverageInput> = {}): StateTransitionCoverageInput => ({
  brief,
  nodes: [node('待受理', 20, 20), node('已驳回', 220, 120)],
  texts: [label('驳回', 170, 88), label('修改后重提', 132, 112)],
  wires: [
    wire([[120, 42], [170, 42], [170, 142], [220, 142]]),
    wire([[220, 154], [150, 154], [150, 54], [120, 54]]),
  ],
  hasCurvedWires: false,
  ...overrides,
});

const kinds = (value: StateTransitionCoverageInput) =>
  findStateTransitionCoverageIssues(value).map(issue => issue.kind);

describe('findStateTransitionCoverageIssues', () => {
  test('结构化三元组、方向、动作标签都正确时不报错', () => {
    expect(findStateTransitionCoverageIssues(input())).toEqual([]);
  });

  test('把“重新打开”画成节点，同时没有连到说明书目标时报告动作节点和缺失转移', () => {
    const value = input({
      brief: '图型：状态图\n- 已关闭 --重新打开--> 待受理',
      nodes: [node('已关闭', 20, 20), node('重新打开', 180, 20), node('处理中', 340, 20), node('待受理', 500, 20)],
      texts: [],
      wires: [wire([[120, 42], [180, 42]]), wire([[280, 42], [340, 42]])],
    });
    expect(kinds(value)).toContain(StateTransitionIssueKind.ActionAsNode);
    expect(kinds(value)).toContain(StateTransitionIssueKind.Missing);
  });

  test('重新打开箭头连到处理中而不是待受理时报告缺失转移', () => {
    const value = input({
      brief: '图型：状态机\n- 已关闭 --重新打开--> 待受理',
      nodes: [node('已关闭', 20, 20), node('处理中', 220, 20), node('待受理', 420, 20)],
      texts: [label('重新打开', 170, 22)],
      wires: [wire([[120, 42], [220, 42]])],
    });
    expect(kinds(value)).toContain(StateTransitionIssueKind.Missing);
  });

  test('说明书中的动作“驳回”被画成节点，而目标应为“已驳回”时报告动作节点', () => {
    const value = input({
      brief: '图型：状态流转\n- 待受理 --驳回--> 已驳回',
      nodes: [node('待受理', 20, 20), node('驳回', 220, 20), node('已驳回', 420, 20)],
      texts: [],
      wires: [wire([[120, 42], [220, 42]])],
    });
    expect(kinds(value)).toContain(StateTransitionIssueKind.ActionAsNode);
  });

  test('动作文字存在但贴在另一条边旁时报告标签挂错', () => {
    const value = input({
      brief: '图型：状态图\n- 待受理 --驳回--> 已驳回\n- 待验收 --验收退回--> 处理中',
      nodes: [
        node('待受理', 20, 20), node('已驳回', 220, 20),
        node('待验收', 20, 140), node('处理中', 220, 140),
      ],
      texts: [label('驳回', 170, 22), label('验收退回', 170, 35)],
      wires: [wire([[120, 42], [220, 42]]), wire([[120, 162], [220, 162]])],
    });
    expect(kinds(value)).toContain(StateTransitionIssueKind.LabelMissing);
  });

  test('两条转移共用非零长度线段时报告共享线路', () => {
    const value = input({
      brief: '图型：状态机\n- A --退回--> B\n- C --重开--> D',
      nodes: [node('A', 20, 20), node('B', 300, 100), node('C', 20, 180), node('D', 300, 180)],
      texts: [label('退回', 190, 70), label('重开', 250, 160)],
      wires: [
        wire([[120, 42], [180, 42], [180, 122], [300, 122]]),
        wire([[120, 202], [180, 202], [180, 122], [240, 122], [240, 202], [300, 202]]),
      ],
    });
    expect(kinds(value)).toContain(StateTransitionIssueKind.RouteShared);
  });

  test('canvas 校验入口会启用状态三元组核对', () => {
    const svg = `<svg viewBox="0 0 680 180">
      <defs><marker id="arrow"/></defs>
      <rect x="20" y="20" width="100" height="44" rx="8"/><text x="70" y="42">已关闭</text>
      <rect x="180" y="20" width="100" height="44" rx="8"/><text x="230" y="42">重新打开</text>
      <rect x="340" y="20" width="100" height="44" rx="8"/><text x="390" y="42">处理中</text>
      <rect x="500" y="20" width="100" height="44" rx="8"/><text x="550" y="42">待受理</text>
      <g marker-end="url(#arrow)"><line x1="120" y1="42" x2="180" y2="42"/><line x1="280" y1="42" x2="340" y2="42"/></g>
    </svg>`;
    const issues = validateSvgAgainstBrief(svg, {
      brief: '图型：状态机\n- 已关闭 --重新打开--> 待受理',
      title: '订单状态流转',
    });
    const issueKinds = issues.map(issue => issue.kind);
    expect(issueKinds).toContain(StateTransitionIssueKind.ActionAsNode);
    expect(issueKinds).toContain(StateTransitionIssueKind.Missing);
  });

  test('普通流程图不启用状态转移检查', () => {
    expect(findStateTransitionCoverageIssues(input({
      brief: '图型：流程图\n- 提交 --通过--> 完成',
    }))).toEqual([]);
  });

  test('状态机说明书没有结构化三元组时不猜测', () => {
    expect(findStateTransitionCoverageIssues(input({
      brief: '图型：状态机\n节点包括待受理、处理中、已关闭，重新打开后回到待受理。',
    }))).toEqual([]);
  });
});

// Colon-style briefs are emitted by the planning model as well as the legacy
// source --action--> target notation. They must enter the same validation path.
describe('device state diagram regression', () => {
  test.each(['暂停 → 空闲：取消任务', '暂停 -> 空闲: 取消任务', '暂停 --取消任务--> 空闲'])(
    'checks explicit transition: %s', transition => {
      const issues = findStateTransitionCoverageIssues(input({
        brief: '图型：状态机\n- ' + transition,
        nodes: [], texts: [], wires: [],
      }));
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ kind: StateTransitionIssueKind.Missing, severe: true });
      expect(issues[0].description).toContain('暂停 --取消任务--> 空闲');
    },
  );

  test('mixed equivalent formats are deduplicated', () => {
    const issues = findStateTransitionCoverageIssues(input({
      brief: '图型：状态机\n- 暂停 → 空闲：取消任务\n2. 暂停 --取消任务--> 空闲',
      nodes: [], texts: [], wires: [],
    }));
    expect(issues).toHaveLength(1);
  });

  test('valid colon-style diagram passes', () => {
    expect(findStateTransitionCoverageIssues(input({
      brief: '图型：状态机\n- 待受理 → 已驳回：驳回\n- 已驳回 → 待受理：修改后重提',
    }))).toEqual([]);
  });

  test.each([
    [[170, 42], [120, 42]], // right edge, pointing left
    [[-30, 42], [20, 42]], // left edge, pointing right
    [[70, -30], [70, 20]], // top edge, pointing down
    [[70, 114], [70, 64]], // bottom edge, pointing up
    [[70, 114], [70, 64], [70, 64]], // repeated final point
  ])('accepts incoming target segment %j', (...points) => {
    const value = input({
      brief: '状态机\n- 来源 → 目标：转移',
      nodes: [node('来源', 300, 150), node('目标', 20, 20)],
      wires: [wire([[300, 172], ...points as Array<[number, number]>])],
    });
    expect(kinds(value)).not.toContain(StateTransitionIssueKind.EntryInvalid);
  });

  test.each([
    [[40, 64], [20, 64]], // diagnostic: tangent along bottom edge to corner
    [[70, 42], [20, 42]], // exiting the box
    [[70, 20], [70, 20]], // repeated endpoint still cannot hide an outward approach
  ])('rejects outward or tangent target segment %j', (...points) => {
    const value = input({
      brief: '状态机\n- 来源 → 目标：转移',
      nodes: [node('来源', 300, 150), node('目标', 20, 20)],
      wires: [wire([[300, 172], ...points as Array<[number, number]>])],
    });
    expect(kinds(value)).toContain(StateTransitionIssueKind.EntryInvalid);
  });

  test('captured SVG reports both wrong targets, shared routes and the offline arrow', () => {
    const issues = validateSvgAgainstBrief(DEVICE_STATE_SVG, { brief: DEVICE_STATE_BRIEF });
    const missing = issues.filter(issue => issue.kind === StateTransitionIssueKind.Missing);
    expect(missing).toHaveLength(2);
    expect(missing.map(issue => issue.description).join('\n')).toContain('暂停 --取消任务--> 空闲');
    expect(missing.map(issue => issue.description).join('\n')).toContain('运行 --运行异常--> 故障');
    expect(issues.some(issue => issue.kind === StateTransitionIssueKind.RouteShared
      && issue.description.includes('恢复指令') && issue.description.includes('任务完成'))).toBe(true);
    expect(issues.some(issue => issue.kind === StateTransitionIssueKind.RouteShared
      && issue.description.includes('任务完成') && issue.description.includes('维修完成'))).toBe(true);
    const entry = issues.filter(issue => issue.kind === StateTransitionIssueKind.EntryInvalid);
    expect(entry).toHaveLength(1);
    expect(entry[0].description).toContain('停机下线');
    expect(countFlowSemanticIssues(entry)).toBe(1);
  });
});
