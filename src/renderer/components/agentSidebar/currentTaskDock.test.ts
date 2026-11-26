import { describe, expect, test } from 'vitest';

import {
  CURRENT_TASK_DOCK_GAP,
  CURRENT_TASK_DOCK_HEADER_HEIGHT,
  CurrentTaskDockPosition,
  CurrentTaskDockScope,
  CurrentTaskScrollDirection,
  resolveCurrentTaskDockPlacement,
  resolveCurrentTaskDockPosition,
  resolveCurrentTaskScrollDirection,
} from './currentTaskDock';

const viewport = { top: 100, bottom: 500 };
const section = { top: 100, bottom: 126 };
const header = { top: 126, bottom: 160 };
const taskHeight = 30;

describe('current task content movement direction', () => {
  test('content moving down docks at the bottom and content moving up docks at the top, regardless of the exit edge', () => {
    for (const task of [{ top: 70, bottom: 100 }, { top: 500, bottom: 530 }]) {
      expect(resolveCurrentTaskDockPosition(task, viewport, CurrentTaskScrollDirection.Down))
        .toBe(CurrentTaskDockPosition.Bottom);
      expect(resolveCurrentTaskDockPosition(task, viewport, CurrentTaskScrollDirection.Up))
        .toBe(CurrentTaskDockPosition.Top);
    }
  });

  test.each([
    { scrollTop: 120, direction: CurrentTaskScrollDirection.Up, position: CurrentTaskDockPosition.Top },
    { scrollTop: 80, direction: CurrentTaskScrollDirection.Down, position: CurrentTaskDockPosition.Bottom },
  ])('scrollTop=$scrollTop moves content $direction and docks at $position', ({ scrollTop, direction, position }) => {
    const contentDirection = resolveCurrentTaskScrollDirection(100, scrollTop, CurrentTaskScrollDirection.None);
    expect(contentDirection).toBe(direction);
    for (const task of [{ top: 70, bottom: 100 }, { top: 500, bottom: 530 }]) {
      expect(resolveCurrentTaskDockPosition(task, viewport, contentDirection)).toBe(position);
    }
  });

  test('selection alone never docks, even if the selected row is offscreen', () => {
    expect(resolveCurrentTaskDockPosition({ top: 0, bottom: 30 }, viewport, CurrentTaskScrollDirection.None))
      .toBe(CurrentTaskDockPosition.None);
  });

  test.each([
    { top: 161, bottom: 191 },
    { top: 100, bottom: 130 },
    { top: 100.25, bottom: 130.25 },
    { top: 469.75, bottom: 499.75 },
    { top: 470, bottom: 500 },
  ])('keeps a fully visible row in place, including exact boundary contact (%o)', (task) => {
    for (const direction of [CurrentTaskScrollDirection.Down, CurrentTaskScrollDirection.Up]) {
      expect(resolveCurrentTaskDockPosition(task, viewport, direction)).toBe(CurrentTaskDockPosition.None);
    }
  });

  test.each([
    { top: 99.75, bottom: 129.75 },
    { top: 70.25, bottom: 100.25 },
    { top: 470.25, bottom: 500.25 },
    { top: 499.75, bottom: 529.75 },
  ])('docks immediately when either edge crosses the viewport, even by a fraction of a pixel (%o)', (task) => {
    expect(resolveCurrentTaskDockPosition(task, viewport, CurrentTaskScrollDirection.Up)).toBe(CurrentTaskDockPosition.Top);
    expect(resolveCurrentTaskDockPosition(task, viewport, CurrentTaskScrollDirection.Down)).toBe(CurrentTaskDockPosition.Bottom);
    expect(resolveCurrentTaskDockPosition(task, viewport, CurrentTaskScrollDirection.None)).toBe(CurrentTaskDockPosition.None);
  });

  test('does not treat a sticky header edge as the viewport boundary', () => {
    for (const direction of [CurrentTaskScrollDirection.Up, CurrentTaskScrollDirection.Down]) {
      expect(resolveCurrentTaskDockPosition({ top: 130, bottom: 160 }, viewport, direction))
        .toBe(CurrentTaskDockPosition.None);
    }
  });

  test('a direction reversal changes the dock, but resize/data updates do not', () => {
    let direction = resolveCurrentTaskScrollDirection(0, 100, CurrentTaskScrollDirection.None);
    expect(direction).toBe(CurrentTaskScrollDirection.Up);
    direction = resolveCurrentTaskScrollDirection(100, 99, direction);
    expect(direction).toBe(CurrentTaskScrollDirection.Down);
    expect(resolveCurrentTaskScrollDirection(99, 99, direction)).toBe(direction);
  });

  test('does not dock when there is no visible task area', () => {
    expect(resolveCurrentTaskDockPosition({ top: 0, bottom: 30 }, { top: 100, bottom: 100 }, CurrentTaskScrollDirection.Down))
      .toBe(CurrentTaskDockPosition.None);
  });
});

describe('current task employee and section ownership', () => {
  test('content moving up docks under the visible owner employee, not just the section', () => {
    expect(resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight, section,
      { top: 0, bottom: 800 }, header)).toEqual({
      top: header.bottom + CURRENT_TASK_DOCK_GAP,
      height: taskHeight,
      scope: CurrentTaskDockScope.Agent,
      showSectionHeader: false,
    });
  });

  test('content moving down stays at the visible bottom of the owner employee', () => {
    for (const groupBottom of [400, 800]) {
      const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Bottom, viewport, taskHeight, section,
        { top: 0, bottom: groupBottom }, header);
      expect(layout.top).toBe(Math.min(groupBottom, viewport.bottom) - taskHeight - CURRENT_TASK_DOCK_GAP);
      expect(layout.scope).toBe(CurrentTaskDockScope.Agent);
      expect(layout.showSectionHeader).toBe(false);
    }
  });

  test.each([section, { top: 126, bottom: 152 }])('after the employee leaves, uses its own section header (%o)', (ownerSection) => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight, ownerSection,
      { top: -200, bottom: 100 }, { top: 66, bottom: 100 });
    expect(layout.top).toBe(ownerSection.bottom + CURRENT_TASK_DOCK_GAP);
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
    expect(layout.showSectionHeader).toBe(false);
  });

  test('an offscreen employee gets an ownership label at the viewport bottom', () => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Bottom, viewport, taskHeight, section,
      { top: -200, bottom: 100 }, { top: 66, bottom: 100 });
    expect(layout.showSectionHeader).toBe(true);
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
    expect(layout.height).toBe(taskHeight + CURRENT_TASK_DOCK_HEADER_HEIGHT + CURRENT_TASK_DOCK_GAP);
    expect(layout.top + layout.height).toBe(viewport.bottom - CURRENT_TASK_DOCK_GAP);
  });

  test('shows the real owner section label at the top if that header is offscreen', () => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight,
      { top: 700, bottom: 726 }, { top: 726, bottom: 1000 }, { top: 726, bottom: 760 });
    expect(layout.top).toBe(viewport.top);
    expect(layout.showSectionHeader).toBe(true);
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
  });

  test('hands off to the section when the employee has too little visible space for a dock', () => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight, section,
      { top: -200, bottom: 170 }, header);
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
    expect(layout.top).toBe(section.bottom + CURRENT_TASK_DOCK_GAP);
  });
});
