import { describe, expect, test } from 'vitest';

import {
  CURRENT_TASK_DOCK_GAP,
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
  test('an offscreen row docks at the edge it crossed regardless of content direction', () => {
    const tasks = [
      { bounds: { top: 70, bottom: 100 }, position: CurrentTaskDockPosition.Top },
      { bounds: { top: 500, bottom: 530 }, position: CurrentTaskDockPosition.Bottom },
    ];
    for (const { bounds, position } of tasks) {
      expect(resolveCurrentTaskDockPosition(bounds, viewport, CurrentTaskScrollDirection.Down))
        .toBe(position);
      expect(resolveCurrentTaskDockPosition(bounds, viewport, CurrentTaskScrollDirection.Up))
        .toBe(position);
    }
  });

  test.each([
    { scrollTop: 120, direction: CurrentTaskScrollDirection.Up },
    { scrollTop: 80, direction: CurrentTaskScrollDirection.Down },
  ])('scrollTop=$scrollTop moves content $direction without changing the row exit edge', ({ scrollTop, direction }) => {
    const contentDirection = resolveCurrentTaskScrollDirection(100, scrollTop, CurrentTaskScrollDirection.None);
    expect(contentDirection).toBe(direction);
    expect(resolveCurrentTaskDockPosition(
      { top: 70, bottom: 100 }, viewport, contentDirection,
    )).toBe(CurrentTaskDockPosition.Top);
    expect(resolveCurrentTaskDockPosition(
      { top: 500, bottom: 530 }, viewport, contentDirection,
    )).toBe(CurrentTaskDockPosition.Bottom);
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
    {
      task: { top: 99.75, bottom: 129.75 },
      exitingDirection: CurrentTaskScrollDirection.Up,
      enteringDirection: CurrentTaskScrollDirection.Down,
      position: CurrentTaskDockPosition.Top,
    },
    {
      task: { top: 70.25, bottom: 100.25 },
      exitingDirection: CurrentTaskScrollDirection.Up,
      enteringDirection: CurrentTaskScrollDirection.Down,
      position: CurrentTaskDockPosition.Top,
    },
    {
      task: { top: 470.25, bottom: 500.25 },
      exitingDirection: CurrentTaskScrollDirection.Down,
      enteringDirection: CurrentTaskScrollDirection.Up,
      position: CurrentTaskDockPosition.Bottom,
    },
    {
      task: { top: 499.75, bottom: 529.75 },
      exitingDirection: CurrentTaskScrollDirection.Down,
      enteringDirection: CurrentTaskScrollDirection.Up,
      position: CurrentTaskDockPosition.Bottom,
    },
  ])('docks a clipped row only while it exits the viewport ($task)', ({
    task, exitingDirection, enteringDirection, position,
  }) => {
    expect(resolveCurrentTaskDockPosition(task, viewport, exitingDirection)).toBe(position);
    expect(resolveCurrentTaskDockPosition(task, viewport, enteringDirection)).toBe(CurrentTaskDockPosition.None);
    expect(resolveCurrentTaskDockPosition(task, viewport, CurrentTaskScrollDirection.None))
      .toBe(CurrentTaskDockPosition.None);
  });

  test('does not treat a sticky header edge as the viewport boundary', () => {
    for (const direction of [CurrentTaskScrollDirection.Up, CurrentTaskScrollDirection.Down]) {
      expect(resolveCurrentTaskDockPosition({ top: 130, bottom: 160 }, viewport, direction))
        .toBe(CurrentTaskDockPosition.None);
    }
  });

  test('tracks direction changes, but resize and data updates preserve the last direction', () => {
    let direction = resolveCurrentTaskScrollDirection(0, 100, CurrentTaskScrollDirection.None);
    expect(direction).toBe(CurrentTaskScrollDirection.Up);
    direction = resolveCurrentTaskScrollDirection(100, 99, direction);
    expect(direction).toBe(CurrentTaskScrollDirection.Down);
    expect(resolveCurrentTaskScrollDirection(99, 99, direction)).toBe(direction);
  });

  test('does not dock when there is no visible task area', () => {
    expect(resolveCurrentTaskDockPosition(
      { top: 0, bottom: 30 }, { top: 100, bottom: 100 }, CurrentTaskScrollDirection.Down,
    )).toBe(CurrentTaskDockPosition.None);
  });
});

describe('current task employee and section ownership', () => {
  test('a top dock stays under its visible owner employee', () => {
    expect(resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight, section,
      { top: 0, bottom: 800 }, header)).toEqual({
      top: header.bottom + CURRENT_TASK_DOCK_GAP,
      height: taskHeight,
      scope: CurrentTaskDockScope.Agent,
    });
  });

  test('a bottom dock stays at the viewport bottom and uses section scope', () => {
    for (const groupBottom of [400, 800]) {
      const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Bottom, viewport, taskHeight, section,
        { top: 0, bottom: groupBottom }, header);
      expect(layout.top).toBe(viewport.bottom - taskHeight - CURRENT_TASK_DOCK_GAP);
      expect(layout.scope).toBe(CurrentTaskDockScope.Section);
    }
  });

  test.each([section, { top: 126, bottom: 152 }])('after the employee leaves, uses its own section header (%o)', (ownerSection) => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight, ownerSection,
      { top: -200, bottom: 100 }, { top: 66, bottom: 100 });
    expect(layout.top).toBe(ownerSection.bottom + CURRENT_TASK_DOCK_GAP);
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
  });

  test('an offscreen employee uses section scope at the viewport bottom', () => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Bottom, viewport, taskHeight, section,
      { top: -200, bottom: 100 }, { top: 66, bottom: 100 });
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
    expect(layout.height).toBe(taskHeight);
    expect(layout.top + layout.height).toBe(viewport.bottom - CURRENT_TASK_DOCK_GAP);
  });

  test('uses section scope at the top if the owner section header is offscreen', () => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight,
      { top: 700, bottom: 726 }, { top: 726, bottom: 1000 }, { top: 726, bottom: 760 });
    expect(layout.top).toBe(viewport.top);
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
  });

  test('hands off to the section when the employee has too little visible space for a dock', () => {
    const layout = resolveCurrentTaskDockPlacement(CurrentTaskDockPosition.Top, viewport, taskHeight, section,
      { top: -200, bottom: 170 }, header);
    expect(layout.scope).toBe(CurrentTaskDockScope.Section);
    expect(layout.top).toBe(section.bottom + CURRENT_TASK_DOCK_GAP);
  });
});
