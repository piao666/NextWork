/**
 * 流程图「说明书 ↔ 成图」核对（2026-11-26 会话 5c1b705d「依次讲解登录 / 支付 / 退款」）。
 *
 * 现场：几何重驱后的登录图漏画了「提示账号异常」「锁定账号」，留下一个没有文字的空框；
 * 「正确」出边连到了「记录失败次数」，「生成登录凭证」没有任何入边。支付图「发起支付」
 * 三条出边全部没连上（一根指向空白、一根从半空起笔、一根从「取消订单」连到「通知发货」）。
 * 原有几何校验只看「压线 / 穿框 / 悬空」，不知道说明书要画什么，两张图 severe 只剩 1 和 4，
 * 「新版更差退回旧版」按 severe 条数比较判为变好，错图原样交付。
 *
 * 这里按说明书骨架核对两件事：
 *  - `node-missing`：说明书骨架里的节点在图上找不到对应文字；
 *  - `brief-edge-missing`：说明书写了「A → B」（含「A → 是 → B」），图上 A 与 B 两个节点框
 *    之间没有任何连线相通（允许中间经过一个说明书没写的节点，如出图模型补画的判定菱形）。
 *
 * 刻意取窄，拿不准就不报：
 *  - 只查图型是「流程图」的说明书（泳道 / 时序 / 架构 / 分层 / 并行流程不查：节点名常是泳道名、
 *    职责描述，与图上文字对不上）；
 *  - 只解析带箭头（→ / ->）的骨架行；「开始 / 结束 / 完成」这类空步骤、过长的描述、带「回退」的
 *    说明不当节点；链条中间的词从没当过任何一行的首尾时，按连线标签 / 可选节点处理（见 TokenRole）；
 *  - 名称按最长公共子序列模糊匹配（出图模型常把「通知商家发货」缩成「通知发货」）；
 *  - 连线核对只在两端都对上了图上的节点框时才做，图里有曲线连线（读不出走向）时整张不核对。
 */

type Point = [number, number];
type Box = { x: number; y: number; w: number; h: number };

export type BriefCoverageNode = Box & {
  /** 节点框里全部文字按行拼接（多行节点「取消订单 / 释放库存」→「取消订单释放库存」）。 */
  label: string;
};

export type BriefCoverageInput = {
  brief: string;
  /** 图标题（说明书没写「图型」时用来判断是不是流程图）。 */
  title?: string;
  /** 图上全部文字内容。 */
  texts: string[];
  /** 识别出的节点框。 */
  nodes: BriefCoverageNode[];
  /** 全部直线段连线（带不带箭头都算，用于跟随汇流 / 分叉）。 */
  wires: Array<{ points: Point[]; arrow: boolean }>;
  /** 图里有读不出走向的曲线连线：不核对连线。 */
  hasCurvedWires: boolean;
};

export type BriefCoverageIssue = {
  kind: 'node-missing' | 'brief-edge-missing';
  severe: boolean;
  description: string;
};

/** 不当节点的空步骤（设计规范要求不画）。 */
const TERMINAL_TOKEN_RE = /^(?:开始|结束|完成|终止|流程结束|end|start|done)$/i;
/**
 * 链条中间、从没当过首尾的词：不超过 LABEL_MAX_CHARS 一定是连线标签（「正常」「通过」）；
 * 不超过 CONDITION_LABEL_MAX_CHARS 且是条件说法（「不通过」「达到上限」）也是标签。
 */
const LABEL_MAX_CHARS = 2;
const CONDITION_LABEL_MAX_CHARS = 4;
/** 超过这个长度的是描述性文字，不当节点名。 */
const NODE_MAX_CHARS = 16;
/** 名称相似度阈值：最长公共子序列 / 较长者长度。 */
const NAME_MATCH_RATIO = 0.6;
/** 较短者整个是较长者的子序列、且至少这么长，也算对上（「取消订单」↔「取消订单释放库存」）。 */
const NAME_SUBSEQUENCE_MIN_CHARS = 4;
/** 连线首尾落在节点框外扩这么多以内，视为连到了它。 */
const ATTACH_PAD_PX = 6;
/** 一段线的起点落在另一段线上这么近以内，视为从它分叉 / 接续。 */
const JUNCTION_PAD_PX = 3;

