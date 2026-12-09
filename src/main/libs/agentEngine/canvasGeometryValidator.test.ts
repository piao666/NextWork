import { describe, expect, test } from 'vitest';

import { CanvasDataLabelGeometry, CanvasLabelGeometry } from '../../../shared/canvas/constants';
import {
  type CanvasGeometryIssue,
  formatGeometryIssuesForBrief,
  formatGeometryIssuesForModel,
  isSvgOnlyWidgetDocument,
  validateSvgGeometry,
} from './canvasGeometryValidator';
import { LOGIN_THROUGH_NODE_SVG } from './canvasLoginThroughNode.test.helpers';

/**
 * 几何校验闭环（2026-11-16）的判据测试。
 *
 * 现场样本取自 2026-11-16 两张实测状态机（14:50 / 14:53）：
 *   - 「支付」标签 y=130 压在连线（y=124→140）中点
 *   - 「超时」标签 y=95 贴横线 y=102
 *   - 「超时未支付」标签贴着「取消」框左边
 * 反例取自正常图：节点框内文字（框明显大于文字）不算重叠。
 */

const makeSvg = (body: string, viewW = 520, viewH = 360) =>
  `<svg viewBox="0 0 ${viewW} ${viewH}">${body}</svg>`;

describe('validateSvgGeometry 文字与线段重叠', () => {
  test('标签 bbox 与竖线相交（文字 x 覆盖线 x，y 覆盖线 y）', () => {
    const svg = makeSvg(`
      <rect x="70" y="80" width="140" height="44" rx="8"/>
      <text x="140" y="102" text-anchor="middle">待支付</text>
      <rect x="70" y="140" width="140" height="44" rx="8"/>
      <text x="140" y="162" text-anchor="middle">已支付</text>
      <line x1="140" y1="124" x2="140" y2="140" marker-end="url(#arrow)"/>
      <text x="136" y="134" text-anchor="middle">支付</text>
    `);
    // 「支付」text-anchor=middle，宽约 26px，bbox x∈[123,149] 覆盖线 x=140；
    // y=134 基线，bbox y∈[123.6,137.9] 覆盖线 y∈[124,140] —— 相交。
    const issues = validateSvgGeometry(svg);
    expect(issues.some(i => i.kind === 'text-line-overlap'
      && i.description.includes('支付'))).toBe(true);
  });

  test('现场原文：标签贴横线（超时 y=95 vs 线 y=102，gap 3px < 4px 容差）', () => {
    const svg = makeSvg(`
      <path d="M210,102 L260,102 L260,192 L310,192" marker-end="url(#arrow)"/>
      <text x="265" y="95">超时</text>
    `);
    const issues = validateSvgGeometry(svg);
    expect(issues.some(i => i.kind === 'text-line-overlap')).toBe(true);
  });

  test('正常：标签离线 ≥12px 不算重叠', () => {
    const svg = makeSvg(`
      <line x1="140" y1="124" x2="140" y2="140"/>
      <text x="152" y="132" dominant-baseline="central">支付</text>
    `);
    // dominant-baseline="central" 时 y 是中心线，bbox 上移 0.8*fontSize；
    // x=152 距线 x=140 有 12px，不与线（膨胀 1px）相交。
    const issues = validateSvgGeometry(svg);
    expect(issues.filter(i => i.kind === 'text-line-overlap')).toHaveLength(0);
  });
});

describe('validateSvgGeometry 文字排版属性从外层 <g> 继承（2026-11-25 诊断包 a956a423）', () => {
  // 现场原文：菱形「账号密码正确？」居中写在 x=140，右顶点 x=220 引出横线；
  // text-anchor="middle" 写在外层 <g> 上。
  const diamondWithBranch = (groupAttrs: string) => makeSvg(`
    <polygon points="140,576 220,616 140,656 60,616"/>
    <line x1="220" y1="616" x2="280" y2="616" marker-end="url(#arrow)"/>
    <g style="fill:var(--text-strong);font-size:13px" ${groupAttrs}>
      <text x="140" y="616">账号密码正确？</text>
    </g>
  `);

  test('外层 <g> 声明 text-anchor="middle"：按居中算 bbox，不判压线', () => {
    const issues = validateSvgGeometry(diamondWithBranch('text-anchor="middle" dominant-baseline="central"'));
    expect(issues.filter(i => i.kind === 'text-line-overlap')).toHaveLength(0);
  });

  test('外层 <g> 用 style 写 text-anchor:middle 同样生效', () => {
    const issues = validateSvgGeometry(
      diamondWithBranch('').replace('font-size:13px', 'font-size:13px;text-anchor:middle;dominant-baseline:central'),
    );
    expect(issues.filter(i => i.kind === 'text-line-overlap')).toHaveLength(0);
  });

  test('对照：外层没声明对齐时仍按 start 算，判压线（行为不变）', () => {
    const issues = validateSvgGeometry(diamondWithBranch(''));
    expect(issues.some(i => i.kind === 'text-line-overlap' && i.description.includes('账号密码正确？'))).toBe(true);
  });

  test('<text> 自身声明优先于外层 <g>', () => {
    const svg = makeSvg(`
      <line x1="220" y1="616" x2="280" y2="616" marker-end="url(#arrow)"/>
      <g text-anchor="middle" dominant-baseline="central">
        <text x="140" y="616" text-anchor="start">账号密码正确？</text>
      </g>
    `);
    expect(validateSvgGeometry(svg).some(i => i.kind === 'text-line-overlap')).toBe(true);
  });

  test('出了 <g> 就不再继承', () => {
    const svg = makeSvg(`
      <line x1="220" y1="616" x2="280" y2="616" marker-end="url(#arrow)"/>
      <g text-anchor="middle"><text x="20" y="20">标题</text></g>
      <text x="140" y="616">账号密码正确？</text>
    `);
    expect(validateSvgGeometry(svg).some(i => i.kind === 'text-line-overlap'
      && i.description.includes('账号密码正确？'))).toBe(true);
  });

  test('外层 <g> 的字号参与 bbox 估算', () => {
    // 20px 字号下「支付」宽 40px，x=125 居中 → bbox x∈[105,145] 覆盖竖线 x=140；
    // 默认 13px 时宽 26px → bbox x∈[112,138]，不覆盖。
    const svg = makeSvg(`
      <line x1="140" y1="100" x2="140" y2="160" marker-end="url(#arrow)"/>
      <g style="font-size:20px" text-anchor="middle" dominant-baseline="central">
        <text x="125" y="130">支付</text>
      </g>
    `);
    expect(validateSvgGeometry(svg).some(i => i.kind === 'text-line-overlap')).toBe(true);
  });
});

describe('validateSvgGeometry 文字排版属性写在 <style> 类里（2026-11-26 诊断包 dff1fab5）', () => {
  // 现场原文：6 层组织架构图根节点，框 x=215 w=250，文字 x=340 居中；
  // text-anchor / dominant-baseline 写在 `.node-text` 类里。原先按左对齐算 bbox x∈[340,548]
  // 越过框右边 465，判 text-rect-overlap（severe），合格的图被几何重驱重画。
  const orgRoot = (css: string, textClass = 'node-text') => makeSvg(`
    <style>
      .node-rect { fill:#eee; stroke:#333; }
      ${css}
    </style>
    <rect class="node-rect" x="215" y="40" width="250" height="44"/>
    <text class="${textClass}" x="340" y="62">集团总部战略决策与运营管理委员会</text>
  `);
  const NODE_TEXT_CSS = '.node-text { font-size:13px; font-weight:500; text-anchor:middle; dominant-baseline:central; }';

  test('现场原文：类里声明居中，文字收在框内，不报 text-rect-overlap', () => {
    expect(validateSvgGeometry(orgRoot(NODE_TEXT_CSS)).filter(i => i.kind === 'text-rect-overlap')).toHaveLength(0);
  });

  test('对照：没有类规则时仍按 start 算，判压框（行为不变）', () => {
    expect(validateSvgGeometry(orgRoot('')).some(i => i.kind === 'text-rect-overlap' && i.severe)).toBe(true);
  });

  test('多类名、逗号并列选择器、text.类名 前缀都能认', () => {
    const svg = (css: string) => orgRoot(css, 'label node-text');
    expect(validateSvgGeometry(svg(NODE_TEXT_CSS)).filter(i => i.kind === 'text-rect-overlap')).toHaveLength(0);
    expect(validateSvgGeometry(svg('.title, .node-text { text-anchor:middle; dominant-baseline:central; }'))
      .filter(i => i.kind === 'text-rect-overlap')).toHaveLength(0);
    expect(validateSvgGeometry(svg('text.node-text { text-anchor:middle; dominant-baseline:central; }'))
      .filter(i => i.kind === 'text-rect-overlap')).toHaveLength(0);
  });

  test('后代 / 伪类等复杂选择器不认，宁可退回原判据', () => {
    expect(validateSvgGeometry(orgRoot('.nodes .node-text { text-anchor:middle; dominant-baseline:central; }'))
      .some(i => i.kind === 'text-rect-overlap')).toBe(true);
  });

  test('元素自身属性优先于类规则', () => {
    const svg = orgRoot(NODE_TEXT_CSS).replace('x="340" y="62"', 'x="340" y="62" text-anchor="start"');
    expect(validateSvgGeometry(svg).some(i => i.kind === 'text-rect-overlap')).toBe(true);
  });

  test('外层 <g> 的类规则同样被子元素继承', () => {
    const svg = makeSvg(`
      <style>.nodes { text-anchor:middle; dominant-baseline:central; }</style>
      <rect x="215" y="40" width="250" height="44"/>
      <g class="nodes"><text x="340" y="62">集团总部战略决策与运营管理委员会</text></g>
    `);
    expect(validateSvgGeometry(svg).filter(i => i.kind === 'text-rect-overlap')).toHaveLength(0);
  });
});

describe('validateSvgGeometry 文字与节点框重叠', () => {
  test('现场原文：标签贴着框边（超时未支付 x=260 y=54 vs 框 x=280 y=40-84）', () => {
    const svg = makeSvg(`
      <rect x="280" y="40" width="140" height="44" rx="8"/>
      <text x="260" y="54" text-anchor="middle">超时未支付</text>
    `);
    const issues = validateSvgGeometry(svg);
    expect(issues.some(i => i.kind === 'text-rect-overlap')).toBe(true);
  });

  test('正常：节点框内文字（框明显大于文字）不算重叠', () => {
    const svg = makeSvg(`
      <rect x="70" y="80" width="140" height="44" rx="8"/>
      <text x="140" y="102" text-anchor="middle">待支付</text>
    `);
    const issues = validateSvgGeometry(svg);
    expect(issues.filter(i => i.kind === 'text-rect-overlap')).toHaveLength(0);
  });
});

describe('validateSvgGeometry 文字越界', () => {
  test('文字超出 viewBox 右边界', () => {
    const svg = makeSvg(`
      <text x="500" y="100" text-anchor="start">很长的标签文字内容</text>
    `, 520, 360);
    const issues = validateSvgGeometry(svg);
    expect(issues.some(i => i.kind === 'text-outside-viewbox')).toBe(true);
  });

  test('正常：文字在 viewBox 内', () => {
    const svg = makeSvg(`
      <text x="100" y="100" text-anchor="middle">正常</text>
    `);
    const issues = validateSvgGeometry(svg);
    expect(issues.filter(i => i.kind === 'text-outside-viewbox')).toHaveLength(0);
  });
});

