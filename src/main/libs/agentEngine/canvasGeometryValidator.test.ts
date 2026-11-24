import { describe, expect, test } from 'vitest';

import { CanvasDataLabelGeometry, CanvasLabelGeometry } from '../../../shared/canvas/constants';
import { formatGeometryIssuesForModel, validateSvgGeometry } from './canvasGeometryValidator';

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
const layoutKinds = ['connector-through-node', 'node-overlap', 'node-outside-container'];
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

  test('贴着节点边擦过（在内缩 4px 以内）不算穿', () => {
    expect(layoutIssues(
      node(40, 20, 'A') + node(40, 120, 'B') + node(40, 220, 'C')
      + arrow('42,64 42,220') + arrow('100,164 100,220'),
    ).filter(issue => issue.kind === 'connector-through-node')).toHaveLength(0);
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
