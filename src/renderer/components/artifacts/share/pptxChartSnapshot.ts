import type { EChartsOption } from 'echarts';
import { getInstanceByDom } from 'echarts/core';

const CHART_READY_TIMEOUT_MS = 5000;
const CHART_READY_POLL_MS = 16;

export async function freezePptxCharts(
  root: HTMLElement,
  sanitizeSvg: (svg: string) => string | null,
): Promise<void> {
  const elements = Array.from(root.querySelectorAll<HTMLElement>('.chart-node'));
  if (elements.length === 0) return;

  try {
    const deadline = Date.now() + CHART_READY_TIMEOUT_MS;
    while (elements.some(element => !getInstanceByDom(element))) {
      if (Date.now() >= deadline) throw new Error('PPTX charts did not finish initializing');
      await new Promise(resolve => setTimeout(resolve, CHART_READY_POLL_MS));
    }

    for (const element of elements) {
      const chart = getInstanceByDom(element);
      if (!chart) throw new Error('PPTX chart was disposed before export');
      const option = chart.getOption() as EChartsOption;
      const series = Array.isArray(option.series) ? option.series : option.series ? [option.series] : [];
      chart.setOption({
        ...option,
        animation: false,
        series: series.map(item => ({ ...item, animation: false, progressive: 0 })),
      }, { notMerge: true, lazyUpdate: false });
      chart.getZr().flush();
      const svg = sanitizeSvg(chart.renderToSVGString({ useViewBox: true }));
      if (!svg) throw new Error('PPTX chart could not be exported as safe SVG');
      chart.dispose();
      element.innerHTML = svg;
    }
  } finally {
    for (const element of elements) getInstanceByDom(element)?.dispose();
  }
}
