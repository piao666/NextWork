/**
 * Conservative checks for weekly SVG Gantt charts (diagnostic session 54a445fe).
 * Only inspect a uniform W1…Wn axis and unambiguous labeled rows.
 * Do not infer schedules, change durations, or inspect ordinary bar charts.
 */
type Box = { x: number; y: number; w: number; h: number };
type GanttText = { content: string; bbox: Box; x: number; y: number };

export const GanttIssueKind = {
  LabelMissing: 'gantt-label-missing',
  OutsideTimeline: 'gantt-outside-timeline',
} as const;

export type GanttLayoutIssue = {
  kind: typeof GanttIssueKind[keyof typeof GanttIssueKind];
  severe: boolean;
  description: string;
  briefHint: string;
};

export type GanttLayoutInput = {
  brief: string;
  title?: string;
  texts: GanttText[];
  rects: Box[];
};

const GANTT_TYPE_RE = /甘特|\bgantt\b/i;
const WEEK_RE = /^(?:W|Week\s*)(\d+)$/i;
const ALIGN_TOLERANCE = 4;
const LABEL_GAP = 20;
const centerY = (text: GanttText): number => text.bbox.y + text.bbox.h / 2;

export const findGanttLayoutIssues = (input: GanttLayoutInput): GanttLayoutIssue[] => {
  const typeLine = /图型\s*[:：]\s*([^\n]+)/.exec(input.brief)?.[1];
  if (!GANTT_TYPE_RE.test(typeLine ?? [input.title, input.brief].join('\n'))) return [];
  const weeks = input.texts.flatMap(text => {
    const match = WEEK_RE.exec(text.content.trim());
    return match ? [{ text, week: Number(match[1]), x: text.bbox.x + text.bbox.w / 2 }] : [];
  }).sort((a, b) => a.week - b.week);
  if (weeks.length < 3) return [];
  const unit = weeks[1].x - weeks[0].x;
  if (unit <= 0 || weeks.some((week, index) =>
    week.week !== weeks[0].week + index
    || Math.abs(week.x - weeks[0].x - index * unit) > ALIGN_TOLERANCE
    || Math.abs(centerY(week.text) - centerY(weeks[0].text)) > ALIGN_TOLERANCE)) return [];
  const left = weeks[0].x - unit / 2;
  const right = weeks[weeks.length - 1].x + unit / 2;
  const headerBottom = Math.max(...weeks.map(week => week.text.bbox.y + week.text.bbox.h));
  const rows = input.texts.filter(text => text.bbox.x + text.bbox.w <= left - ALIGN_TOLERANCE
    && text.bbox.y > headerBottom);
  // Reject backgrounds, header cells, and row bands; accept short task bars as well.
  const bars = input.rects.filter(rect => rect.h >= 12 && rect.h <= 40
    && rect.y > headerBottom && rect.x >= left - unit / 2
    && rect.x < right && rect.w < right - left - ALIGN_TOLERANCE);
  const issues: GanttLayoutIssue[] = [];
  for (const bar of bars) {
    const rowLabels = rows.filter(text => centerY(text) >= bar.y && centerY(text) <= bar.y + bar.h);
    // Ambiguous multi-line labels and multiple bars in a row need richer association: skip.
    if (rowLabels.length !== 1 || bars.some(other => other !== bar
      && Math.abs(other.y - bar.y) < Math.max(other.h, bar.h))) continue;
    const row = rowLabels[0];
    const label = input.texts.some(text => text !== row
      && rows.every(other => other === row
        || Math.abs(centerY(text) - centerY(row)) + ALIGN_TOLERANCE
          < Math.abs(centerY(text) - centerY(other)))
      && Math.abs(centerY(text) - centerY(row)) <= bar.h + LABEL_GAP
      && text.bbox.x >= left - ALIGN_TOLERANCE
      && text.bbox.x <= bar.x + bar.w + LABEL_GAP
      && text.bbox.x + text.bbox.w >= bar.x - LABEL_GAP);
    if (!label) {
      const hint = '阶段「' + row.content + '」的时间条缺少可见标签。保留起止时间；条内写任务短标签，短条放不下时贴条外置，不能只保留左侧阶段名或 tooltip。';
      issues.push({ kind: GanttIssueKind.LabelMissing, severe: true, description: hint, briefHint: hint });
    }
    if (bar.x < left - ALIGN_TOLERANCE || bar.x + bar.w > right + ALIGN_TOLERANCE) {
      const hint = '阶段「' + row.content + '」的时间条超出周次轴。按同一周宽映射起止时间，不要为了塞字延长任务条。';
      issues.push({ kind: GanttIssueKind.OutsideTimeline, severe: true, description: hint, briefHint: hint });
    }
  }
  return issues;
};
