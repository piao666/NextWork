/**
 * 泳道图「说明书 ↔ 成图」泳道归属核对（2026-11-27 会话 6b3aed25「采购申请审批流程」）。
 *
 * 现场：说明书写明「申请人泳道：「提交采购单」「修改采购单」」，首版出图开思考 150 秒超时、
 * 关思考回落 12 秒出图，把「修改采购单」画进了「部门主管」泳道（紧挨审批节点，驳回线最短）。
 * 原有几何校验只看压线 / 悬空 / 孤立，说明书覆盖核对（widgetBriefCoverage）又整体跳过泳道图，
 * 错图原样交付；用户追问时对话模型还把它编成「我主动做的版式妥协」。
 *
 * 这里只核对一件事：说明书明确写了「节点 X 在泳道 L」，图上 X 的节点框中心却落在另一条泳道里
 * → `node-wrong-lane`（severe）。
 *
 * 刻意取窄，拿不准就不报：
 *  - 只查图型是泳道图的说明书；
 *  - 只认几种明确的归属写法：「L泳道：「A」「B」」「L泳道：A、B」、「L泳道节点：」下的列表项、
 *    「[L] A」、以及泳道清单已知时的「L「A」」；同一节点被写进两条泳道就不核对它；
 *  - 泳道区域按「泳道名文字所在的大矩形」认（泳道名写在泳道外侧表头时按同一行 / 列找）；
 *    认不出、两条泳道认成同一块区域（如泳道只用分隔线画）时整张不核对；
 *  - 说明书节点名与图上节点框文字双向最佳匹配才算对上（「修改采购单」不会错配到「提交采购单」）。
 */

import { nodeNameScore, normalizeNodeName, parseBriefSkeleton } from './widgetBriefCoverage';

type Box = { x: number; y: number; w: number; h: number };

export type LaneAssignmentInput = {
  brief: string;
  /** 图标题（说明书没写「图型」时用来判断是不是泳道图）。 */
  title?: string;
  /** 图上带坐标的文字（泳道名从这里找）。 */
  texts: Array<{ x: number; y: number; content: string }>;
  /** 识别出的节点框与框内文字。 */
  nodes: Array<Box & { label: string }>;
  /** 不是节点框的矩形（泳道背景、表头、整图底板……）。 */
  rects: Box[];
};

export type LaneAssignmentIssue = {
  kind: 'node-wrong-lane';
  severe: boolean;
  description: string;
  briefHint: string;
};

const SWIMLANE_TYPE_RE = /泳道|swimlane/i;
const LINE_BREAK_RE = /\r?\n/;
const LIST_ITEM_RE = /^\s*(?:[-*•·]|\d+[.、)）])\s*/;
/** 「申请人泳道：…」「客户泳道节点（3个）：…」「1. 客户泳道：…」：泳道名 + 冒号后的内容。 */
const LANE_LINE_RE = /^(?:[-*•·]|\d+[.、)）])?\s*\[?([^\s[\]：:「」，,、]{1,12}?)\]?\s*泳道(?:节点|内)?\s*(?:[（(][^）)]*[）)])?\s*[:：]\s*(.*)$/;
/** 泳道名前缀其实是数量 / 方向（「四条泳道」「横向 7 条泳道」）：这一行是泳道清单。 */
const LANE_COUNT_PREFIX_RE = /条$|^(?:共|横向|纵向|全部|所有)|\d|^[一二三四五六七八九十两]+$/;
/** 「泳道：A、B、C」「四条泳道（从上到下）：A、B」「泳道（3条，从上到下）：A、B」。 */
const LANE_LIST_RE = /^(?:[-*•·]\s*)?(?:[^：:\n]{0,10}?)泳道(?:[（(][^）)]*[）)])?\s*[:：]\s*(.+)$/;
const BRACKET_RE = /\[([^\]]{1,12})\]\s*([^[\]→\n]+?)(?=\s*(?:→|->|$|[；;，,]))/g;
const LANE_QUOTED_RE = /([^\s「」→:：，,、;；()（）[\]-]{1,12})「([^」]+)」/g;
const QUOTED_RE = /「([^」]+)」/g;
/** 不是节点的词：空步骤、判定占位。 */
const NON_NODE_RE = /^(?:开始|结束|完成|终止|流程结束|流程终止|判定|判定菱形|菱形)$/;
/** 「判定：审核是否通过」「判定菱形：通过？」：冒号前是说明，冒号后才是节点名。 */
const DECISION_PREFIX_RE = /^(?:判定菱形|判定|判断)\s*[:：]\s*/;
const NODE_MAX_CHARS = 16;
/** 泳道区域至少是最大节点框面积的这么多倍（排除泳道名表头小框）。 */
const LANE_MIN_AREA_RATIO = 2;
/** 两条泳道区域相交超过较小者的这个比例，视为认成了同一块区域。 */
const LANE_OVERLAP_RATIO = 0.1;