const FLOW_TYPE_RE = /流程图|flowchart|flow chart/i;
const NON_FLOW_TYPE_RE = /泳道|时序|架构|分层|并行|状态机|示意|计算|机制|原理|swimlane|sequence|architecture/i;
/** 主流程最后的成功收尾（「跳转首页」「完成订单」）：漏画只提示，不打回重画。 */
const SUCCESS_TAIL_RE = /完成|结束|首页|成功/;
const LINE_BREAK_RE = /\r?\n/;
const REPAIR_SECTION_RE = /^排版问题|^#?\s*上一版的几何问题/;
const BULLET_RE = /^\s*(?:[-*•·]|\d+[.、)）])\s*/;
const ARROW_SPLIT_RE = /\s*(?:→|->|⟶|⇒)\s*/;
const SKIP_LINE_RE = /^(?:修改上一张图|用户明确不满|用户要求|问题|图型|强调|排版|布局|说明|注)[^\n]*[:：]/;
const NUMBERED_NODE_RE = /^节点\s*\d+[^：:]*[：:]\s*(.+)$/;
const BARE_NUMBERED_NODE_RE = /^节点\s*\d+$/;
const BACK_EDGE_NOTE_RE = /回退|返回线/;
/** 判定结果 / 分支条件的说法（「格式正确」「网关异常」「未收到回调」）：多半写成连线标签，不一定是节点。 */
const CONDITION_TOKEN_RE = /(?:正确|错误|成功|失败|通过|异常|正常|不足|充足|超时|符合|不符|上限|是|否)$|^(?:未|不|非|无)|[/／]/;
/** 「返回输入」「返回"输入账号密码"」：回退线说明，出图模型可能画成节点也可能只画一根线。 */
const BACK_TARGET_TOKEN_RE = /^返回/;
/** 描述几何 / 版式的词，不是节点名（说明书违规写了排版细节时会混进来）。 */
const GEOMETRY_WORD_RE = /^(?:矩形|圆角矩形|菱形|顶部|底部|左侧|右侧|上方|下方|连线|竖线|横线|折线|箭头|两者|路径|节点[A-Za-z])$/;
/** 说明书写了坐标（「Q (180, 142) → MatMul 左边 (240, 148)」）的行是排版指令，不是骨架。 */
const COORDINATE_LINE_RE = /\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)|\b[xy]\s*=\s*\d/;
/** 步骤编号前缀：「3. 库存锁定」「步骤4库存不足」。 */
const STEP_PREFIX_RE = /^(?:步骤\s*\d+\s*|\d+\s*[.、)）]\s*)/;
/** 只有「是 / 否」的词（「是 / 否」「Y/N」）：分支标签，不是节点。 */
const YES_NO_ONLY_RE = /^(?:是|否|y|n|yes|no)(?:[/／|](?:是|否|y|n|yes|no))*$/i;
/** 「判定：格式正确？」「判断：…」：冒号前是说明，冒号后才是节点名。 */
const DECISION_PREFIX_RE = /^(?:判定|判断|决策|分支\s*\d*|出边)$/;
/**
 * 「Q 和 K」「Softmax 输出和 V」：一个词里列了两个节点，对不上单个节点框，不核对。只认连词两侧
 * 带空格或是字母数字的写法：「填写退款原因和凭证」是一个节点名。
 */
const CONJUNCTION_RE = /\s(?:和|与|及)|(?:和|与|及)\s|[A-Za-z\d](?:和|与|及)[A-Za-z\d]/;
/** 「判定「继续支付？」」「回退到「选择支付方式」」：引号里才是节点名。 */
const QUOTED_NAME_RE = /[「『"“]([^」』"”]+)[」』"”]/;
/** 「输出节点 headᵢ」：「…节点」是说明，后面才是名字。 */
const NODE_WORD_PREFIX_RE = /^\S*节点\s+/;
/** 子项缩进：「   - 格式错误 → 提示格式错误」是上一行节点的一条分支，行首是条件。 */
const INDENTED_BRANCH_RE = /^\s+(?:[-*•·]|\d+[.、)）])/;

