// @vitest-environment jsdom
import { configureStore } from '@reduxjs/toolkit';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import { CoworkSessionStatusValue } from '../../types/cowork';
import { AgentSidebarIndicator } from './constants';
import { CURRENT_TASK_DOCK_GAP, CurrentTaskDockPosition, CurrentTaskDockSection } from './currentTaskDock';
import MyAgentSidebarTree from './MyAgentSidebarTree';
import type { AgentSidebarAgentNode } from './types';

const state = vi.hoisted(() => ({ agentNodes: [] as AgentSidebarAgentNode[] }));
vi.mock('../../store', () => ({ store: { dispatch: vi.fn(), getState: vi.fn(() => ({})) } }));
vi.mock('../../services/agent', () => ({ agentService: { loadAgents: vi.fn(async () => {}) } }));
vi.mock('../../services/cowork', () => ({ coworkService: {} }));
vi.mock('../agent/AgentCreateModal', () => ({ default: () => null }));
vi.mock('../agent/AgentSettingsPanel', () => ({ default: () => null }));
vi.mock('./useAgentSidebarState', () => ({ useAgentSidebarState: () => ({
  agentNodes: state.agentNodes,
  removeTaskPreviews: vi.fn(),
}) }));

let root: Root;
let container: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let taskTop: number;
let groupBottom: number;
let employeeHeaderTop: number;
let sectionHeaderTop: number;
let width: number;
const noAction = () => {};
const selectedKeys = new Set<string>();
const deletedSessionIds: string[] = [];
const store = configureStore({ reducer: () => ({ agent: { currentAgentId: 'owner' }, auth: { accountGeneration: 0 } }) });

const bounds = (top: number, bottom: number) => new DOMRect(10, top, width, bottom - top);
const dock = () => document.body.querySelector<HTMLElement>('.fixed[data-current-task-dock-position]');
const flushFrames = async () => {
  await act(async () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(0));
  });
};
const renderTree = async (isBatchMode = false) => {
  await act(async () => root.render(React.createElement(Provider, {
    store,
    children: React.createElement(MyAgentSidebarTree, {
      scrollContainerRef: { current: container }, isBatchMode, batchAgentId: null,
      deletedSessionIds, selectedKeys, onShowCowork: noAction, onToggleSelection: noAction,
      onEnterBatchMode: noAction, onBatchSelectableItemsChange: noAction,
    }),
  })));
  await flushFrames();
};
const scrollTo = async (scrollTop: number) => {
  container.scrollTop = scrollTop;
  container.dispatchEvent(new Event('scroll'));
  await flushFrames();
};

beforeEach(() => {
  taskTop = 220;
  groupBottom = 800;
  employeeHeaderTop = 152;
  sectionHeaderTop = 126;
  width = 240;
  frames = new Map();
  nextFrame = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { frames.delete(id); });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === container) return bounds(100, 500);
    if (this.dataset.currentAgentTask) return bounds(taskTop, taskTop + 30);
    if (this.dataset.agentTaskGroup) return bounds(0, groupBottom);
    if (this.dataset.skinSidebarSection === CurrentTaskDockSection.Pinned) return bounds(100, 126);
    if (this.dataset.skinSidebarSection === CurrentTaskDockSection.MyTasks) return bounds(sectionHeaderTop, sectionHeaderTop + 26);
    if (this.dataset.skinSidebarSection === 'agent') return bounds(employeeHeaderTop, employeeHeaderTop + 34);
    return bounds(100, 800);
  });
  state.agentNodes = [{
    id: 'owner', name: 'Owner employee', icon: '', enabled: true, pinned: false,
    isExpanded: true, isTaskListExpanded: true, canExpandTasks: false,
    canCollapseTasks: false, isLoadingTasks: false, hasLoadError: false,
    tasks: [{
      id: 'selected', agentId: 'owner', title: 'Selected task', isScheduledTask: false,
      status: CoworkSessionStatusValue.Completed, pinned: false, createdAt: 100, updatedAt: 100,
      indicator: AgentSidebarIndicator.None, isSelected: true,
    }],
  }];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('selection stays put, content moving up docks at top, moving down docks at bottom, and reentry removes the dock', async () => {
  await renderTree();
  expect(dock()).toBeNull();
  await scrollTo(10);
  expect(dock()).toBeNull();
  taskTop = 70;
  await scrollTo(20); // Increasing scrollTop moves the content upward.
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Top);
  expect(dock()?.style.top).toBe('186px');
  expect(dock()?.style.paddingTop).toBe(`${CURRENT_TASK_DOCK_GAP}px`);
  await scrollTo(19); // Decreasing scrollTop moves the content downward.
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Bottom);
  expect(dock()?.style.top).toBe('466px');
  taskTop = 220;
  await scrollTo(18);
  expect(dock()).toBeNull();
  expect(container.querySelectorAll('[data-agent-task-id="selected"]')).toHaveLength(1);
});