/** 说明书是不是泳道图（按「图型」行判断，没写图型时看标题 + 说明书全文）。 */
export const isSwimlaneBrief = (brief: string, title?: string): boolean => {
  const typeLine = /图型\s*[:：]\s*([^\n]+)/.exec(brief)?.[1];
  return SWIMLANE_TYPE_RE.test(typeLine ?? `${title ?? ''}\n${brief}`);
};

const cleanName = (raw: string): string | null => {
  const name = raw
    .replace(/[（(][^）)]*[）)]/g, '')
    .split(/——|--|→|->/)[0]
    .replace(DECISION_PREFIX_RE, '')
    .replace(/[。；;，,：:]+$/, '')
    .trim();
  const key = normalizeNodeName(name);
  if (!key || NON_NODE_RE.test(key) || [...key].length > NODE_MAX_CHARS) return null;
  return name;
};

const splitNames = (value: string): string[] => {
  const quoted = [...value.matchAll(QUOTED_RE)].map(match => match[1]);
  const raw = quoted.length > 0 ? quoted : value.split(/——|--/)[0].split(/[、，,；;]/);
  return raw.map(cleanName).filter((name): name is string => name != null);
};

/**
 * 从说明书读出「节点 → 所属泳道」。返回的 Map 以规范化节点名为键；同一节点被写进两条泳道
 * 的不收（拿不准）。
 */
export const parseBriefLaneAssignments = (brief: string): {
  lanes: string[];
  assignments: Map<string, { name: string; lane: string }>;
} => {
  const lanes: string[] = [];
  const addLane = (lane: string) => {
    const trimmed = lane.trim();
    if (trimmed && !lanes.some(existing => normalizeNodeName(existing) === normalizeNodeName(trimmed))) lanes.push(trimmed);
  };
  const found = new Map<string, { name: string; lanes: Set<string> }>();
  const assign = (name: string, lane: string) => {
    const key = normalizeNodeName(name);
    const entry = found.get(key) ?? { name, lanes: new Set<string>() };
    entry.lanes.add(normalizeNodeName(lane));
    found.set(key, entry);
    addLane(lane);
  };
  const laneByKey = () => new Map(lanes.map(lane => [normalizeNodeName(lane), lane]));

  const lines = brief.split(LINE_BREAK_RE);
  // 第一遍：泳道清单 + 「L泳道：…」两种写法（含列表段落），先把泳道名收全。
  let section: string | null = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      section = null;
      continue;
    }
    if (/^(?:问题|图型|强调)\s*[:：]/.test(line)) continue;
    const laneLine = LANE_LINE_RE.exec(line);
    if (laneLine && !LANE_COUNT_PREFIX_RE.test(laneLine[1])) {
      const lane = laneLine[1];
      const rest = laneLine[2].trim();
      if (!rest) {
        section = lane;
        addLane(lane);
        continue;
      }
      section = null;
      if (/→|->/.test(rest)) continue;
      for (const name of splitNames(rest)) assign(name, lane);
      continue;
    }
    const laneList = LANE_LIST_RE.exec(line);
    if (laneList) {
      section = null;
      const value = laneList[1].replace(/[（(][^）)]*[）)]/g, '');
      for (const lane of value.split(/[、，,；;]/)) if (lane.trim() && [...lane.trim()].length <= 12) addLane(lane);
      continue;
    }
    if (section && LIST_ITEM_RE.test(line) && !/→|->/.test(line)) {
      const name = cleanName(line.replace(LIST_ITEM_RE, ''));
      if (name) assign(name, section);
      continue;
    }
    section = null;
  }
  // 第二遍：「[L] A」与「L「A」」，泳道名必须是已知泳道（「判定菱形「通过」」不算）。
  const known = laneByKey();
  for (const rawLine of lines) {
    for (const match of rawLine.matchAll(BRACKET_RE)) {
      const lane = known.get(normalizeNodeName(match[1])) ?? (known.size === 0 ? match[1] : undefined);
      const name = cleanName(match[2]);
      if (lane && name) assign(name, lane);
    }
    if (known.size === 0) continue;
    for (const match of rawLine.matchAll(LANE_QUOTED_RE)) {
      const lane = known.get(normalizeNodeName(match[1]));
      const name = cleanName(match[2]);
      if (lane && name) assign(name, lane);
    }
  }

  const finalKnown = laneByKey();
  const assignments = new Map<string, { name: string; lane: string }>();
  for (const [key, entry] of found) {
    if (entry.lanes.size !== 1) continue;
    const lane = finalKnown.get([...entry.lanes][0]);
    if (lane) assignments.set(key, { name: entry.name, lane });
  }
  return { lanes, assignments };
};