describe('validateSvgGeometry 文字挤窄间隙', () => {
  test('现场原文：标签挤在两框间隙（间隙 16px，文字高 14.3px）', () => {
    // 15:24 现场坐标：框1 y=40-84，框2 y=100-144，间隙 16px；「支付」y=90 落在间隙里。
    const svg = makeSvg(`
      <rect x="40" y="40" width="120" height="44" rx="8"/>
      <text x="100" y="62" text-anchor="middle">待支付</text>
      <rect x="40" y="100" width="120" height="44" rx="8"/>
      <text x="100" y="122" text-anchor="middle">已支付</text>
      <line x1="100" y1="84" x2="100" y2="100"/>
      <text x="112" y="90">支付</text>
    `);
    const issues = validateSvgGeometry(svg);
    expect(issues.some(i => i.kind === 'text-tight-gap'
      && i.description.includes('支付'))).toBe(true);
  });

  test('正常：节点间距 60px 时框间标签不算挤', () => {
    const svg = makeSvg(`
      <rect x="40" y="40" width="120" height="44" rx="8"/>
      <text x="100" y="62" text-anchor="middle">待支付</text>
      <rect x="40" y="144" width="120" height="44" rx="8"/>
      <text x="100" y="166" text-anchor="middle">已支付</text>
      <line x1="100" y1="84" x2="100" y2="144"/>
      <text x="112" y="117" dominant-baseline="central">支付</text>
    `);
    // 间隙 60px，文字高 14.3px + 8 = 22.3px < 60 —— 不算挤。
    const issues = validateSvgGeometry(svg);
    expect(issues.filter(i => i.kind === 'text-tight-gap')).toHaveLength(0);
  });
});

describe('validateSvgGeometry 整图通过', () => {
  test('规范的简单流程图零 issue', () => {
    const svg = makeSvg(`
      <rect x="40" y="20" width="200" height="44" rx="22"/>
      <text x="140" y="42" text-anchor="middle" dominant-baseline="central">开始</text>
      <rect x="40" y="124" width="200" height="44" rx="8"/>
      <text x="140" y="146" text-anchor="middle" dominant-baseline="central">输入用户名和密码</text>
      <line x1="140" y1="64" x2="140" y2="124"/>
    `);
    const issues = validateSvgGeometry(svg);
    expect(issues).toHaveLength(0);
  });
});

/**
 * 2026-11-16 规则统一（会话 ca7155df）：提示词公式写「线x + 8」、校验按 12px 判压线，
 * 模型照公式画必然被打回，同一轮重画 4 次。这里锁死「照公式画 ⇒ 校验通过」。
 */
describe('validateSvgGeometry 标签位置公式与校验同源', () => {
  const { VerticalLineLabelOffsetPx: dx, HorizontalLineLabelOffsetPx: dy } = CanvasLabelGeometry;

  test('照公式放的竖线 / 横线标签（style 里写字号）零 line-overlap', () => {
    const svg = makeSvg(`
      <rect x="40" y="40" width="200" height="44" rx="8"/>
      <text x="140" y="62" text-anchor="middle" dominant-baseline="central">待支付</text>
      <rect x="40" y="144" width="200" height="44" rx="8"/>
      <text x="140" y="166" text-anchor="middle" dominant-baseline="central">已支付</text>
      <rect x="300" y="40" width="160" height="44" rx="8"/>
      <text x="380" y="62" text-anchor="middle" dominant-baseline="central">取消</text>
      <line x1="140" y1="84" x2="140" y2="144"/>
      <line x1="240" y1="62" x2="300" y2="62"/>
      <text x="${140 + dx}" y="114" style="font-size:12px" text-anchor="start" dominant-baseline="central">支付</text>
      <text x="270" y="${62 - dy}" style="font-size:12px" text-anchor="middle" dominant-baseline="central">超时</text>
    `);
    expect(validateSvgGeometry(svg).filter(i => i.kind === 'text-line-overlap')).toHaveLength(0);
  });

  test('现场原文：竖线标签 x=线x+8 判压线，反馈给出按公式算好的新坐标', () => {
    const svg = makeSvg(`
      <line x1="140" y1="84" x2="140" y2="144" marker-end="url(#arrow)"/>
      <text x="148" y="114" style="font-size:12px" text-anchor="start" dominant-baseline="central">支付</text>
    `);
    const issues = validateSvgGeometry(svg);
    const overlap = issues.find(i => i.kind === 'text-line-overlap');
    expect(overlap?.description).toContain(`x=${140 + dx} y=114`);
    const feedback = formatGeometryIssuesForModel({ documentPath: 'doc', issues });
    expect(feedback).toContain(`线x + ${dx}`);
    expect(feedback).not.toContain('线x+8');
  });

  test('横线标签反馈给出 y = 线y − 偏移量', () => {
    const svg = makeSvg(`
      <line x1="240" y1="62" x2="300" y2="62" marker-end="url(#arrow)"/>
      <text x="270" y="55" text-anchor="middle">超时</text>
    `);
    const overlap = validateSvgGeometry(svg).find(i => i.kind === 'text-line-overlap');
    expect(overlap?.description).toContain(`x=270 y=${62 - dy}`);
  });
});

/**
 * 2026-11-25 诊断包 d5fafb2c：委派模式下对话模型拿到带坐标的反馈，把整套节点坐标抄进
 * 说明书（多处互相重叠），重画版 severe 1→6。给说明书用的反馈只讲现象和涉及的文字。
 */
describe('formatGeometryIssuesForBrief（委派模式反馈不带坐标）', () => {
  // 现场登录图打回时的三条原文。
  const issues: CanvasGeometryIssue[] = [
    { kind: 'text-rect-overlap', severe: true, description: '文字「系统验证」(bbox x=140 y=606) 与矩形 (x=20 y=594 w=140 h=44) 相交但不是框内标签，请移开或收进框内' },
    { kind: 'text-rect-overlap', severe: true, description: '文字「不存在」(bbox x=21 y=586) 与矩形 (x=20 y=594 w=140 h=44) 相交但不是框内标签，请移开或收进框内' },
    { kind: 'node-overlap', severe: true, description: '节点框 (x=20 y=594 w=140 h=44)与节点框 (x=60 y=576 w=160 h=80)互相重叠。请重新排布：同一行/列的节点之间留出间隙、互不压盖，必要时加大画布或换行。' },
  ];

  test('按问题类型归并、列出涉及的文字，不含任何坐标和「采用新坐标」', () => {
    const feedback = formatGeometryIssuesForBrief({ documentPath: 'doc', issues }, '用户登录流程图（cv_1）');
    expect(feedback).toContain('【用户登录流程图（cv_1）】');
    expect(feedback).toContain('文字压住了不属于它的节点框（涉及：「系统验证」、「不存在」）');
    expect(feedback).toContain('节点互相重叠');
    expect(feedback).not.toMatch(/\b[xywh]=\d/);
    expect(feedback).not.toContain('bbox');
    expect(feedback).not.toContain('直接采用');
    expect(feedback).toContain('不要在说明书里写坐标');
    expect(feedback).toContain('`修改上一张图: 是`');
  });

  test('问题多时提示精简结构；规则名引用不当成涉及文字', () => {
    const feedback = formatGeometryIssuesForBrief({ documentPath: 'doc', issues: [
      ...issues,
      { kind: 'text-line-overlap', severe: true, description: '文字「选择类型」(bbox x=140 y=258 w=52) 距线段不足 12px。按「标签位置公式」放置' },
    ] });
    expect(feedback).toContain('精简结构');
    expect(feedback).toContain('文字压在连线上（涉及：「选择类型」）');
    expect(feedback).not.toContain('「标签位置公式」');
  });

  test('没有问题返回空串', () => {
    expect(formatGeometryIssuesForBrief({ documentPath: 'doc', issues: [] })).toBe('');
  });
});

// 2026-11-17（会话 4a1be10b 折线图现场）：y 轴刻度标签贴轴线是数据图正常形态
//（ECharts/Excel 同款），校验器原先把轴线当普通线段查，12px 容差把刻度标签
// 全部误报 —— 模型改 3 次都没过（issues 3→23 暴涨），最后 as-is 收场。
// 豁免判据见 isAxisTickLabel：竖直轴左侧的短数字文本 + y 在轴范围内。
describe('validateSvgGeometry 轴刻度标签豁免', () => {
  test('现场原文：y 轴刻度（0/260/520/1040）贴轴线 x=60 零 line-overlap', () => {
    // 复刻 4a1be10b 折线图第一版：轴线 x=60（y=40→360），刻度 anchor=start x=50。
    const svg = makeSvg(`
      <line x1="60" y1="40" x2="60" y2="360"/>
      <line x1="60" y1="360" x2="440" y2="360"/>
      <text x="50" y="360" style="font-size:12px">0</text>
      <text x="50" y="280" style="font-size:12px">260</text>
      <text x="50" y="220" style="font-size:12px">520</text>
      <text x="50" y="160" style="font-size:12px">780</text>
      <text x="50" y="100" style="font-size:12px">1040</text>
      <text x="50" y="40" style="font-size:12px">1300</text>
    `, 480, 400);
    expect(validateSvgGeometry(svg).filter(i => i.kind === 'text-line-overlap')).toHaveLength(0);
  });

  test('x 轴刻度标签（轴下方）同样豁免', () => {
    const svg = makeSvg(`
      <line x1="60" y1="40" x2="60" y2="360"/>
      <line x1="60" y1="360" x2="440" y2="360"/>
      <text x="100" y="376" style="font-size:12px" text-anchor="middle">1月</text>
      <text x="200" y="376" style="font-size:12px" text-anchor="middle">3月</text>
    `, 480, 400);
    expect(validateSvgGeometry(svg).filter(i => i.kind === 'text-line-overlap')).toHaveLength(0);
  });

  test('流程图分支语义词（「通过」「拒绝」）不享受豁免——仍判压线', () => {
    // 「通过」不是数字/单位形态，isAxisTickLabel 不认 —— 贴线照报。
    const svg = makeSvg(`
      <line x1="140" y1="84" x2="140" y2="144" marker-end="url(#arrow)"/>
      <text x="148" y="114" style="font-size:12px" text-anchor="start" dominant-baseline="central">通过</text>
    `);
    expect(validateSvgGeometry(svg).some(i => i.kind === 'text-line-overlap')).toBe(true);
  });

  // 坐标轴不带箭头、本就不进压线检查；这里测的是「超过 8 字符不享受刻度豁免」：
  // 长文本贴着带箭头的连线时仍判压线。
  test('长文本（>8 字符）贴带箭头连线不豁免', () => {
    const svg = makeSvg(`
      <line x1="60" y1="40" x2="60" y2="360" marker-end="url(#arrow)"/>
      <text x="50" y="200" style="font-size:12px">这是一个很长的标签文本</text>
    `, 480, 400);
    expect(validateSvgGeometry(svg).some(i => i.kind === 'text-line-overlap')).toBe(true);
  });

  // 刻度豁免本身：数字刻度贴着带箭头的竖线也不判压线（不能靠「轴没箭头」蒙混过关）。
  test('数字刻度贴带箭头竖线享受豁免', () => {
    const svg = makeSvg(`
      <line x1="60" y1="40" x2="60" y2="360" marker-end="url(#arrow)"/>
      <text x="50" y="200" style="font-size:12px">520</text>
    `, 480, 400);
    expect(validateSvgGeometry(svg).filter(i => i.kind === 'text-line-overlap')).toHaveLength(0);
  });
});

