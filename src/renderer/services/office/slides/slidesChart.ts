import { BarChart, LineChart, PieChart, RadarChart, ScatterChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';

import { chartOption, type ResolvedData } from '../sheet/sheetChartOption';
import type { ChartDataRef, ChartSpec } from '../sheet/xlsxCharts';

echarts.use([BarChart, LineChart, PieChart, RadarChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, SVGRenderer]);

const cached = (source: ChartDataRef | undefined): ResolvedData => ({
  values: source?.cache ?? [],
  text: (source?.cache ?? []).map(value => (value === null || value === undefined ? '' : String(value))),
  ...(source?.formatCode ? { formatCode: source.formatCode } : {}),
  ...(source?.levels?.length ? { levels: source.levels.map(level => level.map(value => value ?? '')) } : {}),
});

export function renderSlidesChartSvg(
  spec: ChartSpec,
  width: number,
  height: number,
  labels: { chart: string },
): string | undefined {
  const option = chartOption(spec, {
    read: cached,
    seriesName: index => `${labels.chart} ${index + 1}`,
    placeholderTitle: labels.chart,
  });
  if (!option || width <= 0 || height <= 0) return undefined;
  const chart = echarts.init(null, undefined, { renderer: 'svg', ssr: true, width, height });
  try {
    chart.setOption(option, true);
    return chart.renderToSVGString({ useViewBox: true });
  } finally {
    chart.dispose();
  }
}
