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
  // The caller supplies the stable task area below the owner header.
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

  // The original row's position chooses the dock edge. Movement only tells
  // us whether scrolling has started and whether a clipped row is reentering;
  // reversing the wheel must never send an offscreen row to the opposite edge.
  return taskBounds.top < viewportBounds.top
    ? CurrentTaskDockPosition.Top
    : CurrentTaskDockPosition.Bottom;
};

// Reconstruct the owner's header without the extra CSS offset reserved for a
// section dock. Measuring that shifted header would feed the dock back into its
// own trigger and cause alternating dock/list frames at the employee boundary.
export const resolveCurrentTaskArea = (
  viewport: VerticalBounds,
  sectionHeader: VerticalBounds | undefined,
  agent: VerticalBounds,
  agentHeaderHeight: number,
) => {
  const sectionVisible = !!sectionHeader && sectionHeader.top >= viewport.top - 1
    && sectionHeader.bottom < viewport.bottom;
  const sectionBottom = sectionVisible ? sectionHeader.bottom : viewport.top;
  const headerTop = Math.min(Math.max(agent.top, sectionBottom), agent.bottom - agentHeaderHeight);
  const headerBottom = headerTop + agentHeaderHeight;
  const ownerVisible = headerBottom > sectionBottom && headerTop < viewport.bottom;
  return {
    top: ownerVisible ? headerBottom + CURRENT_TASK_DOCK_GAP
      : sectionVisible ? sectionBottom + CURRENT_TASK_DOCK_GAP : viewport.top,
    bottom: viewport.bottom,
    agentHeader: { top: headerTop, bottom: headerBottom },
  };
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
  const scope = position === CurrentTaskDockPosition.Top && withinAgent
    ? CurrentTaskDockScope.Agent : CurrentTaskDockScope.Section;
  const height = taskHeight;
  const top = position === CurrentTaskDockPosition.Bottom
    ? viewport.bottom - CURRENT_TASK_DOCK_GAP - height
    : withinAgent ? agentTop : sectionHeaderVisible ? sectionBottom + CURRENT_TASK_DOCK_GAP : viewport.top;

  return { top, height, scope };
};