// 2026-11-20：箭头终点没接到节点边（本机 239 份历史 widget 回放 38 份命中，3–14px 悬空）。
describe('validateSvgGeometry 连线终点贴边', () => {
  const endpointIssues = (svg: string) =>
    validateSvgGeometry(svg).filter(i => i.kind === 'connector-endpoint-off-node');

  test('现场原文：电商架构图层间箭头终点 y=178，下层带顶边 182——悬空 4px', () => {
    const svg = makeSvg(`
      <defs><marker id="ar1" viewBox="0 0 10 10" refX="9" refY="5"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>
      <rect x="8" y="30" width="652" height="112" rx="16"/>
      <rect x="8" y="182" width="652" height="112" rx="16"/>
      <g style="fill:none" marker-end="url(#ar1)">
        <line x1="334" y1="142" x2="334" y2="178"/>
      </g>
    `, 680, 618);
    const issues = endpointIssues(svg);
    expect(issues).toHaveLength(1);
    // 反馈直接给出贴边后的终点坐标。
    expect(issues[0].description).toContain('(334,182)');
  });

  test('终点扎进框里同样报错（path 写法，H/V 折线取最后一点）', () => {
    const svg = makeSvg(`
      <rect x="40" y="40" width="200" height="44"/>
      <rect x="300" y="120" width="160" height="44"/>
      <path d="M140 84 V142 H306" marker-end="url(#arrow)"/>
    `);
    expect(endpointIssues(svg)).toHaveLength(1);
  });

  test('正常：终点正好落在节点边上（line / path / polyline / 菱形 / 圆）零报错', () => {
    const svg = makeSvg(`
      <defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>
      <rect x="40" y="20" width="200" height="44"/>
      <rect x="40" y="124" width="200" height="44"/>
      <polygon points="140,228 220,268 140,308 60,268"/>
      <rect x="300" y="246" width="160" height="44"/>
      <circle cx="380" cy="380" r="16"/>
      <g style="fill:none;stroke:var(--muted)" marker-end="url(#arrow)">
        <line x1="140" y1="64" x2="140" y2="124"/>
        <path d="M140 168 V228"/>
        <polyline points="220,268 300,268"/>
        <line x1="380" y1="290" x2="380" y2="364"/>
      </g>
    `, 520, 420);
    expect(endpointIssues(svg)).toHaveLength(0);
  });

  test('不带箭头的线（网格 / 轴线 / 汇流支路）、离所有形状很远的箭头都不查', () => {
    const svg = makeSvg(`
      <rect x="40" y="40" width="200" height="44"/>
      <line x1="140" y1="84" x2="140" y2="96"/>
      <line x1="60" y1="340" x2="460" y2="340" marker-end="url(#arrow)"/>
    `);
    expect(endpointIssues(svg)).toHaveLength(0);
  });

  test('marker-start 不算终点箭头；带 transform 的图整图跳过，避免坐标系误判', () => {
    const startOnly = makeSvg(`
      <rect x="40" y="40" width="200" height="44"/>
      <line x1="140" y1="96" x2="140" y2="88" marker-start="url(#arrow)"/>
    `);
    expect(endpointIssues(startOnly)).toHaveLength(0);
    const transformed = makeSvg(`
      <g transform="translate(20,0)">
        <rect x="40" y="40" width="200" height="44"/>
        <line x1="140" y1="0" x2="140" y2="36" marker-end="url(#arrow)"/>
      </g>
    `);
    expect(endpointIssues(transformed)).toHaveLength(0);
  });

  test('照「分层架构紧凑版式」公式画的 4 层架构图零 issue，H = 436', () => {
    // 层名最长「数据与外部渠道层」8 字 × 12px = 96 → nx = 156；k=4 → w = (640−156−72)/4 = 103。
    const nx = 156;
    const w = 103;
    const layers = ['接入层', '业务服务层', '中间件层', '数据与外部渠道层'];
    const body = layers.map((name, i) => {
      const y = 20 + i * 104;
      const nodes = [0, 1, 2, 3].map((k) => {
        const x = nx + k * (w + 24);
        return `<rect x="${x}" y="${y + 20}" width="${w}" height="44" rx="8"/>`
          + `<text x="${x + w / 2}" y="${y + 42}" style="font-size:13px" text-anchor="middle" dominant-baseline="central">服务${k}</text>`;
      }).join('');
      return `<rect x="20" y="${y}" width="640" height="84" rx="16"/>`
        + `<text x="40" y="${y + 42}" style="font-size:12px" text-anchor="start" dominant-baseline="central">${name}</text>${nodes}`;
    }).join('');
    const arrowX = (nx + 640) / 2;
    const arrows = [0, 1, 2].map(i => `<line x1="${arrowX}" y1="${104 + i * 104}" x2="${arrowX}" y2="${124 + i * 104}"/>`).join('');
    const svg = makeSvg(`${body}<g style="fill:none" marker-end="url(#arrow)">${arrows}</g>`, 680, 436);
    expect(validateSvgGeometry(svg)).toEqual([]);
  });
});

describe('validateSvgGeometry 容器豁免（2026-11-22 电商架构图现场）', () => {
  test('层名落在装着子节点的层带矩形里：不报 text-rect-overlap', () => {
    const svg = makeSvg(
      '<rect x="20" y="20" width="480" height="84" rx="16"/>'
      + '<text x="40" y="62" style="font-size:12px" text-anchor="start" dominant-baseline="central">接入层</text>'
      + '<rect x="160" y="40" width="120" height="44" rx="8"/>'
      + '<text x="220" y="62" style="font-size:13px" text-anchor="middle" dominant-baseline="central">网关</text>',
    );
    const issues = validateSvgGeometry(svg);
    expect(issues.filter(issue => issue.kind === 'text-rect-overlap')).toEqual([]);
  });

  test('没有子矩形的普通节点框：文字越界照样报', () => {
    const svg = makeSvg(
      '<rect x="100" y="100" width="60" height="44" rx="8"/>'
      + '<text x="130" y="122" style="font-size:13px" text-anchor="middle" dominant-baseline="central">一个非常非常长的节点名称</text>',
    );
    const issues = validateSvgGeometry(svg);
    expect(issues.length).toBeGreaterThan(0);
  });
});

describe('validateSvgGeometry 严重程度与旋转文字（2026-11-22 会话 8e32bbf7）', () => {
  test('y 轴标题 rotate(-90) 绕自身锚点：按竖排算，不判超出画布', () => {
    const svg = makeSvg('<text x="20" y="254" transform="rotate(-90 20 254)" text-anchor="middle" dominant-baseline="central" style="font-size:12px">订单量（单）</text>', 660, 500);
    expect(validateSvgGeometry(svg)).toEqual([]);
  });

  test('其他 transform 的文字跳过，不按字面坐标误报', () => {
    const svg = makeSvg('<text x="-50" y="20" transform="translate(100 0)" style="font-size:12px">标签</text>');
    expect(validateSvgGeometry(svg)).toEqual([]);
  });

  test('字出画布、字压节点框为严重；标签离线不足 12px 但没穿过为不严重', () => {
    const outside = validateSvgGeometry(makeSvg('<text x="500" y="20" style="font-size:13px">很长很长的文字</text>'));
    expect(outside.some(issue => issue.kind === 'text-outside-viewbox' && issue.severe)).toBe(true);

    const near = validateSvgGeometry(makeSvg(
      '<line x1="200" y1="50" x2="200" y2="200" marker-end="url(#a)"/>'
      + '<text x="205" y="120" style="font-size:12px" text-anchor="start" dominant-baseline="central">通过</text>',
    )).filter(issue => issue.kind === 'text-line-overlap');
    expect(near.length).toBeGreaterThan(0);
    expect(near.every(issue => !issue.severe)).toBe(true);

    const crossing = validateSvgGeometry(makeSvg(
      '<line x1="200" y1="50" x2="200" y2="200" marker-end="url(#a)"/>'
      + '<text x="200" y="120" style="font-size:12px" text-anchor="middle" dominant-baseline="central">穿过我</text>',
    )).filter(issue => issue.kind === 'text-line-overlap');
    expect(crossing.some(issue => issue.severe)).toBe(true);
  });
});

/**
 * 结构图布局检查（2026-11-23）：用户反馈的架构 / 流程图问题「线从卡片中间穿过」
 * 「卡片叠在一起」「卡片挤出外框」。样本按历史图 cv_9c5277…（总线竖穿 5 个节点）、
 * cv_91fda3…（节点伸出容器底边）简化。
 */
const node = (x: number, y: number, label: string, w = 120, h = 44) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="#eee" stroke="#999"/>`
  + `<text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle" dominant-baseline="central">${label}</text>`;
const arrow = (points: string) => `<polyline points="${points}" fill="none" marker-end="url(#a)"/>`;
const layoutKinds = ['connector-through-node', 'connector-hugs-node', 'node-overlap', 'node-outside-container'];
const layoutIssues = (body: string) => validateSvgGeometry(makeSvg(body, 600, 600))
  .filter(issue => layoutKinds.includes(issue.kind));

describe('validateSvgGeometry 结构图布局', () => {
  test('连线从无关节点中间穿过（severe）', () => {
    const issues = layoutIssues(
      node(40, 20, 'A') + node(40, 120, 'B') + node(40, 220, 'C') + node(300, 20, 'D')
      + arrow('100,64 100,220') // A → C，竖穿 B
      + arrow('160,42 300,42'),
    );
    const through = issues.filter(issue => issue.kind === 'connector-through-node');
    expect(through).toHaveLength(1);
    expect(through[0].severe).toBe(true);
    expect(through[0].description).toContain('x=40 y=120');
  });

  test('正常连线（只连首尾节点、走节点间空白）不报', () => {
    expect(layoutIssues(
      node(40, 20, 'A') + node(40, 120, 'B') + node(40, 220, 'C')
      + arrow('100,64 100,120') + arrow('100,164 100,220'),
    )).toHaveLength(0);
  });

  // 2026-12-08 诊断包 8425f413（用户口径：线和框可以离得近，但不能贴上，也不能重叠）。
  // 原先框四边内缩 4px 再判，压进框边 2px 的线被当成「擦过」放行。
  test('压进节点框内哪怕 2px 也算穿过', () => {
    const through = layoutIssues(
      node(40, 20, 'A') + node(40, 120, 'B') + node(40, 220, 'C')
      + arrow('42,64 42,220') + arrow('100,164 100,220'),
    ).filter(issue => issue.kind === 'connector-through-node');
    expect(through).toHaveLength(1);
    expect(through[0].description).toContain('x=40 y=120');
  });

  // A → C 的连线从 B 右侧绕过去，竖段 x 决定离 B 右边（x=160）多远。
  const aroundB = (x: number) => layoutIssues(
    node(40, 20, 'A') + node(40, 120, 'B') + node(40, 320, 'C') + node(300, 20, 'D')
    + arrow(`100,64 100,92 ${x},92 ${x},200 100,200 100,320`)
    + arrow('160,42 300,42'),
  );

  test('绕行线贴着节点框边走（间隙 < 4px）报 connector-hugs-node', () => {
    const issues = aroundB(163);
    expect(issues.map(issue => issue.kind)).toEqual(['connector-hugs-node']);
    expect(issues[0].severe).toBe(true);
    expect(issues[0].description).toContain('x=40 y=120');
    expect(issues[0].description).toContain('3px');
  });

  test('离框边 ≥ 4px：可以近，不报', () => {
    expect(aroundB(164)).toHaveLength(0);
  });

  test('压进框边：只报穿过，不重复报贴边', () => {
    expect(aroundB(158).map(issue => issue.kind)).toEqual(['connector-through-node']);
  });

  test('两个节点互相重叠（severe）', () => {
    const issues = layoutIssues(
      node(40, 20, 'A') + node(100, 40, 'B') + node(40, 220, 'C')
      + arrow('100,64 100,220') + arrow('160,84 160,220'),
    ).filter(issue => issue.kind === 'node-overlap');
    expect(issues).toHaveLength(1);
    expect(issues[0].severe).toBe(true);
  });

  test('坐标相同的透明热区框不算重叠', () => {
    expect(layoutIssues(
      node(40, 20, 'A') + node(40, 120, 'B') + node(40, 220, 'C')
      + '<rect x="40" y="20" width="120" height="44" rx="8" fill="none" stroke="none"/>'
      + '<rect x="40" y="120" width="120" height="44" rx="8" fill="#eee"/>'
      + arrow('100,64 100,120') + arrow('100,164 100,220'),
    )).toHaveLength(0);
  });

  test('节点伸出所属容器（severe，给出扩容坐标）', () => {
    const issues = layoutIssues(
      '<rect x="20" y="10" width="300" height="100" rx="16" fill="none" stroke="#ccc"/>'
      + node(40, 30, 'A') + node(180, 80, 'B') + node(40, 220, 'C')
      + arrow('100,74 100,220') + arrow('240,124 240,220'),
    ).filter(issue => issue.kind === 'node-outside-container');
    expect(issues).toHaveLength(1);
    expect(issues[0].severe).toBe(true);
    expect(issues[0].description).toContain('x=180 y=80');
  });

  test('不是结构图（少于 2 条箭头连线，如表格 / 看板）不查', () => {
    expect(layoutIssues(
      node(40, 20, 'A') + node(60, 30, 'B') + node(40, 220, 'C') + arrow('100,64 100,220'),
    )).toHaveLength(0);
  });

  test('stroke-width 不会被当成 width 读', () => {
    expect(layoutIssues(
      '<rect x="40" y="20" stroke-width="2" width="120" height="44" rx="8" fill="#eee"/><text x="100" y="42">A</text>'
      + node(40, 120, 'B') + node(40, 220, 'C')
      + arrow('100,64 100,220') + arrow('100,164 100,220'),
    ).filter(issue => issue.kind === 'connector-through-node')).toHaveLength(1);
  });
});