/**
 * 出图前的说明书门禁（2026-11-27 会话 6b3aed25 之后）：泳道图说明书必须把每个节点写进一条泳道。
 *
 * 归属是业务判断（「修改采购单」是申请人做的），只有对话模型看得到用户原话；留给出图模型时它按
 * 「连线短、不画回退线」的版式规则就近摆，关思考时尤其如此。本地回放的 18 份泳道图说明书里 6 份
 * 是「1. 客户 → 提交退货申请」这类叙述体，没有可读的归属，出图后的 node-wrong-lane 校验也核不了。
 *
 * 判据：连线里出现的节点（parseBriefSkeleton 认定为 `node` 的词）有没有写进某条泳道。泳道名
 * 本身（「客户 → 提交退货申请」里的「客户」）和「是 / 否」这类标签不算节点；连线里读不出节点
 * （改图说明书只写了要改什么）时不拦。
 */
export type LaneBriefGap = {
  /** 说明书里写出的泳道清单（可能为空：叙述体说明书常只在正文里提到角色）。 */
  lanes: string[];
  /** 连线里出现、却没写进任何泳道的节点（至少一个）。 */
  unassigned: string[];
  /** 说明书里一个节点的归属都读不出来（整份是叙述体）。 */
  noAssignments: boolean;
};

/** 读不出归属时最多点名几个节点（退回理由里举例用）。 */
const MAX_NAMED_GAPS = 6;

export const findLaneBriefGaps = (brief: string, title?: string): LaneBriefGap | null => {
  if (!isSwimlaneBrief(brief, title)) return null;
  const { lanes, assignments } = parseBriefLaneAssignments(brief);
  const laneKeys = new Set(lanes.map(normalizeNodeName));
  const assignedKeys = [...assignments.keys()];
  const isAssigned = (name: string): boolean => {
    const key = normalizeNodeName(name);
    if (assignments.has(key)) return true;
    // 连线里常写缩略名（「审批」↔「审批（金额判定）」、「通知发货」↔「通知商家发货」）。
    return assignedKeys.some(assigned => nodeNameScore(name, assignments.get(assigned)!.name) >= 0.8);
  };
  const unassigned: string[] = [];
  const seen = new Set<string>();
  for (const chain of parseBriefSkeleton(brief)) {
    for (const token of chain) {
      if (!token || token.role !== 'node') continue;
      if (laneKeys.has(token.key) || seen.has(token.key)) continue;
      seen.add(token.key);
      if (!isAssigned(token.name)) unassigned.push(token.name);
    }
  }
  // 连线里读不出节点（只写了「修正排版」这类改图要求、或「画泳道图」一句话）：没东西可判，不拦。
  if (unassigned.length === 0) return null;
  return { lanes, unassigned: unassigned.slice(0, MAX_NAMED_GAPS), noAssignments: assignments.size === 0 };
};

