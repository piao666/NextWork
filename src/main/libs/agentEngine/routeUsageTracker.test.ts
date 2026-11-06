import { describe, expect, test } from 'vitest';

import { createRouteUsage, finalizeRouteUsage, recordToolUsage } from './routeUsageTracker';

describe('routeUsageTracker — Skill vs 内置工具', () => {
  test('读 SKILL.md + 有 filter → skill_guided', () => {
    const usage = createRouteUsage();
    usage.skillFilter = ['playwright'];
    recordToolUsage(usage, { toolName: 'read', args: { path: 'C:/x/skills/playwright/SKILL.md' }, phase: 'start' });
    recordToolUsage(usage, { toolName: 'browser', args: { action: 'navigate' }, phase: 'start' });
    expect(finalizeRouteUsage(usage)).toMatchObject({
      skill_read: true, skill_read_ids: ['playwright'],
      browser_tool_calls: 1, route_used: 'skill_guided',
    });
  });

  test('有 filter 但未读 SKILL.md → skill_surfaced_unread', () => {
    const usage = createRouteUsage();
    usage.skillFilter = ['playwright'];
    recordToolUsage(usage, { toolName: 'browser', args: { action: 'navigate' }, phase: 'start' });
    expect(finalizeRouteUsage(usage).route_used).toBe('skill_surfaced_unread');
  });

  test('无 filter、有 browser/exec 调用 → tool_only；计数不重复', () => {
    const usage = createRouteUsage();
    recordToolUsage(usage, { toolName: 'browser', args: { action: 'navigate' }, phase: 'start' });
    recordToolUsage(usage, { toolName: 'browser', args: { action: 'screenshot' }, phase: 'result' });
    recordToolUsage(usage, { toolName: 'exec', args: { command: 'ls' }, phase: 'start' });
    recordToolUsage(usage, { toolName: 'web_search', args: { q: 'x' }, phase: 'start' });
    const report = finalizeRouteUsage(usage);
    expect(report).toMatchObject({ browser_tool_calls: 1, exec_tool_calls: 1, web_tool_calls: 1, route_used: 'tool_only' });
  });

  test('无任何工具 → no_tool；exec 参数里的 SKILL.md 也算 skill_read', () => {
    const empty = finalizeRouteUsage(createRouteUsage());
    expect(empty.route_used).toBe('no_tool');
    const usage = createRouteUsage();
    recordToolUsage(usage, { toolName: 'exec', args: { command: 'cat skills/docx/SKILL.md' }, phase: 'start' });
    expect(finalizeRouteUsage(usage).skill_read_ids).toEqual(['docx']);
  });
});
