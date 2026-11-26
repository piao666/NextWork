export const CurrentTaskDockPosition = {
  None: 'none',
  Top: 'top',
  Bottom: 'bottom',
} as const;

export type CurrentTaskDockPosition =
  typeof CurrentTaskDockPosition[keyof typeof CurrentTaskDockPosition];

// Direction of the visible list content, not the scrollbar.
export const CurrentTaskScrollDirection = {
  None: 'none',
  Up: 'up',
  Down: 'down',
} as const;

export type CurrentTaskScrollDirection =
  typeof CurrentTaskScrollDirection[keyof typeof CurrentTaskScrollDirection];

export const CurrentTaskDockScope = {
  Agent: 'agent',
  Section: 'section',
} as const;

export const CurrentTaskDockSection = {
  Pinned: 'pinned',
  MyTasks: 'my-tasks',
} as const;

export const CURRENT_TASK_DOCK_GAP = 4;
export const CURRENT_TASK_DOCK_HEADER_HEIGHT = 26;

interface VerticalBounds {
  top: number;
  bottom: number;
}

export const resolveCurrentTaskScrollDirection = (
  previousScrollTop: number,
  scrollTop: number,
  previousDirection: CurrentTaskScrollDirection,
): CurrentTaskScrollDirection => {
  // Increasing scrollTop moves the list content upward on screen.
  if (scrollTop > previousScrollTop) return CurrentTaskScrollDirection.Up;
  if (scrollTop < previousScrollTop) return CurrentTaskScrollDirection.Down;
  return previousDirection;
};

export const resolveCurrentTaskDockPosition = (
  taskBounds: VerticalBounds,
  viewportBounds: VerticalBounds,
  direction: CurrentTaskScrollDirection,
): CurrentTaskDockPosition => {
  // Use only the scroll viewport, not sticky header edges: docking changes
  // those edges and can otherwise trigger early docking or a one-frame flash.
  // Dock as soon as either edge crosses the viewport, not after the entire
  // row leaves it. A fully contained row (including exact contact) stays put.
  if (direction === CurrentTaskScrollDirection.None
    || viewportBounds.bottom <= viewportBounds.top
    || (taskBounds.top >= viewportBounds.top
      && taskBounds.bottom <= viewportBounds.bottom)) {
    return CurrentTaskDockPosition.None;
  }
  // A row entering from the opposite edge belongs in the list immediately,
  // even while partially clipped. Otherwise it briefly jumps to the dock until
  // its trailing edge arrives, especially when its employee header is visible.
  const intersectsViewport = taskBounds.bottom > viewportBounds.top
    && taskBounds.top < viewportBounds.bottom;
  const isEntering = direction === CurrentTaskScrollDirection.Up
    ? taskBounds.bottom > viewportBounds.bottom
    : taskBounds.top < viewportBounds.top;
  if (intersectsViewport && isEntering) return CurrentTaskDockPosition.None;

  return direction === CurrentTaskScrollDirection.Down
    ? CurrentTaskDockPosition.Bottom
    : CurrentTaskDockPosition.Top;
};

export const resolveCurrentTaskDockPlacement = (
  position: Exclude<CurrentTaskDockPosition, typeof CurrentTaskDockPosition.None>,
  viewport: VerticalBounds,
  taskHeight: number,
  sectionHeader: VerticalBounds | undefined,
  agent: VerticalBounds,
  agentHeader: VerticalBounds,
) => {
  const sectionHeaderVisible = !!sectionHeader
    && sectionHeader.top >= viewport.top - 1
    && sectionHeader.bottom + taskHeight + CURRENT_TASK_DOCK_GAP <= viewport.bottom;
  const sectionBottom = sectionHeaderVisible ? sectionHeader.bottom : viewport.top;
  const agentTop = Math.max(sectionBottom, agentHeader.bottom) + CURRENT_TASK_DOCK_GAP;
  const agentBottom = Math.min(viewport.bottom, agent.bottom) - CURRENT_TASK_DOCK_GAP;
  const withinAgent = agentHeader.bottom > sectionBottom
    && agentHeader.top < viewport.bottom
    && agentBottom - agentTop >= taskHeight;
  const scope = withinAgent ? CurrentTaskDockScope.Agent : CurrentTaskDockScope.Section;
  // A bottom dock outside the employee always carries its own section label;
  // otherwise it would appear to belong to whichever employee is underneath.
  const showSectionHeader = !withinAgent
    && (position === CurrentTaskDockPosition.Bottom || !sectionHeaderVisible);
  const height = taskHeight + (showSectionHeader ? CURRENT_TASK_DOCK_HEADER_HEIGHT + CURRENT_TASK_DOCK_GAP : 0);
  const top = position === CurrentTaskDockPosition.Bottom
    ? (withinAgent ? agentBottom : viewport.bottom - CURRENT_TASK_DOCK_GAP) - height
    : withinAgent ? agentTop : sectionHeaderVisible ? sectionBottom + CURRENT_TASK_DOCK_GAP : viewport.top;

  return { top, height, scope, showSectionHeader };
};