/**
 * 2026-11-23 柱线组合图现场（订单量折线 + 客单价柱状，双轴）：4 月柱顶「78元」与
 * 折线点旁「1.8万单」叠在一起，折线还从「78元」上划过；原有检查全部放过。
 */
describe('validateSvgGeometry 组合图标签重叠（2026-11-23）', () => {
  const comboSvg = (labels: string, withBars = true) => makeSvg(`
    <line x1="60" y1="40" x2="60" y2="300" stroke="var(--muted)"/>
    <line x1="60" y1="300" x2="640" y2="300" stroke="var(--muted)"/>
    <line x1="60" y1="200" x2="640" y2="200" stroke="var(--border)" stroke-dasharray="4"/>
    ${withBars ? `<rect x="100" y="150" width="24" height="150" rx="4" data-x="1月" data-y="85元"/>
    <rect x="280" y="180" width="24" height="120" rx="4" data-x="4月" data-y="78元"/>` : ''}
    <path d="M112,240 L292,196 L472,170" fill="none" stroke="var(--accent-fill)"/>
    <circle cx="112" cy="240" r="3" data-x="1月" data-y="1.2万单"/>
    <circle cx="292" cy="196" r="3" data-x="4月" data-y="1.8万单"/>
    <circle cx="472" cy="170" r="3" data-x="7月" data-y="2.1万单"/>
    <text x="52" y="204" text-anchor="end">2.0</text>
    <text x="292" y="316" text-anchor="middle">4月</text>
    ${labels}
  `, 680, 340);

  test('柱顶标签与折线标签叠字 → text-text-overlap（severe）', () => {
    const issues = validateSvgGeometry(comboSvg(`
      <text x="292" y="190" text-anchor="middle" font-size="12">78元</text>
      <text x="298" y="190" text-anchor="start" font-size="12">1.8万单</text>
    `));
    const overlaps = issues.filter(issue => issue.kind === 'text-text-overlap');
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0].severe).toBe(true);
    expect(overlaps[0].description).toContain('1.8万单');
  });

  test('数据折线穿过文字 → data-line-through-text，并按数据点公式给坐标', () => {
    const issues = validateSvgGeometry(comboSvg(`
      <text x="292" y="200" text-anchor="middle" font-size="12">1.8万单</text>
    `)).filter(issue => issue.kind === 'data-line-through-text');
    expect(issues.length).toBeGreaterThanOrEqual(1);
    expect(issues[0].severe).toBe(true);
    // 4 月点右侧线段上升（170 < 196），公式给左上方 text-anchor="end"
    expect(issues[0].description).toContain(`x=${292 - CanvasDataLabelGeometry.SideGapPx} y=${196 - CanvasDataLabelGeometry.SideRisePx}`);
  });

  test('照数据点标签公式写标签 ⇒ 纯折线图零 issue（公式与校验同源）', () => {
    const g = CanvasDataLabelGeometry;
    const issues = validateSvgGeometry(comboSvg(`
      <text x="${112 - g.SideGapPx}" y="${240 - g.SideRisePx}" text-anchor="end" font-size="12">1.2万单</text>
      <text x="${292 - g.SideGapPx}" y="${196 - g.SideRisePx}" text-anchor="end" font-size="12">1.8万单</text>
      <text x="472" y="${170 - g.AbovePx}" text-anchor="middle" font-size="12">2.1万单</text>
    `, false));
    expect(issues).toHaveLength(0);
  });

  test('折线点落在柱内、标签压在柱上不按「压节点框」打回（数据柱不是节点框）', () => {
    const g = CanvasDataLabelGeometry;
    const issues = validateSvgGeometry(comboSvg(`
      <text x="${292 - g.SideGapPx}" y="${196 - g.SideRisePx}" text-anchor="end" font-size="12">1.8万单</text>
    `));
    expect(issues.filter(issue => issue.kind === 'text-rect-overlap')).toHaveLength(0);
  });

  test('组合图只给折线写常驻标签（柱值交给悬浮）⇒ 标签放柱外侧零 issue', () => {
    const issues = validateSvgGeometry(comboSvg(`
      <text x="${112 - 14}" y="${240 - 8}" text-anchor="end" font-size="12">1.2万单</text>
    `));
    expect(issues.filter(issue => issue.kind === 'text-text-overlap' || issue.kind === 'data-line-through-text')).toHaveLength(0);
  });

  test('坐标轴 / 网格线不是数据折线，贴着写字不报', () => {
    const issues = validateSvgGeometry(comboSvg(`
      <text x="400" y="204" text-anchor="middle" font-size="12">参考</text>
    `)).filter(issue => issue.kind === 'data-line-through-text');
    expect(issues).toHaveLength(0);
  });

  test('同内容同位置的重复文字（衬底写法）不算叠字', () => {
    const issues = validateSvgGeometry(makeSvg(`
      <text x="100" y="100" stroke="var(--card)" stroke-width="3">峰值</text>
      <text x="100" y="100">峰值</text>
    `)).filter(issue => issue.kind === 'text-text-overlap');
    expect(issues).toHaveLength(0);
  });

  test('多行文字上下相邻不算叠字', () => {
    const issues = validateSvgGeometry(makeSvg(`
      <text x="100" y="100" font-size="12">第一行</text>
      <text x="100" y="114" font-size="12">第二行</text>
    `)).filter(issue => issue.kind === 'text-text-overlap');
    expect(issues).toHaveLength(0);
  });
});

describe('validateSvgGeometry 画布过宽 / 文字过小（2026-11-25 会话 cf018a82）', () => {
  // 现场：6 层 × 4 个超长部门名组织架构图，主模型在说明书里写 viewBox 宽 2800、节点宽 600、
  // 13px 字，出图模型照做，元素互不相交 → 原校验 0 问题通过；卡片按 ≈680 宽缩放，字只剩约 3px。
  const ORG_NAMES = [
    '集团总裁办公室暨全球战略统筹管理中心',
    '董事会执行秘书处暨重大决策审议委员会',
    '战略发展委员会暨长期规划与产业研究院',
    '全球业务拓展暨国际合作交流统筹协调中心',
  ];
  const wideOrgChart = (() => {
    const cells: string[] = [];
    for (let layer = 0; layer < 6; layer += 1) {
      ORG_NAMES.forEach((name, col) => {
        const x = 50 + col * 650;
        const y = 50 + layer * 170;
        cells.push(`<rect x="${x}" y="${y}" width="600" height="70" rx="8"/>`);
        cells.push(`<text x="${x + 300}" y="${y + 35}" text-anchor="middle" dominant-baseline="central" style="font-size:13px">${name}</text>`);
      });
    }
    return `<svg width="100%" viewBox="0 0 2800 1100">${cells.join('')}</svg>`;
  })();

  test('现场原图：viewBox 宽 2800 + 13px 字 → text-too-small 严重，且排在反馈最前', () => {
    const issues = validateSvgGeometry(wideOrgChart);
    expect(issues[0]).toMatchObject({ kind: 'text-too-small', severe: true });
    expect(issues[0].description).toContain('2800');
    expect(issues[0].description).toContain('680');
    expect(issues[0].description).not.toContain('加宽画布');
    expect(issues.filter(issue => issue.kind === 'text-too-small' || issue.kind === 'viewbox-too-wide')).toHaveLength(1);
  });

  test('稍宽（760）缩放后字仍可读：只报 viewbox-too-wide，不严重', () => {
    const svg = makeSvg('<rect x="20" y="20" width="200" height="44"/><text x="120" y="42" text-anchor="middle" dominant-baseline="central">节点</text>', 760, 100);
    const issues = validateSvgGeometry(svg);
    expect(issues.find(issue => issue.kind === 'viewbox-too-wide')).toMatchObject({ severe: false });
    expect(issues.some(issue => issue.kind === 'text-too-small')).toBe(false);
  });

  // 2026-12-07：反馈文案曾建议「把并排节点改成纵向排列」，流程图被打回后主链改成竖排、
  // 图被拉得很长。放不下的建议必须是「换行」，不能是「改成竖排」。
  test('画布过宽的反馈建议换行，不再建议把并排节点改成纵向排列', () => {
    const wide = (issues: CanvasGeometryIssue[]) => issues
      .filter(issue => issue.kind === 'text-too-small' || issue.kind === 'viewbox-too-wide')
      .map(issue => issue.description);
    const descriptions = [
      ...wide(validateSvgGeometry(wideOrgChart)),
      ...wide(validateSvgGeometry(makeSvg('<rect x="20" y="20" width="200" height="44"/><text x="120" y="42" text-anchor="middle" dominant-baseline="central">节点</text>', 760, 100))),
    ];
    expect(descriptions.length).toBeGreaterThan(0);
    for (const description of descriptions) {
      expect(description).toContain('换行排');
      expect(description).toContain('主链横排');
      // 反向只查「建议」的措辞；「不要把…改成竖向单列」是禁令本身，必须保留。
      expect(description).not.toContain('或改成纵向排列');
      expect(description).not.toMatch(/减少同行节点或/);
    }
  });

  test('文字越界的反馈同样不再建议改成纵向排列', () => {
    const svg = makeSvg('<text x="690" y="30" style="font-size:14px">越界文字</text>', 680, 100);
    const outside = validateSvgGeometry(svg).find(issue => issue.kind === 'text-outside-viewbox');
    expect(outside).toBeDefined();
    expect(outside?.description).toContain('换行排');
    expect(outside?.description).not.toContain('或改成纵向排列');
  });

  test('画布不超宽但字号本身过小（8px）→ text-too-small', () => {
    const svg = makeSvg('<text x="20" y="20" style="font-size:8px">小字</text>', 680, 100);
    expect(validateSvgGeometry(svg).find(issue => issue.kind === 'text-too-small')).toMatchObject({ severe: true });
  });

  test('根节点自带更小的 max-width 也按显示宽折算', () => {
    const svg = '<svg viewBox="0 0 680 100" style="max-width:300px"><text x="20" y="20" style="font-size:13px">节点</text></svg>';
    expect(validateSvgGeometry(svg).some(issue => issue.kind === 'text-too-small' && issue.severe)).toBe(true);
  });

  test('正常：680 宽 + 13px / 12px 字不报', () => {
    const svg = makeSvg('<text x="20" y="20" style="font-size:12px">标签</text><text x="20" y="60">节点</text>', 680, 100);
    const issues = validateSvgGeometry(svg);
    expect(issues.some(issue => issue.kind === 'text-too-small' || issue.kind === 'viewbox-too-wide')).toBe(false);
  });

  test('文字越界反馈不再建议加宽画布', () => {
    const svg = makeSvg('<text x="500" y="100">很长的标签文字内容</text>', 520, 360);
    const outside = validateSvgGeometry(svg).find(issue => issue.kind === 'text-outside-viewbox');
    expect(outside?.description).not.toContain('或加宽画布');
    expect(outside?.description).toContain('不要加宽画布');
  });
});

