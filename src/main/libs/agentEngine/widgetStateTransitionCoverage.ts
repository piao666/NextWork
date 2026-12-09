/**
 * 状态图「说明书三元组 ↔ 成图」核对。
 *
 * 只在说明书明确声明状态机 / 状态图，且至少写出一条
 * `来源 --动作--> 目标` 或 `来源 → 目标：动作` 时启用。状态和动作由说明书本身推导，不维护业务词黑名单；
 * 拿不准时不报，避免把普通流程图或自然语言说明误判成状态机。
 */

type Point = [number, number];
type Box = { x: number; y: number; w: number; h: number };

export type StateTransitionNode = Box & { label: string };

export type StateTransitionText = {
  content: string;
  x: number;
  y: number;
  bbox: Box;
};

export type StateTransitionCoverageInput = {
  brief: string;
  title?: string;
  nodes: StateTransitionNode[];
  texts: StateTransitionText[];
  wires: Array<{ points: Point[]; arrow: boolean }>;
  hasCurvedWires: boolean;
};

export const StateTransitionIssueKind = {
  ActionAsNode: 'state-action-as-node',
  Missing: 'state-transition-missing',
  LabelMissing: 'state-transition-label-missing',
  RouteShared: 'state-transition-route-shared',
  EntryInvalid: 'state-transition-entry-invalid',
} as const;

export type StateTransitionCoverageIssue = {
  kind: typeof StateTransitionIssueKind[keyof typeof StateTransitionIssueKind];
  severe: boolean;
  description: string;
  briefHint?: string;
};

type Transition = {
  source: string;
  action: string;
  target: string;
  sourceKey: string;
  actionKey: string;
  targetKey: string;
};

type MatchedTransition = {
  transition: Transition;
  wireIndexes: number[];
};

const STATE_DIAGRAM_RE = /状态机|状态图|状态流转|state\s*(?:machine|diagram)/i;
const BULLET_RE = /^\s*(?:[-*•·]|\d+[.、)）])\s*/;
const TRANSITION_RE = /^(.+?)\s*--\s*(.+?)\s*-->\s*(.+?)$/;
const COLON_TRANSITION_RE = /^(.+?)\s*(?:→|->)\s*([^：:]+?)\s*[：:]\s*(.+?)$/;
const ATTACH_PAD_PX = 6;
const LABEL_MAX_DISTANCE_PX = 34;
const LABEL_DISTANCE_TIE_PX = 2;
const SHARED_SEGMENT_TOLERANCE_PX = 1;
const SHARED_SEGMENT_MIN_LENGTH_PX = 4;

