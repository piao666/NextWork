/** 2026-11-26 诊断包 b765184e 的现场数据，供 widgetDataMarkBounds / widgetLineAnnotateFix / widgetRenderService 测试共用。 */

/**
 * 2026-11-26 诊断包 b765184e「连续 8 天评分 6.0…6.7」现场图 cv_988d190e（原样摘录，去掉了脚本）：
 * 刻度只画到 6.5，第 7、8 天写成 cy=0 / cy=-40，折线冲出 viewBox 顶；circle 全没写 data-x / data-y，
 * 原有比例尺校验 / 程序校正全部跳过，geometry issues=0。
 */
export const SCORE_FIELD_SVG = `<svg width="100%" style="max-width:680px;display:block;margin:0 auto" viewBox="0 0 680 340" role="img" aria-label="连续8天评分趋势折线图，从6.0持续上升到6.7" data-chart="line" data-plot="60 40 640 280">
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/>
    </marker>
  </defs>
  <g style="stroke:var(--border);stroke-width:0.5;stroke-dasharray:4">
    <line x1="60" y1="280" x2="640" y2="280"/>
    <line x1="60" y1="232" x2="640" y2="232"/>
    <line x1="60" y1="184" x2="640" y2="184"/>
    <line x1="60" y1="136" x2="640" y2="136"/>
    <line x1="60" y1="88" x2="640" y2="88"/>
    <line x1="60" y1="40" x2="640" y2="40"/>
  </g>
  <g style="stroke:var(--muted);stroke-width:1">
    <line x1="60" y1="40" x2="60" y2="280"/>
    <line x1="60" y1="280" x2="640" y2="280"/>
  </g>
  <g style="fill:var(--muted);font-size:12px;font-family:var(--font-body)" text-anchor="end">
    <text x="52" y="284">6.0</text>
    <text x="52" y="236">6.1</text>
    <text x="52" y="188">6.2</text>
    <text x="52" y="140">6.3</text>
    <text x="52" y="92">6.4</text>
    <text x="52" y="44">6.5</text>
  </g>
  <text transform="rotate(-90 20 160)" x="20" y="160" text-anchor="middle" dominant-baseline="central" style="fill:var(--muted);font-size:12px;font-family:var(--font-body)">评分</text>
  <g style="fill:var(--muted);font-size:12px;font-family:var(--font-body)" text-anchor="middle">
    <text x="101" y="296">第1天</text>
    <text x="184" y="296">第2天</text>
    <text x="267" y="296">第3天</text>
    <text x="350" y="296">第4天</text>
    <text x="433" y="296">第5天</text>
    <text x="516" y="296">第6天</text>
    <text x="599" y="296">第7天</text>
    <text x="640" y="296">第8天</text>
  </g>
  <text x="350" y="320" text-anchor="middle" style="fill:var(--muted);font-size:12px;font-family:var(--font-body)">日期</text>
  <polyline points="101,280 184,232 267,184 350,136 433,88 516,40 599,0 640,-40" fill="none" stroke="var(--accent-fill)" stroke-width="1.5"/>
  <g style="fill:var(--accent-fill)">
    <circle cx="101" cy="280" r="3"/>
    <circle cx="184" cy="232" r="3"/>
    <circle cx="267" cy="184" r="3"/>
    <circle cx="350" cy="136" r="3"/>
    <circle cx="433" cy="88" r="3"/>
    <circle cx="516" cy="40" r="3"/>
    <circle cx="599" cy="0" r="3"/>
    <circle cx="640" cy="-40" r="3"/>
  </g>
</svg>`;

/** 同一现场主模型写的绘图说明书（原样）。 */
export const SCORE_FIELD_BRIEF = [
  '修改上一张图: 否',
  '用户明确不满: 否',
  '问题：连续8天评分变化趋势',
  '图型：折线图',
  '骨架内容：',
  '- x轴：日期（第1天至第8天）',
  '- y轴：评分（6.0-6.7）',
  '- 数据点：6.0、6.1、6.2、6.3、6.4、6.5、6.6、6.7，折线连接，带数据点标记',
  '- 强调：评分持续上升，第8天达到最高值6.7',
].join('\n');