/** 说明书是不是普通流程图（按「图型」行判断，没写图型时看标题 + 说明书全文）。 */
export const isPlainFlowBrief = (brief: string, title?: string): boolean => {
  const typeLine = /图型\s*[:：]\s*([^\n]+)/.exec(brief)?.[1];
  const scope = typeLine ?? `${title ?? ''}\n${brief}`;
  return FLOW_TYPE_RE.test(scope) && !NON_FLOW_TYPE_RE.test(scope);
};

/** 比较用的规范化：去括注、标点、空白、问号。 */
export const normalizeNodeName = (raw: string): string => raw
  .normalize('NFKC')
  .replace(/[（(][^）)]*[）)]/g, '')
  .replace(/[\s"'“”‘’「」『』《》【】[\]?？!！。，,、;；:：·•*`_~]/g, '')
  .toLowerCase();

const charLength = (value: string): number => [...value].length;

const lcsLength = (a: string, b: string): number => {
  const ac = [...a];
  const bc = [...b];
  const row = new Array<number>(bc.length + 1).fill(0);
  for (let i = 1; i <= ac.length; i += 1) {
    let diag = 0;
    for (let j = 1; j <= bc.length; j += 1) {
      const saved = row[j];
      row[j] = ac[i - 1] === bc[j - 1] ? diag + 1 : Math.max(row[j], row[j - 1]);
      diag = saved;
    }
  }
  return row[bc.length];
};

/** 两个名称的相似度（0–1）；对不上返回 0。 */
export const nodeNameScore = (briefName: string, drawn: string): number => {
  const a = normalizeNodeName(briefName);
  const b = normalizeNodeName(drawn);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const common = lcsLength(a, b);
  const ratio = common / Math.max(charLength(a), charLength(b));
  if (ratio >= NAME_MATCH_RATIO) return ratio;
  const shorter = Math.min(charLength(a), charLength(b));
  if (shorter >= NAME_SUBSEQUENCE_MIN_CHARS && common === shorter) return NAME_MATCH_RATIO;
  return 0;
};

/**
 * 骨架里一个词的角色：
 *  - `node`：一定是节点（某一行的首 / 尾，或在别的行当过首 / 尾）；
 *  - `label`：链条中间的短词（≤ 4 字）且从没当过首尾 —— 连线标签（「正常」「达到上限」）；
 *  - `maybe`：链条中间、较长、从没当过首尾（「不符合条件」可能是标签，「生成支付单」可能是节点）：
 *    图上对得上节点框才算节点，否则当标签；对不上也不报漏画。
 */
type TokenRole = 'node' | 'label' | 'maybe';
type SkeletonToken = { name: string; key: string; role: TokenRole };
/** null = 空步骤（开始 / 结束）或读不出的词，链条在这里断开。 */
export type BriefChain = Array<SkeletonToken | null>;

const cleanToken = (raw: string, position: 'first' | 'other'): string | null => {
  let token = raw.trim();
  const quoted = QUOTED_NAME_RE.exec(token);
  if (quoted) token = quoted[1];
  token = token.replace(NODE_WORD_PREFIX_RE, '').replace(STEP_PREFIX_RE, '');
  // 「节点3（判定菱形）：通过？」：编号前缀后面才是名称。
  const numbered = NUMBERED_NODE_RE.exec(token);
  if (numbered) {
    token = numbered[1];
  } else if (/[：:]/.test(token)) {
    // 行首的「主链：A」取冒号后；其余位置的「格式错误：格式不符」冒号后是连线标签；
    // 「判定：格式正确？」不论在哪都取冒号后。
    const [before, ...after] = token.split(/[：:]/);
    token = position === 'first' || DECISION_PREFIX_RE.test(before.trim()) ? after.join('：') : before;
  }
  token = token.replace(/[（(][^）)]*[）)]/g, '').replace(STEP_PREFIX_RE, '').replace(/[。；;，,]+$/, '').trim();
  if (!token || BARE_NUMBERED_NODE_RE.test(token) || GEOMETRY_WORD_RE.test(token)) return null;
  if (CONJUNCTION_RE.test(token)) return null;
  if (BACK_EDGE_NOTE_RE.test(token) && charLength(token) <= 6) return null;
  const key = normalizeNodeName(token);
  if (!key || TERMINAL_TOKEN_RE.test(key) || charLength(key) > NODE_MAX_CHARS) return null;
  return token;
};

/** 从说明书里读出骨架链条（每条带箭头的行一条）。 */
export const parseBriefSkeleton = (brief: string): BriefChain[] => {
  const raw: Array<{ tokens: Array<string | null>; branch: boolean }> = [];
  let inRepairSection = false;
  for (const rawLine of brief.split(LINE_BREAK_RE)) {
    const line = rawLine.trim();
    if (REPAIR_SECTION_RE.test(line)) inRepairSection = true;
    if (inRepairSection || !ARROW_SPLIT_RE.test(line) || SKIP_LINE_RE.test(line) || COORDINATE_LINE_RE.test(line)) continue;
    // 括注里的箭头（「系统审核（判定 → 是/否 → 下一步）」）不是骨架连线：先去掉括注再切。
    // 分号分开的是几句话（「出边「否」→ 提示账号受限；出边「是」→ 生成登录凭证」），各算一条链。
    const clauses = line.replace(BULLET_RE, '').replace(/[（(][^）)]*[）)]/g, '').split(/[；;]/);
    clauses.forEach((clause, clauseIndex) => {
      const parts = clause.split(ARROW_SPLIT_RE);
      if (parts.length < 2) return;
      raw.push({
        tokens: parts.map((part, index) => cleanToken(part, index === 0 ? 'first' : 'other')),
        // 分号后的句子同样是上一个节点的分支：行首是条件。
        branch: clauseIndex > 0 || INDENTED_BRANCH_RE.test(rawLine),
      });
    });
  }
  // 当过「确定的」首尾才算一定是节点：缩进分支行的行首是条件，不算。链尾（流程走到它为止）
  // 一定是节点，哪怕名字像条件（「提示账号异常」「支付失败」）。空步骤（开始 / 结束）两侧的词
  // 也算首尾：「开始 → 输入账号密码 → …」里「输入账号密码」是链头。
  const isMiddle = (tokens: Array<string | null>, index: number): boolean =>
    index > 0 && index < tokens.length - 1 && tokens[index - 1] != null && tokens[index + 1] != null;
  const endpoints = new Set<string>();
  const chainEnds = new Set<string>();
  for (const { tokens, branch } of raw) {
    tokens.forEach((token, index) => {
      if (!token || isMiddle(tokens, index)) return;
      const isHead = index === 0 || tokens[index - 1] == null;
      if (!isHead) chainEnds.add(normalizeNodeName(token));
      if (!(branch && index === 0)) endpoints.add(normalizeNodeName(token));
    });
  }
  return raw.map(({ tokens, branch }) => tokens.map((token, index): SkeletonToken | null => {
    if (!token) return null;
    const key = normalizeNodeName(token);
    const leadingCondition = branch && index === 0;
    // 「是 / 否」不论在哪都是分支标签（不截断链条：「格式正确？→ 否 → 提示格式错误」）。
    if (YES_NO_ONLY_RE.test(key)) return { name: token, key, role: 'label' };
    let role: TokenRole = 'node';
    // 链中间 / 分支行首、从没当过首尾的词：短词和短的条件说法是连线标签（「正常」「达到上限」），
    // 其余可能是标签也可能是节点（「提示失败」），交给图上节点框决定。
    if ((isMiddle(tokens, index) || leadingCondition) && !endpoints.has(key)) {
      const length = charLength(key);
      const isLabel = length <= LABEL_MAX_CHARS
        || (length <= CONDITION_LABEL_MAX_CHARS && CONDITION_TOKEN_RE.test(key));
      role = isLabel ? 'label' : 'maybe';
    }
    // 条件说法、回退说明：图上对得上节点框才算节点，对不上不报漏画。判定问句（带问号）是菱形节点。
    const question = /[?？]/.test(token);
    if (role === 'node' && BACK_TARGET_TOKEN_RE.test(key)) role = 'maybe';
    if (role === 'node' && !question && CONDITION_TOKEN_RE.test(key) && !chainEnds.has(key)) role = 'maybe';
    return { name: token, key, role };
  }));
};