const cleanToken = (value: string): string => value
  .trim()
  .replace(/^[`*_\s]+|[`*_\s]+$/g, '')
  .replace(/^[「『“"']+|[」』”"'。；;，,]+$/g, '')
  .trim();

const normalizeName = (value: string): string => cleanToken(value)
  .toLocaleLowerCase()
  .replace(/&amp;/gi, '&')
  .replace(/[\s`*_「」『』“”"'：:；;，,。！？!?（）()\[\]{}《》<>]/g, '');

const parseTransitions = (brief: string): Transition[] => {
  const seen = new Set<string>();
  const transitions: Transition[] = [];
  for (const rawLine of brief.split(/\r?\n/)) {
    const line = rawLine.replace(BULLET_RE, '').trim();
    const match = TRANSITION_RE.exec(line);
    const colonMatch = match ? null : COLON_TRANSITION_RE.exec(line);
    const parts = match ? [match[1], match[2], match[3]]
      : colonMatch ? [colonMatch[1], colonMatch[3], colonMatch[2]] : null;
    if (!parts) continue;
    const [source, action, target] = parts.map(cleanToken);
    const sourceKey = normalizeName(source);
    const actionKey = normalizeName(action);
    const targetKey = normalizeName(target);
    if (!sourceKey || !actionKey || !targetKey) continue;
    const key = `${sourceKey}\u0000${actionKey}\u0000${targetKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transitions.push({ source, action, target, sourceKey, actionKey, targetKey });
  }
  return transitions;
};

const pointInBox = ([px, py]: Point, box: Box, pad = 0): boolean =>
  px >= box.x - pad && px <= box.x + box.w + pad
  && py >= box.y - pad && py <= box.y + box.h + pad;

const nodeIndexAt = (point: Point, nodes: StateTransitionNode[]): number => {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  nodes.forEach((node, index) => {
    if (!pointInBox(point, node, ATTACH_PAD_PX)) return;
    const distance = Math.hypot(point[0] - (node.x + node.w / 2), point[1] - (node.y + node.h / 2));
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
};

const pointToSegmentDistance = ([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
};

const pointToWireDistance = (point: Point, points: Point[]): number => {
  let distance = Number.POSITIVE_INFINITY;
  for (let index = 1; index < points.length; index += 1) {
    distance = Math.min(distance, pointToSegmentDistance(point, points[index - 1], points[index]));
  }
  return distance;
};

const wireHasDirection = (
  wire: StateTransitionCoverageInput['wires'][number],
  sourceKey: string,
  targetKey: string,
  nodes: StateTransitionNode[],
): boolean => {
  if (!wire.arrow || wire.points.length < 2) return false;
  const sourceIndex = nodeIndexAt(wire.points[0], nodes);
  const targetIndex = nodeIndexAt(wire.points[wire.points.length - 1], nodes);
  return sourceIndex >= 0 && targetIndex >= 0
    && normalizeName(nodes[sourceIndex].label) === sourceKey
    && normalizeName(nodes[targetIndex].label) === targetKey;
};

// Check the final non-zero segment against every nearby box side. A tangent at
// a corner is not an incoming arrow, even though its endpoint touches the bbox.
const wireEntersTarget = (points: Point[], nodes: StateTransitionNode[]): boolean => {
  const end = points[points.length - 1];
  const target = nodes[nodeIndexAt(end, nodes)];
  if (!target) return false;
  const previous = points.slice(0, -1).reverse().find(point =>
    Math.hypot(end[0] - point[0], end[1] - point[1]) > 0.01);
  if (!previous) return false;
  const length = Math.hypot(end[0] - previous[0], end[1] - previous[1]);
  const dx = (end[0] - previous[0]) / length;
  const dy = (end[1] - previous[1]) / length;
  return !(Math.abs(end[0] - target.x) <= ATTACH_PAD_PX && dx <= 0.01)
    && !(Math.abs(end[0] - target.x - target.w) <= ATTACH_PAD_PX && dx >= -0.01)
    && !(Math.abs(end[1] - target.y) <= ATTACH_PAD_PX && dy <= 0.01)
    && !(Math.abs(end[1] - target.y - target.h) <= ATTACH_PAD_PX && dy >= -0.01);
};

const textIsInsideNode = (text: StateTransitionText, nodes: StateTransitionNode[]): boolean => {
  const center: Point = [text.bbox.x + text.bbox.w / 2, text.bbox.y + text.bbox.h / 2];
  return nodes.some(node => pointInBox(center, node, 1));
};

const hasLabelOnMatchedWire = (
  actionKey: string,
  wireIndexes: number[],
  input: StateTransitionCoverageInput,
): boolean => input.texts.some(text => {
  if (normalizeName(text.content) !== actionKey || textIsInsideNode(text, input.nodes)) return false;
  const center: Point = [text.bbox.x + text.bbox.w / 2, text.bbox.y + text.bbox.h / 2];
  const distances = input.wires.map(wire => pointToWireDistance(center, wire.points));
  const matchedDistance = Math.min(...wireIndexes.map(index => distances[index]));
  const nearestDistance = Math.min(...distances);
  return matchedDistance <= LABEL_MAX_DISTANCE_PX
    && matchedDistance <= nearestDistance + LABEL_DISTANCE_TIE_PX;
});

const collinearOverlapLength = (a1: Point, a2: Point, b1: Point, b2: Point): number => {
  const aVertical = Math.abs(a1[0] - a2[0]) <= SHARED_SEGMENT_TOLERANCE_PX;
  const bVertical = Math.abs(b1[0] - b2[0]) <= SHARED_SEGMENT_TOLERANCE_PX;
  if (aVertical && bVertical && Math.abs(a1[0] - b1[0]) <= SHARED_SEGMENT_TOLERANCE_PX) {
    return Math.max(0, Math.min(Math.max(a1[1], a2[1]), Math.max(b1[1], b2[1]))
      - Math.max(Math.min(a1[1], a2[1]), Math.min(b1[1], b2[1])));
  }
  const aHorizontal = Math.abs(a1[1] - a2[1]) <= SHARED_SEGMENT_TOLERANCE_PX;
  const bHorizontal = Math.abs(b1[1] - b2[1]) <= SHARED_SEGMENT_TOLERANCE_PX;
  if (aHorizontal && bHorizontal && Math.abs(a1[1] - b1[1]) <= SHARED_SEGMENT_TOLERANCE_PX) {
    return Math.max(0, Math.min(Math.max(a1[0], a2[0]), Math.max(b1[0], b2[0]))
      - Math.max(Math.min(a1[0], a2[0]), Math.min(b1[0], b2[0])));
  }
  return 0;
};

const wiresShareSegment = (first: Point[], second: Point[]): boolean => {
  for (let i = 1; i < first.length; i += 1) {
    for (let j = 1; j < second.length; j += 1) {
      if (collinearOverlapLength(first[i - 1], first[i], second[j - 1], second[j])
        > SHARED_SEGMENT_MIN_LENGTH_PX) return true;
    }
  }
  return false;
};

export const findStateTransitionCoverageIssues = (
  input: StateTransitionCoverageInput,
): StateTransitionCoverageIssue[] => {
  if (!STATE_DIAGRAM_RE.test(`${input.title ?? ''}\n${input.brief}`)) return [];
  const transitions = parseTransitions(input.brief);
  if (transitions.length === 0 || input.hasCurvedWires) return [];

  const issues: StateTransitionCoverageIssue[] = [];
  const stateKeys = new Set(transitions.flatMap(transition => [transition.sourceKey, transition.targetKey]));
  const actionNames = new Map<string, string>();
  transitions.forEach(transition => actionNames.set(transition.actionKey, transition.action));

  for (const [actionKey, action] of actionNames) {
    if (stateKeys.has(actionKey)) continue;
    if (!input.nodes.some(node => normalizeName(node.label) === actionKey)) continue;
    issues.push({
      kind: StateTransitionIssueKind.ActionAsNode,
      severe: true,
      description: `状态图把转移动作「${action}」画成了状态节点；动作只能写在转移线上。`,
      briefHint: `删除动作节点「${action}」，把「${action}」写回说明书指定的来源状态 → 目标状态连线上。`,
    });
  }

  const matched: MatchedTransition[] = transitions.map(transition => ({
    transition,
    wireIndexes: input.wires
      .map((wire, index) => (wireHasDirection(wire, transition.sourceKey, transition.targetKey, input.nodes) ? index : -1))
      .filter(index => index >= 0),
  }));

  for (const item of matched) {
    const { transition, wireIndexes } = item;
    if (wireIndexes.length === 0) {
      issues.push({
        kind: StateTransitionIssueKind.Missing,
        severe: true,
        description: `说明书要求「${transition.source} --${transition.action}--> ${transition.target}」，图中没有这条同方向转移，或箭头连到了别的状态。`,
        briefHint: `严格按「${transition.source} --${transition.action}--> ${transition.target}」重画独立箭头，不要为了排版改目标。`,
      });
      continue;
    }
    if (wireIndexes.some(index => !wireEntersTarget(input.wires[index].points, input.nodes))) {
      issues.push({
        kind: StateTransitionIssueKind.EntryInvalid,
        severe: true,
        description: `转移「${transition.action}」的箭头沿目标「${transition.target}」框边滑行或朝外，未从框外指入节点。`,
        briefHint: `为「${transition.source} → ${transition.target}」重排最后一段，从框外接入目标边的非拐角位置；底边接入向上、顶边向下、左边向右、右边向左，不要只反转箭头图标。`,
      });
    }
    if (!hasLabelOnMatchedWire(transition.actionKey, wireIndexes, input)) {
      issues.push({
        kind: StateTransitionIssueKind.LabelMissing,
        severe: true,
        description: `转移「${transition.source} → ${transition.target}」缺少贴在该箭头上的动作标签「${transition.action}」，或标签挂在了别的线上。`,
        briefHint: `把动作「${transition.action}」贴到「${transition.source} → ${transition.target}」这条独立转移线上，不能写进节点或放到其它边旁。`,
      });
    }
  }

  const reportedPairs = new Set<string>();
  for (let i = 0; i < matched.length; i += 1) {
    if (matched[i].wireIndexes.length === 0) continue;
    for (let j = i + 1; j < matched.length; j += 1) {
      if (matched[j].wireIndexes.length === 0) continue;
      const sharedWire = matched[i].wireIndexes.some(index => matched[j].wireIndexes.includes(index));
      const sharedSegment = matched[i].wireIndexes.some(first => matched[j].wireIndexes.some(second =>
        first !== second && wiresShareSegment(input.wires[first].points, input.wires[second].points)));
      if (!sharedWire && !sharedSegment) continue;
      const pairKey = `${i}:${j}`;
      if (reportedPairs.has(pairKey)) continue;
      reportedPairs.add(pairKey);
      const first = matched[i].transition;
      const second = matched[j].transition;
      issues.push({
        kind: StateTransitionIssueKind.RouteShared,
        severe: true,
        description: `两条状态转移「${first.action}」和「${second.action}」共用了线段或同一根箭头，来源与目标无法独立辨认。`,
        briefHint: `把「${first.source} --${first.action}--> ${first.target}」和「${second.source} --${second.action}--> ${second.target}」分别画成独立箭头，禁止共用回退总线或中途汇线。`,
      });
    }
  }

  return issues;
};