// 2026-11-25 电商交易整体架构现场：分层总线不带箭头，存储层往下的竖线停在空白处、
// 支付流水库右侧总线多伸出一截，箭头终点检查管不到。
describe('validateSvgGeometry 悬空线头（不带箭头的连线）', () => {
  const bus = (body: string) => `<g style="fill:none;stroke:var(--muted);stroke-width:1">${body}</g>`;
  const dangling = (body: string, root = '<svg viewBox="0 0 680 400">') =>
    validateSvgGeometry(`${root}${body}</svg>`).filter(issue => issue.kind === 'connector-dangling-end');
  // 上层：订单服务 (180,120)；下层：消息队列 (180,220)、订单库 (320,220)。
  const layered = node(180, 120, '订单服务') + node(180, 220, '消息队列') + node(320, 220, '订单库');
  const goodBus = '<path d="M240,164 V194"/><path d="M240,194 H380"/><path d="M240,194 V220"/><path d="M380,194 V220"/>';

  test('正常总线（父节点 → 总线 → 各子节点）不报', () => {
    expect(dangling(layered + bus(goodBus))).toHaveLength(0);
  });

  test('竖线停在空白处（severe），给出最近节点边坐标', () => {
    const issues = dangling(layered + bus(`${goodBus}<path d="M240,264 V320"/>`));
    expect(issues).toHaveLength(1);
    expect(issues[0].severe).toBe(true);
    expect(issues[0].description).toContain('(240,320)');
  });

  test('总线向外多伸出一截：建议截到最外侧接线点', () => {
    const issues = dangling(layered + bus(goodBus.replace('H380', 'H460')));
    expect(issues).toHaveLength(1);
    expect(issues[0].description).toContain('(460,194)');
    expect(issues[0].description).toContain('截到 (380,194)');
  });

  test('数据图（根 data-chart）整图跳过：坐标轴、网格线线头本来就不接东西', () => {
    expect(dangling(
      layered + bus(`${goodBus}<path d="M240,264 V320"/>`),
      '<svg viewBox="0 0 680 400" data-chart="line">',
    )).toHaveLength(0);
  });

  test('没碰到任何节点的装饰线 / 分隔线不报', () => {
    expect(dangling(layered + '<line x1="20" y1="380" x2="660" y2="380" stroke="#ccc"/>')).toHaveLength(0);
  });

  test('同层横线（客户端 → 网关）两端都在节点边上，不报', () => {
    expect(dangling(
      node(100, 20, '客户端') + node(260, 20, 'API网关') + node(260, 120, '订单服务')
      + bus('<path d="M220,42 H260"/><path d="M320,64 V120"/>'),
    )).toHaveLength(0);
  });
});

// 2026-11-25「下单到支付完成主流程」泳道图现场：「等待支付」往下的箭头停在泳道中间、
// 「超时未付」没有任何连线；severe=0 放行。
describe('validateSvgGeometry 箭头指向空白 / 孤立节点', () => {
  const flowKinds = ['connector-endpoint-dangling', 'node-isolated'];
  const flowIssues = (body: string, root = '<svg viewBox="0 0 680 400">') =>
    validateSvgGeometry(`${root}<defs><marker id="a"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>${body}</svg>`)
      .filter(issue => flowKinds.includes(issue.kind));
  const lane = (y: number) => `<rect x="20" y="${y}" width="640" height="96" fill="#f5f5f5" stroke="#ccc"/>`;
  const g = (inner: string) => `<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#a)">${inner}</g>`;

  test('现场形态：箭头终点落在泳道背景中间（severe，给出最近节点边）', () => {
    const issues = flowIssues(
      // 现场是纵向泳道列（高 840 的背景框），终点离泳道边很远。
      '<rect x="20" y="20" width="213" height="360" fill="#f5f5f5" stroke="#ccc"/>'
      + node(60, 46, '创建订单') + node(60, 142, '等待支付') + node(300, 142, '接收回调')
      + g('<line x1="120" y1="90" x2="120" y2="142"/><line x1="180" y1="164" x2="300" y2="164"/><line x1="120" y1="186" x2="120" y2="246"/>'),
    );
    const dangling = issues.filter(issue => issue.kind === 'connector-endpoint-dangling');
    expect(dangling).toHaveLength(1);
    expect(dangling[0].severe).toBe(true);
    expect(dangling[0].description).toContain('(120,186)→(120,246)');
  });

  test('横向泳道里从节点往下、停在泳道边附近的箭头同样报（泳道边不算接上）', () => {
    const issues = flowIssues(
      lane(20) + lane(116) + node(120, 46, '创建订单') + node(300, 46, '等待支付') + node(300, 142, '接收回调')
      + g('<line x1="240" y1="68" x2="300" y2="68"/><line x1="360" y1="90" x2="360" y2="142"/><line x1="180" y1="90" x2="180" y2="110"/>'),
    ).filter(issue => issue.kind === 'connector-endpoint-dangling');
    expect(issues).toHaveLength(1);
    expect(issues[0].description).toContain('(180,90)→(180,110)');
  });

  test('孤立节点（与流程节点同高、在流程范围内、没有任何连线）severe', () => {
    const issues = flowIssues(
      node(20, 40, '提交订单') + node(200, 40, '创建订单') + node(200, 240, '确认支付') + node(20, 140, '超时未付')
      + g('<line x1="140" y1="62" x2="200" y2="62"/><line x1="260" y1="84" x2="260" y2="240"/>'),
    );
    expect(issues.map(issue => issue.kind)).toEqual(['node-isolated']);
    expect(issues[0].description).toContain('x=20 y=140');
  });

  test('照「流程图横排版式」画的图零 issue：主链横排、失败出口在菱形正下方、回退走底部通道', () => {
    // 主链：提交订单 → 校验库存? → 创建支付单 → 支付成功?  → 完成；两个菱形各一个出口，一条回退。
    const diamond = (cx: number, label: string, w = 104) =>
      `<polygon points="${cx},20 ${cx + w / 2},52 ${cx},84 ${cx - w / 2},52" fill="#fef3c7" stroke="#d97706"/>`
      + `<text x="${cx}" y="52" text-anchor="middle" dominant-baseline="central">${label}</text>`;
    const svg = node(20, 30, '提交订单', 80)
      + diamond(192, '库存?')
      + node(284, 30, '创建支付单', 100)
      + diamond(476, '支付?')
      + node(568, 30, '完成', 80)
      + node(132, 140, '订单关闭', 120)
      + node(416, 140, '支付失败', 120)
      + g('<line x1="100" y1="52" x2="140" y2="52"/><line x1="244" y1="52" x2="284" y2="52"/>'
        + '<line x1="384" y1="52" x2="424" y2="52"/><line x1="528" y1="52" x2="568" y2="52"/>'
        + '<line x1="192" y1="84" x2="192" y2="140"/><line x1="476" y1="84" x2="476" y2="140"/>'
        + '<polyline points="476,184 476,208 334,208 334,74"/>');
    const all = validateSvgGeometry(`<svg viewBox="0 0 680 248"><defs><marker id="a"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>${svg}</svg>`);
    expect(all.filter(issue => issue.severe)).toEqual([]);
    expect(all.filter(issue => flowKinds.includes(issue.kind))).toEqual([]);
  });

  // 2026-11-25 用户反馈：回退线改从出口框左边中点出发的 L 形（截图「输入凭据 → 校验 → 通过？」）。
  test('照 L 形回退线画的单行流程图零 severe：出口框左边中点 → 目标正下方 → 目标底边', () => {
    const diamond = (cx: number, label: string, w = 104) =>
      `<polygon points="${cx},20 ${cx + w / 2},52 ${cx},84 ${cx - w / 2},52" fill="#fef3c7" stroke="#d97706"/>`
      + `<text x="${cx}" y="52" text-anchor="middle" dominant-baseline="central">${label}</text>`;
    const svg = node(20, 30, '输入账号密码', 120) + node(200, 30, '校验账号密码', 120)
      + diamond(432, '通过?') + node(544, 30, '登录成功', 96)
      + node(372, 140, '提示错误', 120)
      + g('<line x1="140" y1="52" x2="200" y2="52"/><line x1="320" y1="52" x2="380" y2="52"/>'
        + '<line x1="484" y1="52" x2="544" y2="52"/><line x1="432" y1="84" x2="432" y2="140"/>'
        + '<polyline points="372,162 80,162 80,74"/>');
    const all = validateSvgGeometry(`<svg viewBox="0 0 680 204"><defs><marker id="a"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>${svg}</svg>`);
    expect(all.filter(issue => issue.severe)).toEqual([]);
  });

  test('L 形回退线的水平段穿过别的出口框时报 connector-through-node（应改走底部通道）', () => {
    const diamond = (cx: number, label: string, w = 104) =>
      `<polygon points="${cx},20 ${cx + w / 2},52 ${cx},84 ${cx - w / 2},52" fill="#fef3c7" stroke="#d97706"/>`
      + `<text x="${cx}" y="52" text-anchor="middle" dominant-baseline="central">${label}</text>`;
    const svg = node(20, 30, '输入', 80) + diamond(192, '格式?') + node(284, 30, '校验', 100)
      + diamond(476, '通过?') + node(568, 30, '成功', 80)
      + node(132, 140, '格式错误', 120) + node(416, 140, '密码错误', 120)
      + g('<line x1="100" y1="52" x2="140" y2="52"/><line x1="244" y1="52" x2="284" y2="52"/>'
        + '<line x1="384" y1="52" x2="424" y2="52"/><line x1="528" y1="52" x2="568" y2="52"/>'
        + '<line x1="192" y1="84" x2="192" y2="140"/><line x1="476" y1="84" x2="476" y2="140"/>'
        + '<polyline points="416,162 60,162 60,74"/>');
    const through = validateSvgGeometry(`<svg viewBox="0 0 680 204"><defs><marker id="a"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>${svg}</svg>`)
      .filter(issue => issue.kind === 'connector-through-node');
    expect(through).toHaveLength(1);
    expect(through[0].description).toContain('x=132 y=140');
  });

  // 2026-11-25 蛇形换行：第二行从右往左，换行是一根竖线，两行不画回退线。
  test('照蛇形换行画的两行流程图零 severe：第二行首节点在第一行末节点正下方、箭头朝左', () => {
    // 第一行：输入(20) → 格式?(菱形 cx=192) → 校验密码(284..384) → 风控?(菱形 cx=476) → 签发令牌(568..648)
    // 出口：格式错误、风控拦截在各自菱形正下方 y=140；B = 184，cy₂ = 276（节点 y = 254）。
    // 第二行从右往左：写入会话(568..648，与签发令牌同 cx=608) ← 进入首页(424..528)。
    const diamond = (cx: number, label: string, w = 104) =>
      `<polygon points="${cx},20 ${cx + w / 2},52 ${cx},84 ${cx - w / 2},52" fill="#fef3c7" stroke="#d97706"/>`
      + `<text x="${cx}" y="52" text-anchor="middle" dominant-baseline="central">${label}</text>`;
    const svg = node(20, 30, '输入', 80) + diamond(192, '格式?') + node(284, 30, '校验密码', 100)
      + diamond(476, '风控?') + node(568, 30, '签发令牌', 80)
      + node(132, 140, '格式错误', 120) + node(416, 140, '风控拦截', 120)
      + node(568, 254, '写入会话', 80) + node(424, 254, '进入首页', 104)
      + g('<line x1="100" y1="52" x2="140" y2="52"/><line x1="244" y1="52" x2="284" y2="52"/>'
        + '<line x1="384" y1="52" x2="424" y2="52"/><line x1="528" y1="52" x2="568" y2="52"/>'
        + '<line x1="192" y1="84" x2="192" y2="140"/><line x1="476" y1="84" x2="476" y2="140"/>'
        + '<line x1="608" y1="74" x2="608" y2="254"/><line x1="568" y1="276" x2="528" y2="276"/>');
    const all = validateSvgGeometry(`<svg viewBox="0 0 680 318"><defs><marker id="a"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>${svg}</svg>`);
    expect(all.filter(issue => issue.severe)).toEqual([]);
  });

  test('照「泳道图横排版式」画的图零 issue：换泳道不换列、竖直箭头', () => {
    // 3 条横向泳道（y=20 / 116 / 212），节点 y = 泳道y + 26，列 x = 92 + t×(104+24)。
    const svg = lane(20) + lane(116) + lane(212)
      + '<text x="32" y="68" dominant-baseline="central">用户</text>'
      + '<text x="32" y="164" dominant-baseline="central">订单</text>'
      + '<text x="32" y="260" dominant-baseline="central">支付</text>'
      + node(92, 46, '提交订单', 104) + node(92, 142, '创建订单', 104)
      + node(220, 142, '等待支付', 104) + node(220, 238, '调用渠道', 104)
      + node(348, 238, '接收回调', 104) + node(348, 142, '确认支付', 104)
      + g('<line x1="144" y1="90" x2="144" y2="142"/><line x1="196" y1="164" x2="220" y2="164"/>'
        + '<line x1="272" y1="186" x2="272" y2="238"/><line x1="324" y1="260" x2="348" y2="260"/>'
        + '<line x1="400" y1="238" x2="400" y2="186"/>');
    const all = validateSvgGeometry(`<svg viewBox="0 0 680 328"><defs><marker id="a"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>${svg}</svg>`);
    expect(all.filter(issue => issue.severe)).toEqual([]);
  });

  test('闭合 path 画的菱形算节点：指向菱形顶点的箭头不报', () => {
    expect(flowIssues(
      node(40, 20, 'A') + node(40, 300, 'C')
      + '<path d="M 100 120 L 160 160 L 100 200 L 40 160 Z" fill="#fef3c7"/><text x="100" y="160" text-anchor="middle">判定</text>'
      + g('<line x1="100" y1="64" x2="100" y2="120"/><line x1="100" y1="200" x2="100" y2="300"/>'),
    )).toEqual([]);
  });

  test('不误报：分层图层带之间的箭头、时序图消息停在生命线前、讲解大卡片、数据图', () => {
    // 分层图：箭头连层带（容器）边，节点本身不连线。
    expect(flowIssues(
      '<rect x="20" y="20" width="640" height="84" rx="16" fill="#eef"/><rect x="20" y="124" width="640" height="84" rx="16" fill="#eef"/>'
      + node(100, 40, '客户端') + node(260, 40, '网关') + node(100, 144, '订单服务') + node(260, 144, '支付服务')
      + g('<line x1="340" y1="104" x2="340" y2="124"/><line x1="500" y1="104" x2="500" y2="124"/>'),
    )).toEqual([]);
    // 时序图：消息箭头终点离对方生命线 8px。
    expect(flowIssues(
      node(40, 16, '客户端') + node(420, 16, '服务端') + node(230, 300, '完成')
      + '<line x1="100" y1="60" x2="100" y2="290" stroke="#999"/><line x1="480" y1="60" x2="480" y2="290" stroke="#999"/>'
      + g('<line x1="100" y1="100" x2="472" y2="100"/><line x1="480" y1="160" x2="108" y2="160"/>'),
    )).toEqual([]);
    // 讲解大卡片（640×140）不连线不算孤立。
    expect(flowIssues(
      node(20, 20, 'A') + node(200, 20, 'B') + node(380, 20, 'C')
      + '<rect x="20" y="100" width="640" height="140" rx="16" fill="#eef"/><text x="340" y="170">说明</text>'
      + g('<line x1="140" y1="42" x2="200" y2="42"/><line x1="320" y1="42" x2="380" y2="42"/>'),
    )).toEqual([]);
    // 数据图整图跳过。
    expect(flowIssues(
      node(20, 20, 'A') + node(200, 20, 'B') + node(380, 200, 'C')
      + g('<line x1="140" y1="42" x2="200" y2="42"/><line x1="60" y1="300" x2="600" y2="300"/>'),
      '<svg viewBox="0 0 680 400" data-chart="bar">',
    )).toEqual([]);
  });
});