test.each([false, true])('offscreen employee keeps the correct section label (pinned=%s)', async (pinned) => {
  state.agentNodes[0].pinned = pinned;
  await renderTree();
  taskTop = 20;
  groupBottom = 100;
  employeeHeaderTop = 66;
  await scrollTo(50);
  const section = pinned ? CurrentTaskDockSection.Pinned : CurrentTaskDockSection.MyTasks;
  expect(dock()?.dataset.currentTaskDockSection).toBe(section);
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Top);
  expect(dock()?.style.top).toBe(pinned ? '126px' : '152px');
  expect(dock()?.style.paddingTop).toBe(`${CURRENT_TASK_DOCK_GAP}px`);
  expect(container.querySelector('.agent-sidebar-tree')?.getAttribute('data-current-task-dock-section')).toBe(section);
  await scrollTo(49);
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Bottom);
  expect(dock()?.dataset.currentTaskDockSection).toBe(section);
  expect(dock()?.textContent).toContain(i18nService.t(pinned ? 'myAgentSidebarPinned' : 'myAgentSidebarTitle'));
  expect(dock()?.textContent).toContain('Owner employee');
  expect(dock()?.style.top).toBe('436px');
  expect(container.querySelector('.agent-sidebar-tree')?.hasAttribute('data-current-task-dock-section')).toBe(false);
});

test('resize and refreshed task previews keep direction, switching selection resets it', async () => {
  await renderTree();
  taskTop = 70;
  await scrollTo(50);
  width = 300;
  window.dispatchEvent(new Event('resize'));
  await flushFrames();
  expect(dock()?.style.width).toBe('300px');
  state.agentNodes = state.agentNodes.map((agent) => ({ ...agent, tasks: agent.tasks.map((task) => ({ ...task })) }));
  await renderTree();
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Top);
  state.agentNodes[0].tasks[0].id = 'another';
  await renderTree();
  expect(dock()).toBeNull();
});

test('collapse and batch mode remove the portal and its reserved header space', async () => {
  await renderTree();
  taskTop = 70;
  await scrollTo(50);
  expect(dock()).not.toBeNull();
  await renderTree(true);
  expect(dock()).toBeNull();
  await renderTree(false);
  await scrollTo(60);
  expect(dock()).not.toBeNull();
  const toggle = container.querySelector<HTMLButtonElement>('[data-skin-sidebar-section="my-tasks"] button');
  await act(async () => toggle?.click());
  await flushFrames();
  expect(dock()).toBeNull();
});


test('deleting the selected task removes the dock without leaving a stale copy', async () => {
  await renderTree();
  taskTop = 70;
  await scrollTo(50);
  expect(dock()).not.toBeNull();
  state.agentNodes = [{ ...state.agentNodes[0], tasks: [] }];
  await renderTree();
  expect(dock()).toBeNull();
});

test('the wheel keeps scrolling the sidebar while hovering over the dock', async () => {
  await renderTree();
  taskTop = 70;
  await scrollTo(50);
  dock()?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 20 }));
  expect(container.scrollTop).toBe(70);
});


test('content moving downward past the viewport bottom docks there until the original row reenters', async () => {
  container.scrollTop = 300;
  await renderTree();
  expect(dock()).toBeNull();
  taskTop = 520;
  await scrollTo(250);
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Bottom);
  expect(dock()?.style.top).toBe('466px');
  taskTop = 470;
  await scrollTo(290);
  expect(dock()).toBeNull();
});


