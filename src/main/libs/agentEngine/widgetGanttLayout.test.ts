import { describe, expect, test } from 'vitest';

import { formatGeometryIssuesForBrief, validateSvgAgainstBrief } from './canvasGeometryValidator';
import { GanttIssueKind } from './widgetGanttLayout';

const BRIEF = '图型：甘特式时间线\n需求评审 W1；开发 W2–W3；联调 W4 前半；测试 W4 后半–W5 前半；灰度 W5 后半；上线 W6';
const text = (x: number, y: number, value: string): string =>
  '<text x="' + x + '" y="' + y + '" text-anchor="middle" dominant-baseline="central" style="font-size:12px">' + value + '</text>';
const ROWS = ['需求评审', '开发', '联调', '测试', '灰度', '上线'];
const STARTS = [180, 256, 408, 446, 522, 560];
const WIDTHS = [76, 152, 38, 76, 38, 76];

// Coordinates from session 54a445fe; fixture is independent of ignored diagnostic files.
const fixture = (labels = false, extra = ''): string => '<svg viewBox="0 0 680 506">'
  + ROWS.map((row, i) => text(218 + 76 * i, 46, 'W' + (i + 1))
    + text(90, 106 + 68 * i, row)
    + '<rect x="' + STARTS[i] + '" y="' + (90 + 68 * i) + '" width="' + WIDTHS[i] + '" height="32"/>'
    + (labels ? text(STARTS[i] + WIDTHS[i] / 2, 106 + 68 * i, row) : '')).join('')
  + extra + '</svg>';
const check = (svg: string, brief = BRIEF) => validateSvgAgainstBrief(svg, { brief })
  .filter(issue => Object.values(GanttIssueKind).some(kind => kind === issue.kind));

describe('weekly Gantt layout guard', () => {
  test('diagnostic-style sparse SVG reports unlabeled integration and testing bars', () => {
    const svg = fixture(false, text(218, 106, '需求冻结') + text(393, 174, '提测')
      + text(370, 140, '接口契约冻结') + text(522, 344, '发布评审')
      + text(545, 412, '灰度达标') + text(621, 480, '稳定性复盘'));
    const issues = check(svg);
    expect(issues.filter(issue => issue.kind === GanttIssueKind.LabelMissing)
      .map(issue => issue.description)).toEqual([
      expect.stringContaining('「联调」'), expect.stringContaining('「测试」'),
      expect.stringContaining('「灰度」'),
    ]);
    expect(issues.every(issue => issue.severe && issue.briefHint)).toBe(true);
    const feedback = formatGeometryIssuesForBrief({ documentPath: 'gantt.svg', issues });
    expect(feedback).toContain('「联调」');
    expect(feedback).toContain('保留起止时间');
  });

  test('accepts in-bar labels and ignores header/row backgrounds and defs', () => {
    const svg = fixture(true, '<rect x="180" y="60" width="456" height="30"/>'
      + '<rect x="180" y="90" width="456" height="32"/>'
      + '<defs><rect x="408" y="226" width="38" height="32"/></defs>');
    expect(check(svg)).toEqual([]);
  });

  test('accepts a short bar label immediately outside or in its own annotation band', () => {
    const svg = fixture(true).replace(text(427, 242, '联调'), text(464, 242, '联调'));
    expect(check(svg)).toEqual([]);
    expect(check(svg.replace(text(464, 242, '联调'), text(427, 264, '联调')))).toEqual([]);
  });

  test('a distant label, a neighboring row, or tooltip cannot fill an empty bar', () => {
    const svg = fixture(true).replace(text(427, 242, '联调'),
      '<title>联调</title>' + text(600, 242, '联调'));
    expect(check(svg)).toEqual([expect.objectContaining({ kind: GanttIssueKind.LabelMissing })]);
  });

  test('reports bars extending beyond either edge without changing the schedule', () => {
    const svg = fixture(true).replace('x="560" y="430" width="76"', 'x="560" y="430" width="100"')
      .replace('x="180" y="90" width="76"', 'x="160" y="90" width="96"');
    expect(check(svg).filter(issue => issue.kind === GanttIssueKind.OutsideTimeline)).toHaveLength(2);
  });

  test('does not impose a new style on ordinary charts, timelines or code briefs', () => {
    for (const brief of ['图型：条形图', '图型：时间线', '<svg/>', '']) {
      expect(check(fixture(), brief)).toEqual([]);
    }
    expect(check(fixture(), '图型：流程图\n备注：以后再做甘特图')).toEqual([]);
  });

  test('skips ambiguous axes, transformed coordinates and hidden content', () => {
    expect(check(fixture().replace('>W3<', '>W8<'))).toEqual([]);
    expect(check(fixture().replace('<svg ', '<svg transform="scale(2)" '))).toEqual([]);
    expect(check(fixture(false, '<g style="display:none">' + text(427, 242, '联调') + '</g>'))).toEqual([]);
  });

  test('data-chart metadata does not bypass Gantt checks', () => {
    const svg = fixture().replace('<svg ', '<svg data-chart="gantt" ');
    expect(check(svg).filter(issue => issue.kind === GanttIssueKind.LabelMissing)).toHaveLength(6);
  });

  test('title can identify an English Gantt chart without a type line', () => {
    const issues = validateSvgAgainstBrief(fixture(), { title: 'Release Gantt', brief: 'Six weeks' });
    expect(issues.filter(issue => issue.kind === GanttIssueKind.LabelMissing)).toHaveLength(6);
  });
});