/**
 * 2026-11-25 会话 7ece4db7 售后退款流程图：第一版（开思考）连线齐全 severe=6；思考超时后
 * 关思考重画，8 个节点只剩 2 根箭头（其中一根 4px 还画反了），severe 反而降到 3，
 * 「新版更差退回旧版」没有触发，用户拿到的是缺线的那版。两张 SVG 取自现场文档原文。
 */
describe('validateSvgGeometry 连线大面积漏画 / 箭头过短（会话 7ece4db7）', () => {
  const defs = '<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker></defs>';
  const redrawn = `<svg viewBox="0 0 680 502" width="100%" style="max-width:680px;display:block;margin:0 auto" role="img" xmlns="http://www.w3.org/2000/svg">${defs}
<g style="font-family:var(--font-body)">
<g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1">
<rect x="20" y="30" width="96" height="44" rx="8"/><rect x="256" y="30" width="80" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--warn) 24%, var(--card));stroke:var(--warn);stroke-width:1">
<rect x="156" y="20" width="104" height="64" rx="8"/><rect x="376" y="20" width="104" height="64" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--ok) 40%, var(--card));stroke:var(--ok);stroke-width:1"><rect x="520" y="30" width="96" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--danger) 24%, var(--card));stroke:var(--danger);stroke-width:1"><rect x="156" y="140" width="104" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1"><rect x="376" y="140" width="104" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--accent) 24%, var(--card));stroke:var(--accent);stroke-width:1"><rect x="292" y="260" width="96" height="44" rx="8"/></g>
<g style="font-size:13px;fill:var(--text-strong);text-anchor:middle" dominant-baseline="central">
<text x="68" y="52">申请退款</text><text x="208" y="52">符合退款政策？</text><text x="296" y="52">审核</text><text x="428" y="52">审核通过？</text>
<text x="568" y="52">退款成功</text><text x="208" y="162">拒绝申请</text><text x="428" y="162">需要补充材料？</text><text x="340" y="282">通知用户</text></g>
<g style="font-size:12px;fill:var(--ok);text-anchor:middle" dominant-baseline="central"><text x="138" y="32">是</text><text x="372" y="32">是</text></g>
<g style="font-size:12px;fill:var(--danger)" dominant-baseline="central"><text x="172" y="112">否</text><text x="388" y="112">否</text></g>
<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
<line x1="116" y1="52" x2="156" y2="52"/><line x1="260" y1="52" x2="256" y2="52"/></g>
<g style="fill:none;stroke:var(--muted);stroke-width:1"><line x1="260" y1="52" x2="256" y2="52"/></g>
</g></svg>`;
  const first = `<svg width="100%" viewBox="0 0 680 520" role="img" style="max-width:680px;display:block;margin:0 auto">${defs}
<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
<path d="M100,52 L140,52"/><path d="M279,52 L319,52"/><path d="M359,74 L359,130 L90,130 L90,188"/><path d="M209.5,84 L209.5,140"/>
<path d="M209.5,184 L209.5,270 L350,270 L350,242"/><path d="M146.5,220 L185,220"/><path d="M265,220 L310,220"/><path d="M90,252 L90,308"/>
<path d="M159.5,340 L219.5,340"/><path d="M299.5,340 L339.5,340"/><path d="M90,372 L90,428"/><path d="M90,472 L90,500 L320,500 L320,242"/></g>
<g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1">
<rect x="20" y="30" width="80" height="44" rx="6"/><rect x="319" y="30" width="80" height="44" rx="6"/><rect x="185" y="198" width="80" height="44" rx="6"/><rect x="219.5" y="318" width="80" height="44" rx="6"/></g>
<g style="fill:color-mix(in srgb, var(--ok) 24%, var(--card));stroke:var(--ok);stroke-width:1"><rect x="310" y="198" width="80" height="44" rx="6"/><rect x="339.5" y="318" width="80" height="44" rx="6"/></g>
<g style="fill:color-mix(in srgb, var(--danger) 24%, var(--card));stroke:var(--danger);stroke-width:1"><rect x="169.5" y="140" width="80" height="44" rx="6"/><rect x="50" y="428" width="80" height="44" rx="6"/></g>
<g style="fill:color-mix(in srgb, var(--warn) 24%, var(--card));stroke:var(--warn);stroke-width:1">
<polygon points="209.5,20 279,52 209.5,84 140,52"/><polygon points="90,308 159.5,340 90,372 20.5,340"/></g>
<g style="fill:color-mix(in srgb, var(--warn) 40%, var(--card));stroke:var(--warn);stroke-width:1"><polygon points="90,188 146.5,220 90,252 33.5,220"/></g>
<g style="font-family:var(--font-body);font-size:13px;fill:var(--text-strong);text-anchor:middle;dominant-baseline:central">
<text x="60" y="52">申请退款</text><text x="209.5" y="52">符合退款政策？</text><text x="359" y="52">进入审核</text><text x="209.5" y="162">拒绝申请</text>
<text x="90" y="220">审核通过？</text><text x="225" y="220">退款成功</text><text x="350" y="220">通知用户</text><text x="90" y="340">需要补充材料？</text>
<text x="259.5" y="340">通知补充</text><text x="379.5" y="340">重新审核</text><text x="90" y="450">拒绝退款</text></g>
</svg>`;
  const severe = (svg: string) => validateSvgGeometry(svg).filter(issue => issue.severe);

  test('重画版：连线大面积漏画 + 4px 箭头都判 severe，并点名没连线的节点', () => {
    const issues = severe(redrawn);
    const missing = issues.filter(issue => issue.kind === 'node-isolated');
    expect(missing.length).toBeGreaterThanOrEqual(4);
    expect(missing[0].description).toContain('连线大面积漏画');
    expect(missing.some(issue => issue.description.includes('「需要补充材料？」'))).toBe(true);
    expect(missing.some(issue => issue.description.includes('「拒绝申请」'))).toBe(true);
    expect(issues.some(issue => issue.kind === 'connector-too-short' && issue.description.includes('只有 4px'))).toBe(true);
  });

  test('缺线的重画版 severe 严格多于连线齐全的第一版：「新版更差退回旧版」能触发', () => {
    expect(severe(redrawn).length).toBeGreaterThan(severe(first).length);
  });

  test('连线齐全的第一版不报漏画 / 过短', () => {
    const kinds = validateSvgGeometry(first).map(issue => issue.kind);
    expect(kinds).not.toContain('connector-too-short');
    expect(validateSvgGeometry(first).some(issue => issue.description.includes('连线大面积漏画'))).toBe(false);
  });
});

/**
 * 2026-11-26 会话 94266bd2 订单支付流程图（两张 SVG 取自现场文档原文）：
 * 第一版排版正常，却被误判 4 处 severe（框内文字被当成压框、回退折线被当成斜线穿字），
 * 打回重画；重画版菱形里的箭头扎回菱形中心、「支付失败」一根线没连，只查出 1 处，
 * 「新版更差退回旧版」没触发，用户拿到的是重画版。
 */
