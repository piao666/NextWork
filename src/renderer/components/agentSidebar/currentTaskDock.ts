export const CurrentTaskDockPosition = {
  None: 'none',
  Top: 'top',
  Bottom: 'bottom',
} as const;

export type CurrentTaskDockPosition =
  typeof CurrentTaskDockPosition[keyof typeof CurrentTaskDockPosition];

export const CURRENT_TASK_DOCK_GAP = 4;

interface VerticalBounds {
  top: number;
  bottom: number;
}

export const resolveCurrentTaskDockPosition = (
  taskBounds: VerticalBounds,
  viewportBounds: VerticalBounds,
  visibleTop: number,
): CurrentTaskDockPosition => {
  if (taskBounds.bottom <= Math.max(viewportBounds.top, visibleTop)) {
    return CurrentTaskDockPosition.Top;
  }
  if (taskBounds.top >= viewportBounds.bottom) {
    return CurrentTaskDockPosition.Bottom;
  }
  return CurrentTaskDockPosition.None;
};

export const resolveCurrentTaskTopDockLayout = (
  viewportTop: number,
  pinnedHeaderBottom?: number,
): { top: number; showPinnedHeader: boolean } => {
  if (pinnedHeaderBottom === undefined) {
    return { top: viewportTop, showPinnedHeader: true };
  }
  return {
    top: pinnedHeaderBottom + CURRENT_TASK_DOCK_GAP,
    showPinnedHeader: false,
  };
};