/** 门禁退回给对话模型的理由；说明书合格或不是泳道图时返回 null。 */
export const checkLaneBriefAssignments = (title: string | undefined, brief: string): string | null => {
  const gap = findLaneBriefGaps(brief, title);
  if (!gap) return null;
  const lanes = gap.lanes.length > 0 ? gap.lanes : ['申请人', '部门主管'];
  const example = [
    `泳道：${lanes.join('、')}`,
    ...lanes.slice(0, 2).map((lane, index) => `- ${lane}泳道：「${index === 0 ? '提交采购单' : '审批'}」…`),
  ].join('\n');
  const named = gap.unassigned.map(name => `「${name}」`).join('');
  return (gap.noAssignments
    ? `这张泳道图的说明书没有写明每个节点属于哪条泳道（如${named}）。`
    : `这张泳道图的说明书有节点没写进任何泳道：${named}。`)
    + '泳道归属要由你按「这一步是谁做的」来定，出图模型只照着画；不写的话它会为了连线短把节点放进别的角色的泳道。'
    + `请按固定格式重写说明书后重新调用 show_widget：先写一行泳道清单，再按泳道分组列出**全部**节点，每个节点只出现在一条泳道里：\n${example}\n`
    + '连线部分只引用上面列过的节点名。驳回后的修改、补充材料、重新提交，放在发起人的泳道。'
    + '这次退回不是用户反馈，不要向用户提起。';
};

const area = (box: Box): number => box.w * box.h;
const inBox = (x: number, y: number, box: Box, pad = 0): boolean =>
  x >= box.x - pad && x <= box.x + box.w + pad && y >= box.y - pad && y <= box.y + box.h + pad;
const intersect = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const sameBox = (a: Box, b: Box): boolean => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * 泳道名文字 → 泳道区域：包住它的最小「大矩形」；泳道名写在泳道外（左侧表头 / 上方表头）时，
 * 取同一行右侧 / 同一列下方最近的大矩形。认不出或并列返回 null。
 */
const resolveLaneBox = (anchor: { x: number; y: number }, rects: Box[]): Box | null => {
  const containing = rects.filter(rect => inBox(anchor.x, anchor.y, rect, 1)).sort((a, b) => area(a) - area(b));
  if (containing.length > 0) return containing[0];
  const gaps = rects
    .map(rect => {
      if (anchor.y >= rect.y && anchor.y <= rect.y + rect.h && anchor.x <= rect.x + 1) return { rect, gap: rect.x - anchor.x };
      if (anchor.x >= rect.x && anchor.x <= rect.x + rect.w && anchor.y <= rect.y + 1) return { rect, gap: rect.y - anchor.y };
      return null;
    })
    .filter((item): item is { rect: Box; gap: number } => item != null)
    .sort((a, b) => a.gap - b.gap);
  if (gaps.length === 0) return null;
  if (gaps.length > 1 && Math.abs(gaps[1].gap - gaps[0].gap) < 1 && !sameBox(gaps[0].rect, gaps[1].rect)) return null;
  return gaps[0].rect;
};

/** 说明书节点名 ↔ 图上节点框：双向最佳匹配才算对上。 */
const matchNodes = (
  names: Array<{ key: string; name: string }>,
  nodes: LaneAssignmentInput['nodes'],
): Map<string, number> => {
  const bestNodeOf = (name: string): number => {
    let best = -1;
    let bestScore = 0;
    let tie = false;
    nodes.forEach((node, index) => {
      const score = nodeNameScore(name, node.label);
      if (score > bestScore) {
        best = index;
        bestScore = score;
        tie = false;
      } else if (score > 0 && score === bestScore) {
        tie = true;
      }
    });
    return tie ? -1 : best;
  };
  const bestNameOf = (label: string): string | null => {
    let best: string | null = null;
    let bestScore = 0;
    for (const { key, name } of names) {
      const score = nodeNameScore(name, label);
      if (score > bestScore) {
        best = key;
        bestScore = score;
      } else if (score > 0 && score === bestScore) {
        best = null;
      }
    }
    return best;
  };
  const matched = new Map<string, number>();
  for (const { key, name } of names) {
    const index = bestNodeOf(name);
    if (index >= 0 && bestNameOf(nodes[index].label) === key) matched.set(key, index);
  }
  return matched;
};