describe('validateSvgGeometry 订单支付图误报 / 漏报（会话 94266bd2）', () => {
  const defs = '<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker></defs>';
  const text = '<g style="font-family:var(--font-body);font-size:13px;font-weight:400;fill:var(--text-strong);text-anchor:middle;dominant-baseline:central">';
  const first = `<svg viewBox="0 0 680 230" width="100%">${defs}
<g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1">
<rect x="20" y="30" width="80" height="44" rx="8"/><rect x="146" y="30" width="89" height="44" rx="8"/><rect x="281" y="30" width="102" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--ok) 24%, var(--card));stroke:var(--ok);stroke-width:1"><rect x="579" y="30" width="80" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--warn) 40%, var(--card));stroke:var(--warn);stroke-width:1"><path d="M481,20 L533,52 L481,84 L429,52 Z"/></g>
<g style="fill:color-mix(in srgb, var(--danger) 24%, var(--card));stroke:var(--danger);stroke-width:1"><rect x="401" y="140" width="160" height="44" rx="8"/></g>
${text}<text x="60" y="52">提交订单</text><text x="190.5" y="52">生成支付单</text><text x="332" y="52">选择支付方式</text>
<text x="481" y="52">支付处理</text><text x="619" y="52">支付完成</text><text x="481" y="162">支付失败 · 提示失败</text></g>
<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
<path d="M100,52 L146,52"/><path d="M235,52 L281,52"/><path d="M383,52 L429,52"/><path d="M533,52 L579,52"/>
<path d="M481,84 L481,140"/><path d="M481,184 L481,208 L332,208 L332,74"/></g>
<g style="font-family:var(--font-body);font-size:12px;text-anchor:middle;dominant-baseline:central"><text x="556" y="32" style="fill:var(--ok)">成功</text></g>
<g style="font-family:var(--font-body);font-size:12px;text-anchor:start;dominant-baseline:central"><text x="497" y="112" style="fill:var(--danger)">失败</text></g>
</svg>`;
  const redrawn = `<svg viewBox="0 0 680 280" width="100%">${defs}
<g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1">
<rect x="20" y="30" width="88" height="44" rx="8"/><rect x="140" y="30" width="102" height="44" rx="8"/><rect x="274" y="30" width="115" height="44" rx="8"/>
<rect x="421" y="30" width="115" height="44" rx="8"/><rect x="570" y="30" width="88" height="44" rx="8"/><rect x="295" y="140" width="88" height="44" rx="8"/>
<rect x="150" y="140" width="115" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--ok) 24%, var(--card));stroke:var(--ok);stroke-width:1"><rect x="20" y="140" width="88" height="44" rx="8"/></g>
<g style="fill:color-mix(in srgb, var(--warn) 40%, var(--card));stroke:var(--warn);stroke-width:1"><path d="M614,92 L670,124 L614,156 L558,124 Z"/></g>
<g style="fill:color-mix(in srgb, var(--danger) 24%, var(--card));stroke:var(--danger);stroke-width:1"><rect x="530" y="216" width="120" height="44" rx="8"/></g>
${text}<text x="64" y="52">提交订单</text><text x="191" y="52">生成支付单</text><text x="331.5" y="52">选择支付方式</text>
<text x="478.5" y="52">跳转支付网关</text><text x="614" y="52">支付处理</text><text x="339" y="162">支付成功</text>
<text x="207.5" y="162">更新订单状态</text><text x="64" y="162">支付完成</text><text x="590" y="238">支付失败</text></g>
<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
<path d="M108,52 L140,52"/><path d="M242,52 L274,52"/><path d="M389,52 L421,52"/><path d="M536,52 L570,52"/>
<path d="M614,92 L614,124"/><path d="M558,124 L383,124 L383,140"/><path d="M295,162 L265,162"/><path d="M150,162 L108,162"/></g>
<g style="font-family:var(--font-body);font-size:12px;text-anchor:middle;dominant-baseline:central"><text x="614" y="104" style="fill:var(--ok)">成功</text></g>
</svg>`;
  const severe = (svg: string) => validateSvgGeometry(svg).filter(issue => issue.severe);

  test('第一版不再误报：框内留白 12px 的文字不算压框，回退折线按真实折线段判压线', () => {
    expect(severe(first)).toEqual([]);
  });

  test('框宽不到文字宽 1.4 倍、但文字收在框内（四边留白 ≥2px）的仍算框内文字', () => {
    const svg = makeSvg('<rect x="146" y="30" width="89" height="44" rx="8"/>'
      + '<text x="190.5" y="52" text-anchor="middle" dominant-baseline="central" font-size="13">生成支付单</text>');
    expect(validateSvgGeometry(svg).filter(issue => issue.kind === 'text-rect-overlap')).toEqual([]);
  });

  test('文字真的伸出框边仍报压框', () => {
    const svg = makeSvg('<rect x="150" y="30" width="60" height="44" rx="8"/>'
      + '<text x="180" y="52" text-anchor="middle" dominant-baseline="central" font-size="13">生成支付单</text>');
    expect(validateSvgGeometry(svg).some(issue => issue.kind === 'text-rect-overlap')).toBe(true);
  });

  test('path 折线逐段判压线：标签贴着中间那段竖线才报；首尾连线会穿过、真实折线不经过的不报', () => {
    const line = '<path d="M480,658 L510,658 L510,470 L240,470" marker-end="url(#arrow)" fill="none"/>';
    const near = validateSvgGeometry(makeSvg(`${line}<text x="512" y="604" font-size="12">重试次数</text>`, 680, 700));
    expect(near.some(issue => issue.kind === 'text-line-overlap')).toBe(true);
    const far = validateSvgGeometry(makeSvg(`${line}<text x="360" y="580" text-anchor="middle" font-size="12">说明</text>`, 680, 700));
    expect(far.some(issue => issue.kind === 'text-line-overlap')).toBe(false);
  });

  test('一个 path 里多段（M…L… M…L…）分段解析，不凭空连出段间的线', () => {
    const svg = makeSvg('<path d="M40,40 L120,40 M300,300 L380,300" marker-end="url(#arrow)" fill="none"/>'
      + '<text x="200" y="170" text-anchor="middle" font-size="12">中间</text>', 680, 400);
    expect(validateSvgGeometry(svg).some(issue => issue.kind === 'text-line-overlap')).toBe(false);
  });

  test('重画版：箭头扎回菱形内部、「支付失败」孤立都判 severe', () => {
    const kinds = severe(redrawn).map(issue => issue.kind);
    expect(kinds).toContain('connector-self-loop');
    expect(kinds).toContain('node-isolated');
  });

  test('重画版 severe 严格多于第一版：「新版更差退回旧版」能触发', () => {
    expect(severe(redrawn).length).toBeGreaterThan(severe(first).length);
  });

  test('闭合 path 画的菱形算节点：终点贴边检查能看到它', () => {
    const svg = makeSvg('<path d="M200,20 L260,52 L200,84 L140,52 Z"/><text x="200" y="52" text-anchor="middle">判定</text>'
      + '<line x1="60" y1="52" x2="132" y2="52" marker-end="url(#arrow)"/>');
    expect(validateSvgGeometry(svg).some(issue => issue.kind === 'connector-endpoint-off-node')).toBe(true);
  });

  test('漏斗图的梯形层（闭合 path、不是菱形）不算节点：旁注引出线不判悬空', () => {
    const svg = makeSvg('<path d="M40,56 L380,56 L350,128 L70,128 Z"/><text x="210" y="82" text-anchor="middle">提交订单</text>'
      + '<path d="M70,132 L350,132 L325,204 L95,204 Z"/><text x="210" y="158" text-anchor="middle">成功调起支付</text>'
      + '<g style="fill:none;stroke:var(--muted)"><line x1="350" y1="130" x2="390" y2="130"/><line x1="325" y1="206" x2="390" y2="206"/></g>'
      + '<text x="404" y="130">流失 1528 单</text>', 680, 300);
    expect(validateSvgGeometry(svg).filter(issue => issue.kind === 'connector-dangling-end')).toEqual([]);
  });

  test('残差旁路线接一段单独的箭头回到节点：是入边，不判扎回节点', () => {
    const svg = makeSvg('<rect x="40" y="96" width="200" height="44" rx="8"/><text x="140" y="118" text-anchor="middle">位置编码</text>'
      + '<rect x="40" y="248" width="200" height="44" rx="8"/><text x="140" y="270" text-anchor="middle">Add &amp; Norm</text>'
      + '<rect x="40" y="172" width="200" height="44" rx="8"/><text x="140" y="194" text-anchor="middle">多头自注意力</text>'
      + '<g style="fill:none;stroke:var(--muted)" marker-end="url(#arrow)"><line x1="140" y1="140" x2="140" y2="172"/><line x1="140" y1="216" x2="140" y2="248"/></g>'
      + '<g style="fill:none;stroke:var(--muted)"><polyline points="240,118 300,118 300,270 240,270"/></g>'
      + '<g style="fill:none;stroke:var(--muted)" marker-end="url(#arrow)"><line x1="240" y1="270" x2="168" y2="270"/></g>', 680, 320);
    expect(validateSvgGeometry(svg).filter(issue => issue.kind === 'connector-self-loop')).toEqual([]);
  });
});

describe('validateSvgGeometry 判定菱形与「是 / 否」标签（2026-11-26 诊断包 fef1484c）', () => {
  const ARROW_G = '<g style="fill:none;stroke:var(--muted)" marker-end="url(#arrow)">';
  const NODE_G = '<g text-anchor="middle" dominant-baseline="central" style="font-size:13px">';
  const LABEL_G = '<g text-anchor="middle" dominant-baseline="central" style="font-size:12px">';
  // 规范画法：输入 → 菱形「密码正确？」，是 → 进入首页（向右），否 → 提示错误（向下）。
  const flow = (options: {
    lines?: string;
    labels?: string;
  } = {}) => makeSvg(`
    <rect x="20" y="30" width="100" height="44" rx="8"/>
    <polygon points="220,20 280,52 220,84 160,52"/>
    <rect x="340" y="30" width="100" height="44" rx="8"/>
    <rect x="170" y="160" width="100" height="44" rx="8"/>
    ${ARROW_G}${options.lines ?? `
      <line x1="120" y1="52" x2="160" y2="52"/>
      <line x1="280" y1="52" x2="340" y2="52"/>
      <line x1="220" y1="84" x2="220" y2="160"/>`}
    </g>
    ${NODE_G}
      <text x="70" y="52">输入密码</text>
      <text x="220" y="52">密码正确？</text>
      <text x="390" y="52">进入首页</text>
      <text x="220" y="182">提示错误</text>
    </g>
    ${LABEL_G}${options.labels ?? `
      <text x="310" y="32">是</text>
      <text x="236" y="122" text-anchor="start">否</text>`}
    </g>
  `);
  const kinds = (svg: string) => validateSvgGeometry(svg)
    .filter(issue => issue.kind === 'decision-branch-missing'
      || issue.kind === 'decision-port-reused'
      || issue.kind === 'branch-label-misplaced');

  test('规范画法：入边 1 条、出边 2 条、是 / 否各挂在出边旁 → 不报', () => {
    expect(kinds(flow())).toEqual([]);
  });

  test('入边与「否」出边复用左顶点 → decision-port-reused，并建议改走空闲顶点', () => {
    const issues = kinds(flow({
      lines: `
        <line x1="120" y1="52" x2="160" y2="52"/>
        <line x1="280" y1="52" x2="340" y2="52"/>
        <path d="M160,52 L140,52 L140,182 L170,182"/>`,
      labels: `
        <text x="310" y="32">是</text>
        <text x="152" y="122" text-anchor="start">否</text>`,
    }));
    const reused = issues.filter(issue => issue.kind === 'decision-port-reused');
    expect(reused).toHaveLength(1);
    expect(reused[0]).toMatchObject({ severe: true });
    expect(reused[0].description).toContain('共用了菱形左顶点');
    expect(reused[0].briefHint).toContain('把「否」对应节点移到上方并从上顶点接红色虚线');
  });

  test('左顶点只作输入，「是」走下顶点、「否」走上顶点 → 不报端口复用', () => {
    const svg = flow({ lines: `
      <line x1="120" y1="52" x2="160" y2="52"/>
      <line x1="220" y1="84" x2="220" y2="160"/>
      <path d="M220,20 L220,8 L390,8 L390,30"/>` });
    expect(kinds(svg).filter(issue => issue.kind === 'decision-port-reused')).toEqual([]);
  });

  test('现场：菱形没有入边（前一步没连过来）→ decision-branch-missing', () => {
    const issues = kinds(flow({ lines: `
      <line x1="280" y1="52" x2="340" y2="52"/>
      <line x1="220" y1="84" x2="220" y2="160"/>` }));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'decision-branch-missing', severe: true });
    expect(issues[0].description).toContain('密码正确？');
    expect(issues[0].description).toContain('没有入边');
  });

  test('菱形只画了一条出边 → decision-branch-missing，且挂不上的「否」也报', () => {
    const issues = kinds(flow({ lines: `
      <line x1="120" y1="52" x2="160" y2="52"/>
      <line x1="280" y1="52" x2="340" y2="52"/>` }));
    expect(issues.find(issue => issue.kind === 'decision-branch-missing')?.description).toContain('只有 1 条出边');
    expect(issues.some(issue => issue.kind === 'branch-label-misplaced' && issue.description.includes('「否」'))).toBe(true);
  });

  test('现场：「是」写在菱形顶尖内部 → branch-label-misplaced', () => {
    const issues = kinds(flow({ labels: `
      <text x="220" y="28">是</text>
      <text x="236" y="122" text-anchor="start">否</text>` }));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'branch-label-misplaced', severe: true });
    expect(issues[0].description).toContain('菱形内部');
  });

  test('现场：「是」贴着菱形的入边 → branch-label-misplaced（入边）', () => {
    const issues = kinds(flow({ labels: `
      <text x="140" y="32">是</text>
      <text x="236" y="122" text-anchor="start">否</text>` }));
    expect(issues).toHaveLength(1);
    expect(issues[0].description).toContain('入边');
  });

  test('长标签「否（重试）」按公式左对齐放在竖线右侧 → 不报（按外框算距离）', () => {
    expect(kinds(flow({ labels: `
      <text x="310" y="32">是</text>
      <text x="236" y="122" text-anchor="start">否（重试）</text>` }))).toEqual([]);
  });

  test('没有菱形的图（状态机「成功 / 失败」转移）不查', () => {
    const svg = makeSvg(`
      <rect x="20" y="30" width="100" height="44" rx="8"/>
      <rect x="200" y="30" width="100" height="44" rx="8"/>
      <rect x="200" y="160" width="100" height="44" rx="8"/>
      ${ARROW_G}<line x1="120" y1="52" x2="200" y2="52"/><line x1="120" y1="60" x2="200" y2="170"/></g>
      ${NODE_G}<text x="70" y="52">待支付</text><text x="250" y="52">已支付</text><text x="250" y="182">已取消</text></g>
      ${LABEL_G}<text x="400" y="300">成功</text></g>
    `);
    expect(kinds(svg)).toEqual([]);
  });

  test('闭合 path 画的菱形同样检查', () => {
    const svg = flow().replace('<polygon points="220,20 280,52 220,84 160,52"/>', '<path d="M220,20 L280,52 L220,84 L160,52 Z"/>');
    expect(kinds(svg)).toEqual([]);
    const missingIn = svg.replace('<line x1="120" y1="52" x2="160" y2="52"/>', '');
    expect(kinds(missingIn).map(issue => issue.kind)).toEqual(['decision-branch-missing']);
  });
});

