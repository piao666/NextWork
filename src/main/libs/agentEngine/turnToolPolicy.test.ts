import { describe, expect, test } from 'vitest';

import {
  buildTurnToolSurfaceDiagnostic,
  isChatSendToolsAllowForwardingEnabled,
  OpenClawPlanModeToolName,
  resolveTurnToolsAllow,
} from './turnToolPolicy';

describe('resolveTurnToolsAllow', () => {
  test('leaves ordinary turns to the runtime tool inventory', () => {
    expect(resolveTurnToolsAllow({})).toBeUndefined();
  });

  test('keeps plan mode read-only until implementation is approved', () => {
    const tools = resolveTurnToolsAllow({ planMode: true });

    expect(tools).toEqual([
      OpenClawPlanModeToolName.AskUser,
      OpenClawPlanModeToolName.WebSearch,
      OpenClawPlanModeToolName.Read,
      OpenClawPlanModeToolName.Exec,
      OpenClawPlanModeToolName.Process,
      OpenClawPlanModeToolName.GetGoal,
      OpenClawPlanModeToolName.CreateGoal,
      OpenClawPlanModeToolName.UpdateGoal,
    ]);
    expect(tools).not.toContain('write');
    expect(tools).not.toContain('edit');
    expect(tools).not.toContain('apply_patch');
  });

  test('restores the full effective tool inventory after plan approval', () => {
    expect(resolveTurnToolsAllow({
      planMode: true,
      planModeExecutionApproved: true,
    })).toBeUndefined();
  });

  test('describes runtime inventory and plan restrictions without listing a fake tool surface', () => {
    expect(buildTurnToolSurfaceDiagnostic({
      skillIndexCount: 24,
      candidateSkillIds: ['pdf', 'web-search'],
      selectedSkillId: 'pdf',
    })).toEqual({
      toolSearchMode: 'directory',
      toolsAllowMode: 'runtime-inventory',
      restrictionReason: 'none',
      skillIndexCount: 24,
      candidateSkillIds: ['pdf', 'web-search'],
      selectedSkillId: 'pdf',
    });

    expect(buildTurnToolSurfaceDiagnostic({ planMode: true })).toMatchObject({
      toolSearchMode: 'directory',
      toolsAllowMode: 'plan-mode-read-only',
      restrictionReason: 'unapproved-plan-mode',
    });
  });
});

describe('isChatSendToolsAllowForwardingEnabled', () => {
  test('is off by default so the vendored v2026.8.1 closed schema never rejects chat.send', () => {
    const saved = process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW;
    delete process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW;
    try {
      expect(isChatSendToolsAllowForwardingEnabled()).toBe(false);
    } finally {
      if (saved !== undefined) process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW = saved;
    }
  });

  test('turns on only for the explicit opt-in value', () => {
    const saved = process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW;
    for (const [value, expected] of [['1', true], ['0', false], ['true', false]] as const) {
      process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW = value;
      try {
        expect(isChatSendToolsAllowForwardingEnabled()).toBe(expected);
      } finally {
        if (saved === undefined) delete process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW;
        else process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW = saved;
      }
    }
  });
});