/** 核对泳道图里每个节点是否画在说明书指定的泳道；不是泳道图 / 认不出泳道时返回空数组。 */
export const findLaneAssignmentIssues = (input: LaneAssignmentInput): LaneAssignmentIssue[] => {
  if (!isSwimlaneBrief(input.brief, input.title)) return [];
  const { lanes, assignments } = parseBriefLaneAssignments(input.brief);
  if (lanes.length < 2 || assignments.size < 2 || input.nodes.length < 2) return [];

  const maxNodeArea = Math.max(...input.nodes.map(area));
  const laneRects = input.rects.filter(rect => area(rect) >= maxNodeArea * LANE_MIN_AREA_RATIO);
  const labelTexts = input.texts.filter(text => !input.nodes.some(node => inBox(text.x, text.y, node)));
  const laneBoxes = new Map<string, Box>();
  for (const lane of lanes) {
    const key = normalizeNodeName(lane);
    const boxes = labelTexts
      .filter(text => normalizeNodeName(text.content) === key)
      .map(text => resolveLaneBox(text, laneRects));
    const box = boxes[0];
    if (!box || boxes.some(other => other == null || !sameBox(other, box))) continue;
    laneBoxes.set(lane, box);
  }
  if (laneBoxes.size < 2) return [];
  // 两条泳道认成同一块 / 大面积重叠的区域（泳道只用分隔线画、名字都落在整图底板里）：整张不核对。
  const resolved = [...laneBoxes.values()];
  for (let i = 0; i < resolved.length; i += 1) {
    for (let j = i + 1; j < resolved.length; j += 1) {
      if (intersect(resolved[i], resolved[j]) > Math.min(area(resolved[i]), area(resolved[j])) * LANE_OVERLAP_RATIO) return [];
    }
  }

  const names = [...assignments.entries()].map(([key, { name }]) => ({ key, name }));
  const matched = matchNodes(names, input.nodes);
  const issues: LaneAssignmentIssue[] = [];
  for (const [key, index] of matched) {
    const { name, lane: expected } = assignments.get(key)!;
    const expectedBox = laneBoxes.get(expected);
    if (!expectedBox) continue;
    const node = input.nodes[index];
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    const actualLanes = [...laneBoxes.entries()].filter(([, box]) => inBox(cx, cy, box));
    if (actualLanes.length !== 1) continue;
    const [actual, actualBox] = actualLanes[0];
    if (sameBox(actualBox, expectedBox)) continue;
    issues.push({
      kind: 'node-wrong-lane',
      severe: true,
      description: `说明书把「${name}」放在「${expected}」泳道，图上它的节点框（x=${node.x} y=${node.y}）画在了「${actual}」泳道里，`
        + `读图的人会以为这一步由「${actual}」负责。请把这个节点移到「${expected}」泳道`
        + `（该泳道 y=${expectedBox.y}–${expectedBox.y + expectedBox.h}、x=${expectedBox.x}–${expectedBox.x + expectedBox.w}，`
        + '按泳道图版式重新算它的坐标），连到它的线随之改走；不要为了缩短连线把节点放进别的角色的泳道。',
      briefHint: `「${name}」应画在「${expected}」泳道，图上被画进了「${actual}」泳道——说明书里保持它在「${expected}」泳道不变，`
        + '只要求出图按说明书的泳道归属重画，不要为了让连线变短改动节点所属泳道。',
    });
  }
  return issues;
};