describe('validateSvgGeometry 文字互叠的修改建议按图型给（2026-11-26 诊断包 fef1484c）', () => {
  test('流程图节点名叠字：建议拉开节点，不提组合图规则', () => {
    const svg = makeSvg('<text x="100" y="50" text-anchor="middle">验证密码</text><text x="96" y="50" text-anchor="middle">密码正确？</text>');
    const overlap = validateSvgGeometry(svg).find(issue => issue.kind === 'text-text-overlap');
    expect(overlap?.description).toContain('把节点拉开');
    expect(overlap?.description).not.toContain('组合图');
  });

  test('数据图叠字：仍给组合图避让规则', () => {
    const svg = `<svg viewBox="0 0 520 360" data-chart="combo"><text x="100" y="50" text-anchor="middle">78元</text><text x="96" y="50" text-anchor="middle">1.8万单</text></svg>`;
    const overlap = validateSvgGeometry(svg).find(issue => issue.kind === 'text-text-overlap');
    expect(overlap?.description).toContain('组合图标签避让');
  });
});

/**
 * 2026-11-27 会话 b5b5f7d0：登录图「密码正确？」的「是」出边从下顶点直穿「密码错误 · 计数+1」，
 * 检查报了，但委派反馈只剩「连线从无关节点中间穿过」，两轮重画同一个结构；最终版「是」压在
 * 错误框上边线上，被当成错误框的标签漏报。
 */
describe('登录图连线直穿错误框（2026-11-27 会话 b5b5f7d0）', () => {
  test('穿节点问题点名起止节点与被穿节点，并指出共用顶点的改法', () => {
    const through = validateSvgGeometry(LOGIN_THROUGH_NODE_SVG).filter(issue => issue.kind === 'connector-through-node');
    expect(through).toHaveLength(1);
    expect(through[0].briefHint).toContain('「密码正确？」→「是否锁定？」的连线从「密码错误 · 计数+1」中间穿过');
    expect(through[0].briefHint).toContain('同一个顶点');
    expect(through[0].briefHint).not.toMatch(/\d{2,}/);
    // 出图模型的修复提示只看 description：同样带上节点名。
    expect(through[0].description).toContain('「密码错误 · 计数+1」');
  });

  test('委派反馈用 briefHint 单独成条，不再只有泛泛一句', () => {
    const issues = validateSvgGeometry(LOGIN_THROUGH_NODE_SVG).filter(issue => issue.severe);
    const feedback = formatGeometryIssuesForBrief({ documentPath: 'doc', issues }, '用户登录流程（cv_1）');
    expect(feedback).toContain('「密码正确？」→「是否锁定？」的连线从「密码错误 · 计数+1」中间穿过');
    expect(feedback).not.toContain('连线从无关节点中间穿过');
  });

  test('「是」压在别的节点框边线上：不当成框内标签豁免', () => {
    const issues = validateSvgGeometry(LOGIN_THROUGH_NODE_SVG);
    expect(issues.some(issue => issue.kind === 'text-rect-overlap' && issue.description.includes('「是」'))).toBe(true);
  });

  test('分支标签收在框内（四边留白）仍算框内文字；框里没有别的标签时照旧豁免', () => {
    const inside = makeSvg(`
      <rect x="40" y="40" width="120" height="44" rx="8"/>
      <text x="100" y="62" text-anchor="middle" dominant-baseline="central">是</text>
    `);
    expect(validateSvgGeometry(inside).filter(issue => issue.kind === 'text-rect-overlap')).toHaveLength(0);
  });

  test('穿节点但不共用顶点：只给绕开的通用改法', () => {
    const svg = makeSvg(
      node(40, 20, '提交') + node(40, 120, '审核') + node(40, 220, '归档') + node(300, 20, '通知')
      + arrow('100,64 100,220') + arrow('160,42 300,42'),
      600, 600,
    );
    const through = validateSvgGeometry(svg).find(issue => issue.kind === 'connector-through-node');
    expect(through?.briefHint).toBe('「提交」→「归档」的连线从「审核」中间穿过：请让这条线绕开「审核」，或调整节点位置');
  });
});

/**
 * 2026-12-08 诊断包 8425f413「新员工入职报到到上线流程」：「签劳动合同」→「领取电脑与工位」的绕行竖线
 * x=620 先从终点框（x 517–639）中间穿过、再绕到它底边接入，同时离「限期补交材料」右边（x=619.34）
 * 只有 0.66px。原判据整条跳过首尾节点、且框内缩 4px 再判，两处都漏报。用户口径：线和框可以离得近，
 * 但不能贴上，也不能重叠。坐标取自现场 cv_63fe638a…。
 */
describe('入职流程图绕行线穿过终点框、贴着分支框（2026-12-08 诊断包 8425f413）', () => {
  const box = (x: number, y: number, w: number, label: string) =>
    `<rect x="${x}" y="${y}" width="${w}" height="44" rx="8" style="fill:#dbeafe;stroke:#3b82f6;stroke-width:0.5"/>`
    + `<text x="${x + w / 2}" y="${y + 22}" text-anchor="middle" dominant-baseline="central">${label}</text>`;
  const DETOUR = '578,74 578,110 620,110 620,330 578,330 578,298';
  const onboardingSvg = (detour: string) => makeSvg(
    box(20, 30, 80, '报到签到') + box(169.67, 30, 80, '资料核验')
    + '<polygon points="390.34,20 461.34,52 390.34,84 319.34,52" style="fill:#eff6ff;stroke:#3b82f6"/>'
    + '<text x="390.34" y="52" text-anchor="middle" dominant-baseline="central">资料齐全？</text>'
    + box(531, 30, 94, '签劳动合同') + box(329.34, 140, 122, '签承诺书先入职') + box(511.34, 140, 108, '限期补交材料')
    + box(517, 254, 122, '领取电脑与工位') + box(334.33, 254, 108, '开通账号权限') + box(137.66, 254, 122, '入职培训与交接')
    + '<g style="fill:none;stroke:#3b82f6" marker-end="url(#arrow)">'
    + '<path d="M100 52 L169.67 52"/><path d="M249.67 52 L319.34 52"/><path d="M461.34 52 L531 52"/>'
    + `<polyline points="${detour}"/>`
    + '<path d="M517 276 L442.33 276"/><path d="M334.33 276 L259.66 276"/>'
    + '<path d="M390.34 84 L390.34 140"/><path d="M451.34 162 L511.34 162"/>'
    + '</g>'
    + '<g style="fill:none;stroke:#dc2626" marker-end="url(#arrow)">'
    + '<polyline points="565.34,184 565.34,208 209.67,208 209.67,74" style="stroke-dasharray: 4 3"/>'
    + '</g>',
    680, 360,
  );
  const routingIssues = (svg: string) => validateSvgGeometry(svg)
    .filter(issue => issue.kind === 'connector-through-node' || issue.kind === 'connector-hugs-node');

  test('绕行线穿过自己的终点框「领取电脑与工位」→ connector-through-node', () => {
    const through = routingIssues(onboardingSvg(DETOUR)).filter(issue => issue.kind === 'connector-through-node');
    expect(through).toHaveLength(1);
    expect(through[0].severe).toBe(true);
    expect(through[0].description).toContain('x=517 y=254');
    expect(through[0].description).toContain('终点框');
    expect(through[0].briefHint).toContain('「签劳动合同」→「领取电脑与工位」的连线先从「领取电脑与工位」中间穿过');
  });

  test('同一条竖线离「限期补交材料」右边 0.66px → connector-hugs-node', () => {
    const hugs = routingIssues(onboardingSvg(DETOUR)).filter(issue => issue.kind === 'connector-hugs-node');
    expect(hugs).toHaveLength(1);
    expect(hugs[0].severe).toBe(true);
    expect(hugs[0].description).toContain('x=511.34 y=140');
    expect(hugs[0].briefHint).toContain('紧贴着「限期补交材料」的边框');
  });

  test('改走终点框外侧（离框 16px）、从侧边接入后不再报', () => {
    expect(routingIssues(onboardingSvg('578,74 578,110 655,110 655,276 639,276'))).toHaveLength(0);
  });
});

describe('isSvgOnlyWidgetDocument（2026-12-03：HTML 卡片不进 SVG 几何校验）', () => {
  // 引擎 wrap.ts 的真实形态：body 里先放桥接脚本 / 样式，再放 widget 代码。
  const wrap = (bodyClass: string, content: string) => `<html><head><style>
.svg-widget{display:grid;place-items:center}.svg-widget>svg{max-width:100%}
</style></head><body${bodyClass}><script>(()=>{})();</script>${content}</body></html>`;

  test('纯 SVG widget（body 带 svg-widget 类）→ 校验', () => {
    expect(isSvgOnlyWidgetDocument(wrap(' class="svg-widget"', '<svg viewBox="0 0 680 200"></svg>'))).toBe(true);
  });

  test('HTML 卡片里内联 12px 小图标 → 不校验', () => {
    const card = '<h2 class="sr-only">资讯</h2><ul><li><svg width="12" height="12"><path d="M0 0h12v12z"/></svg>标题</li></ul>';
    expect(isSvgOnlyWidgetDocument(wrap('', card))).toBe(false);
  });

  test('没有 body 的片段：以块级标签开头不算纯 SVG，以 <svg> 开头才算', () => {
    expect(isSvgOnlyWidgetDocument('<div><svg width="12"></svg>标题</div>')).toBe(false);
    expect(isSvgOnlyWidgetDocument('<style>a{}</style><svg viewBox="0 0 680 200"></svg>')).toBe(true);
  });
});