test.each([false, true])('dock backing covers gaps and rounded corners using the owner section background (pinned=%s)', async (pinned) => {
  state.agentNodes[0].pinned = pinned;
  employeeHeaderTop = pinned ? 126 : 152;
  await renderTree();
  const ownerSection = pinned ? CurrentTaskDockSection.Pinned : CurrentTaskDockSection.MyTasks;
  const section = container.querySelector<HTMLElement>(`[data-skin-sidebar-section="${ownerSection}"]`)!;
  section.style.backgroundColor = 'rgb(243, 244, 246)';
  taskTop = 70;
  await scrollTo(50);
  const topDock = dock()!;
  // The rectangular backing starts at the header edge; the task keeps its 4px gap.
  expect(Number.parseFloat(topDock.style.top)).toBe(employeeHeaderTop + 34);
  expect(topDock.style.paddingTop).toBe(`${CURRENT_TASK_DOCK_GAP}px`);
  expect(topDock.style.paddingBottom).toBe('0px');
  expect(topDock.style.backgroundColor).toBe('rgb(243, 244, 246)');
  expect(topDock.className).not.toContain('rounded');
  expect(topDock.querySelector('[data-current-task-dock="true"]')?.className).toContain('rounded-md');
  await scrollTo(49);
  const bottomDock = dock()!;
  expect(bottomDock.style.paddingTop).toBe('0px');
  expect(bottomDock.style.paddingBottom).toBe(`${CURRENT_TASK_DOCK_GAP}px`);
  expect(Number.parseFloat(bottomDock.style.top) + 30 + Number.parseFloat(bottomDock.style.paddingBottom)).toBe(500);
});

test('bottom backing ends at the employee boundary without covering the next employee', async () => {
  groupBottom = 400;
  await renderTree();
  taskTop = 70;
  await scrollTo(50);
  await scrollTo(49);
  const bottomDock = dock()!;
  expect(Number.parseFloat(bottomDock.style.top) + 30 + Number.parseFloat(bottomDock.style.paddingBottom)).toBe(groupBottom);
});

test('a synthetic top section starts at the viewport without painting over the preceding navigation', async () => {
  sectionHeaderTop = 700;
  employeeHeaderTop = 726;
  groupBottom = 1000;
  await renderTree();
  taskTop = 800;
  await scrollTo(50);
  expect(dock()?.style.top).toBe('100px');
  expect(dock()?.style.paddingTop).toBe('0px');
  expect(dock()?.querySelector('[data-current-task-dock-section-header]')).not.toBeNull();
});

test('the body portal copies the complete skin background instead of only its transparent color', async () => {
  await renderTree();
  const section = container.querySelector<HTMLElement>('[data-skin-sidebar-section="my-tasks"]')!;
  section.style.backgroundImage = 'linear-gradient(155deg, rgb(240, 230, 220), rgb(210, 220, 230))';
  section.style.backgroundSize = '260px 100vh';
  section.style.backgroundAttachment = 'fixed';
  section.style.backgroundRepeat = 'no-repeat';
  taskTop = 20;
  groupBottom = 100;
  employeeHeaderTop = 66;
  await scrollTo(50);
  await scrollTo(49);
  const sectionStyle = window.getComputedStyle(section);
  for (const element of [dock()!, dock()!.querySelector<HTMLElement>('[data-current-task-dock-section-header]')!]) {
    const style = window.getComputedStyle(element);
    expect(style.backgroundImage).toBe(sectionStyle.backgroundImage);
    expect(style.backgroundSize).toBe(sectionStyle.backgroundSize);
    expect(style.backgroundAttachment).toBe(sectionStyle.backgroundAttachment);
    expect(style.backgroundRepeat).toBe(sectionStyle.backgroundRepeat);
  }
});


test('tiny scrolls do not dock a fully visible row, but crossing either edge docks immediately', async () => {
  await renderTree();
  // Header edges do not move the trigger; exact viewport contact stays in place.
  for (const top of [185, 130, 100, 100.25, 469.75, 470]) {
    taskTop = top;
    await scrollTo(50);
    expect(dock()).toBeNull();
    await scrollTo(49);
    expect(dock()).toBeNull();
  }
  taskTop = 99.75;
  await scrollTo(50);
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Top);
  taskTop = 100;
  await scrollTo(49.75);
  expect(dock()).toBeNull();
  await scrollTo(49.9);
  expect(dock()).toBeNull();
  taskTop = 470.25;
  await scrollTo(49);
  expect(dock()?.dataset.currentTaskDockPosition).toBe(CurrentTaskDockPosition.Bottom);
  taskTop = 470;
  await scrollTo(49.25);
  expect(dock()).toBeNull();
});

test('only the docked title is semibold at both edges, without changing the original row weight', async () => {
  await renderTree();
  const originalTitle = container.querySelector('[data-current-agent-task="true"] .sidebar-task-title');
  expect(originalTitle?.className).toContain('font-[500]');
  expect(originalTitle?.className).not.toContain('font-[600]');
  taskTop = 70;
  await scrollTo(50);
  expect(dock()?.querySelector('.sidebar-task-title')?.className).toContain('font-[600]');
  await scrollTo(49);
  expect(dock()?.querySelector('.sidebar-task-title')?.className).toContain('font-[600]');
  expect(originalTitle?.className).toContain('font-[500]');
});
