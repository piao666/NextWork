import { describe, expect, test } from 'vitest';

import { SkinWorkflowKind } from '../../../shared/skin/constants';
import { MediaSelectionMode } from '../../mediaGenerationPolicy';
import { isChatSendToolsAllowForwardingEnabled, OpenClawToolName, resolveTurnToolsAllow } from './turnToolPolicy';

describe('resolveTurnToolsAllow', () => {
  test('keeps structured user input and read-only web search available on an ordinary turn', () => {
    expect(resolveTurnToolsAllow({ prompt: '用三句话解释什么是光合作用。', skillIds: [] })).toEqual([
      OpenClawToolName.AskUser,
      OpenClawToolName.WebSearch,
    ]);
  });

  test('keeps file, command, and baseline web search tools for a docx turn', () => {
    const tools = resolveTurnToolsAllow({ prompt: '创建一个 Word 文档', skillIds: ['docx'] });
    expect(tools).toContain(OpenClawToolName.Read);
    expect(tools).toContain(OpenClawToolName.Write);
    expect(tools).toContain(OpenClawToolName.Exec);
    expect(tools).toContain(OpenClawToolName.PreserveSelectedSkillsPrompt);
    expect(tools).toContain(OpenClawToolName.WebSearch);
    expect(tools).not.toContain(OpenClawToolName.NextClawImageGenerate);
  });

  test('keeps search tools for a current-information request', () => {
    expect(resolveTurnToolsAllow({ prompt: '搜索今天最新的人工智能新闻', skillIds: [] })).toEqual([
      OpenClawToolName.AskUser,
      OpenClawToolName.WebSearch,
      OpenClawToolName.WebFetch,
      OpenClawToolName.Browser,
    ]);
  });

  test('keeps web search visible when an output skill owns a research turn', () => {
    const tools = resolveTurnToolsAllow({
      prompt: '统计今年销量比较好的月饼品牌，以 pdf 的形式给我（至少 20 页）',
      skillIds: ['pdf'],
    });

    expect(tools).toContain(OpenClawToolName.WebSearch);
    expect(tools).toContain(OpenClawToolName.Read);
    expect(tools).toContain(OpenClawToolName.Write);
    expect(tools).toContain(OpenClawToolName.Exec);
  });

  test('keeps local inspection tools for an installed skill directory request', () => {
    expect(resolveTurnToolsAllow({
      prompt: '给我 5 个已安装技能的目录路径，以表格形式输出',
      skillIds: [],
    })).toEqual([
      OpenClawToolName.AskUser,
      OpenClawToolName.WebSearch,
      OpenClawToolName.Read,
      OpenClawToolName.Exec,
      OpenClawToolName.Process,
      OpenClawToolName.Terminal,
    ]);
  });

  test('uses command tools for the weather skill without generic web tools', () => {
    const tools = resolveTurnToolsAllow({ prompt: '今天天气怎么样', skillIds: ['weather'] });
    expect(tools).toEqual([
      OpenClawToolName.AskUser,
      OpenClawToolName.Read,
      OpenClawToolName.Exec,
      OpenClawToolName.Process,
      OpenClawToolName.Terminal,
      OpenClawToolName.PreserveSelectedSkillsPrompt,
    ]);
    expect(tools).not.toContain(OpenClawToolName.WebSearch);
    expect(tools).not.toContain(OpenClawToolName.WebFetch);
  });

  test('keeps only the selected media family for an active media turn', () => {
    const tools = resolveTurnToolsAllow({
      prompt: '生成一张海报',
      skillIds: [],
      mediaInstructionActive: true,
      mediaSelection: { mode: MediaSelectionMode.Image },
    });
    expect(tools).toContain(OpenClawToolName.NextClawImageGenerate);
    expect(tools).not.toContain(OpenClawToolName.NextClawVideoGenerate);
  });

  test('keeps the skin workflow tools together', () => {
    expect(resolveTurnToolsAllow({
      prompt: '制作皮肤包',
      skillIds: [],
      workflowKind: SkinWorkflowKind.SkinPack,
    })).toEqual([
      OpenClawToolName.AskUser,
      OpenClawToolName.NextClawImageGenerate,
      OpenClawToolName.SkinManage,
    ]);
  });

  test('falls back to the full tool surface for an unmapped skill or external kit', () => {
    expect(resolveTurnToolsAllow({ prompt: '使用 Agent 默认能力' })).toBeUndefined();
    expect(resolveTurnToolsAllow({ prompt: '执行任务', skillIds: ['third-party-skill'] })).toBeUndefined();
    expect(resolveTurnToolsAllow({
      prompt: '执行 Kit 任务',
      skillIds: [],
      hasExternalKitCapabilities: true,
    })).toBeUndefined();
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