const pointInBox = ([px, py]: Point, box: Box, pad: number): boolean =>
  px >= box.x - pad && px <= box.x + box.w + pad && py >= box.y - pad && py <= box.y + box.h + pad;

const distanceToSegment = ([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
};

const touchesWire = (point: Point, wire: Point[]): boolean =>
  wire.slice(1).some((p, k) => distanceToSegment(point, wire[k], p) <= JUNCTION_PAD_PX);

/**
 * 哪些节点框之间有连线相通。连线按「任一端点落在另一根线上」连成一组（汇流横线、分叉、
 * 折线拆成几段写都算一组），同一组线碰到的节点框两两相通。不看箭头方向（模型常把线从终点
 * 画回起点），只看「两个框之间有没有线」。
 */
const buildReach = (nodes: BriefCoverageNode[], wires: Point[][]): Array<Set<number>> => {
  const parent = wires.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const ends = (wire: Point[]): Point[] => [wire[0], wire[wire.length - 1]];
  for (let i = 0; i < wires.length; i += 1) {
    for (let j = i + 1; j < wires.length; j += 1) {
      const joined = ends(wires[i]).some(point => touchesWire(point, wires[j]))
        || ends(wires[j]).some(point => touchesWire(point, wires[i]));
      if (joined) parent[find(i)] = find(j);
    }
  }
  const nodesByGroup = new Map<number, Set<number>>();
  wires.forEach((wire, index) => {
    const group = find(index);
    const touched = nodesByGroup.get(group) ?? new Set<number>();
    nodes.forEach((node, k) => {
      if (ends(wire).some(point => pointInBox(point, node, ATTACH_PAD_PX))) touched.add(k);
    });
    nodesByGroup.set(group, touched);
  });
  const reach = nodes.map(() => new Set<number>());
  for (const touched of nodesByGroup.values()) {
    for (const a of touched) for (const b of touched) if (a !== b) reach[a].add(b);
  }
  return reach;
};

/** 说明书节点名 → 图上节点框下标（最佳匹配；并列或对不上返回 -1）。 */
const matchNode = (name: string, nodes: BriefCoverageNode[]): number => {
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

/** 核对流程图说明书骨架与成图；不是流程图 / 读不出骨架时返回空数组。 */
export const findBriefCoverageIssues = (input: BriefCoverageInput): BriefCoverageIssue[] => {
  if (!isPlainFlowBrief(input.brief, input.title)) return [];
  const chains = parseBriefSkeleton(input.brief);
  const drawnTexts = [...input.texts, ...input.nodes.map(node => node.label)].filter(Boolean);
  const required = new Map<string, string>();
  for (const chain of chains) {
    for (const token of chain) if (token?.role === 'node') required.set(token.key, token.name);
  }
  if (required.size < 3) return [];
  // 图上一个字都没有：不是「换了说法」，是节点整块没画（2026-12-02 诊断包 832d2314：改图时出图
  // 模型只交回了连线，下面「大半对不上不报」会把它当成换说法放过，整图报 0 个问题）。
  if (drawnTexts.length === 0) {
    const names = [...required.values()];
    return [{
      kind: 'node-missing',
      severe: true,
      description: `图上没有任何文字：说明书里的 ${names.length} 个节点（${names.slice(0, 6).map(name => `「${name}」`).join('')}${names.length > 6 ? '等' : ''}）`
        + '一个都没有画出来，只剩连线。请按说明书画出全部节点框并在框内写上节点名，输出完整代码。',
    }];
  }
  const nodeBoxOf = new Map<string, number>();
  const resolveNode = (token: SkeletonToken): number => {
    if (!nodeBoxOf.has(token.key)) nodeBoxOf.set(token.key, matchNode(token.name, input.nodes));
    return nodeBoxOf.get(token.key)!;
  };
  // 「maybe」词对得上节点框才算节点；「label」词与某个节点框的文字完全一致时也算（主链写成一行
  // 「1. 用户下单 → 2. 创建订单 → …」时，中间的短节点名也会被当成标签）。其余按标签处理，
  // 链条从它两侧接起来。
  const isNode = (token: SkeletonToken): boolean => {
    if (token.role === 'node') return true;
    const index = resolveNode(token);
    if (index < 0) return false;
    return token.role === 'maybe' || nodeNameScore(token.name, input.nodes[index].label) === 1;
  };

  const issues: BriefCoverageIssue[] = [];
  const missing = [...required.entries()]
    .filter(([, name]) => !drawnTexts.some(text => nodeNameScore(name, text) > 0));
  // 大半对不上多半是出图模型换了说法（英文图、全部改写），不是漏画：不报。
  if (missing.length * 2 > required.size) return [];
  // 链尾的成功收尾（「跳转首页」「完成订单」）漏画不影响读懂流程（历史回放里多是出图模型把
  // 「登录成功 → 跳转首页」合成一个节点），只提示、不打回重画。
  const chainTails = new Set(chains.map(chain => {
    const tokens = chain.filter((token): token is SkeletonToken => token != null);
    return tokens[tokens.length - 1]?.key;
  }).filter(Boolean));
  for (const [key, name] of missing) {
    issues.push({
      kind: 'node-missing',
      severe: !(chainTails.has(key) && SUCCESS_TAIL_RE.test(key)),
      description: `说明书里的节点「${name}」没有画出来（图上找不到这段文字，可能画成了空框或整个漏掉）。`
        + '请补上这个节点框（框内写上节点名）以及说明书里它的连线。',
    });
  }

  if (input.hasCurvedWires || input.nodes.length < 3) return issues;
  if (input.wires.filter(wire => wire.arrow).length < 2) return issues;
  const wires = input.wires.map(wire => wire.points).filter(points => points.length >= 2);

  const edges: Array<[SkeletonToken, SkeletonToken]> = [];
  for (const chain of chains) {
    let previous: SkeletonToken | null = null;
    for (const token of chain) {
      if (!token) {
        previous = null;
        continue;
      }
      if (!isNode(token)) continue;
      if (previous && previous.key !== token.key) edges.push([previous, token]);
      previous = token;
    }
  }
  const reach = buildReach(input.nodes, wires);
  const mappedIndexes = new Set(edges.flat().map(resolveNode).filter(index => index >= 0));
  const connected = (from: number, to: number): boolean => {
    if (reach[from].has(to) || reach[to].has(from)) return true;
    // 允许经过一个说明书没写的节点（出图模型常补画「库存充足？」这类判定菱形）。
    for (const via of reach[from]) {
      if (!mappedIndexes.has(via) && reach[via].has(to)) return true;
    }
    return false;
  };
  const reported = new Set<string>();
  for (const [from, to] of edges) {
    const a = resolveNode(from);
    const b = resolveNode(to);
    if (a < 0 || b < 0 || a === b || connected(a, b)) continue;
    const key = `${a}->${b}`;
    if (reported.has(key)) continue;
    reported.add(key);
    // 回退线（「→ 返回选择支付方式」）漏画不影响主流程可读，规范也只允许画 1 条：只提示不打回。
    const backEdge = BACK_TARGET_TOKEN_RE.test(to.key);
    issues.push({
      kind: 'brief-edge-missing',
      severe: !backEdge,
      description: `说明书要求「${from.name}」→「${to.name}」有一条连线，图上这两个节点之间没有任何箭头相通`
        + '（可能连到了别的节点、从半空起笔，或箭头指向空白）。请按说明书画出这条连线：'
        + `从「${input.nodes[a].label}」的边中点出发，终点落在「${input.nodes[b].label}」的边中点上。`,
    });
  }
  return issues;
};
