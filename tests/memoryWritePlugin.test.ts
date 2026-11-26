import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import plugin, { extractWriteTargets, isTrustedCallback, MemoryProtocol, targetsMemory } from '../openclaw-extensions/memory-write';
import { MemoryWrite } from '../src/shared/memory/constants';

vi.mock('openclaw/plugin-sdk/agent-scope-runtime', () => ({
  resolveSessionAgentIdsStrict: ({ agentId, sessionKey }: { agentId: string; sessionKey: string }) => {
    if (!sessionKey.startsWith('agent:' + agentId + ':')) throw new Error('Agent mismatch');
    return { sessionAgentId: agentId };
  },
  resolveAgentWorkspaceDir: (config: { agents: { list: Array<{ id: string; workspace: string }> } }, agentId: string) => {
    const agent = config.agents.list.find(entry => entry.id === agentId);
    if (!agent) throw new Error('Unknown workspace');
    return agent.workspace;
  },
}));

type Tool = { parameters: { properties:Record<string, unknown> }; execute(id: string, params: unknown, signal?: AbortSignal): Promise<{ isError?: boolean; details?: { success: boolean; duplicate: boolean; replaced: boolean; written: boolean } }> };
type Context = { agentId?: string; sessionKey?: string; workspaceDir?: string };
type Hook = (event: { toolName: string; params: unknown; derivedPaths?: string[] }, context: Context) => { block: boolean } | undefined;
const directories: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function fixture(allowWrite = true) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-plugin-'));
  directories.push(directory);
  const mainWorkspace = path.join(directory, 'workspace-main');
  const otherWorkspace = path.join(directory, 'workspace-designer');
  const project = path.join(directory, 'project');
  for (const target of [mainWorkspace, otherWorkspace, project]) fs.mkdirSync(target);
  const config = { agents: { list: [{ id: 'main', workspace: mainWorkspace }, { id: 'designer', workspace: otherWorkspace }] }, plugins: { entries: { [MemoryProtocol.PluginId]: { config: { allowWrite } } } } };
  let factory: (context: Context) => Tool | null = () => null;
  let hook: Hook = () => undefined;
  plugin.register({
    config,
    pluginConfig: { allowWrite, callbackUrl: 'http://127.0.0.1:23456/memory/write', secret: 'secret' },
    runtime: { config: { current: () => config } },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    registerTool: value => { factory = value as typeof factory; },
    on: (_name, value) => { hook = value as Hook; },
  });
  const context = { agentId: 'main', sessionKey: 'agent:main:lobsterai:desktop', workspaceDir: project };
  const tool = factory(context);
  return { mainWorkspace, otherWorkspace, project, config, context, tool, factory, hook };
}

describe('memory-write plugin contract', () => {
  test('uses the same bridge protocol and exposes explicit supersession to the model', () => {
    const { tool } = fixture();
    for (const field of ['PluginId', 'ToolName', 'BridgePath', 'FileName'] as const) expect(MemoryProtocol[field]).toBe(MemoryWrite[field]);
    expect(Object.keys(tool!.parameters.properties)).toEqual(['text', 'supersedes']);
  });

  test('forwards a correction with trusted identity and reports replacement', async () => {
    const { tool, context } = fixture();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      entry: { id: 'new', text: 'new value', replaced: true, replacedId: 'old' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await tool!.execute('call', { text: 'new value', supersedes: 'old value' });
    expect(result).toMatchObject({ details: { success: true, replaced: true, written: true } });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      text: 'new value',
      supersedes: 'old value',
      agentId: context.agentId,
      sessionKey: context.sessionKey,
    });
  });

  test('sends trusted identity, rejects redirects and does not retry a denied write', async () => {
    const { tool, context } = fixture();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: false, error: 'denied' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await tool!.execute('call', { text: 'hello', agentId: 'attacker', sessionKey: 'fake' })).toMatchObject({ isError: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const options = fetchMock.mock.calls[0][1];
    expect(options.redirect).toBe('error');
    expect(JSON.parse(options.body)).toEqual({ text: 'hello', agentId: context.agentId, sessionKey: context.sessionKey });
  });

  test('disabled tools stay protected, including long-lived tool instances', async () => {
    const { config, tool, factory, hook, context, mainWorkspace } = fixture();
    config.plugins.entries[MemoryProtocol.PluginId].config.allowWrite = false;
    expect(factory(context)).toBeNull();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await tool!.execute('call', { text: 'hello' })).toMatchObject({ isError: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hook({ toolName: MemoryProtocol.Write, params: { path: path.join(mainWorkspace, MemoryProtocol.FileName) } }, context)?.block).toBe(true);
  });

  test('blocks every agent root while allowing project memory, daily notes and other tools', () => {
    const { hook, context, mainWorkspace, otherWorkspace, project } = fixture();
    for (const workspace of [mainWorkspace, otherWorkspace]) {
      expect(hook({ toolName: MemoryProtocol.Edit, params: { file_path: path.join(workspace, MemoryProtocol.FileName) } }, context)?.block).toBe(true);
    }
    expect(hook({ toolName: MemoryProtocol.Write, params: { path: MemoryProtocol.FileName } }, context)).toBeUndefined();
    expect(hook({ toolName: MemoryProtocol.Write, params: { path: path.join(mainWorkspace, 'memory', '2026-11-23.md') } }, context)).toBeUndefined();
    expect(hook({ toolName: 'read', params: { path: path.join(mainWorkspace, MemoryProtocol.FileName) } }, context)).toBeUndefined();
    const linked = path.join(project, 'linked-workspace');
    fs.symlinkSync(mainWorkspace, linked, 'junction');
    expect(hook({ toolName: MemoryProtocol.Write, params: { path: path.join(linked, MemoryProtocol.FileName) } }, context)?.block).toBe(true);
  });

  test('blocks patch move destinations and mixed patches atomically', () => {
    const { hook, context, otherWorkspace } = fixture();
    const target = path.join(otherWorkspace, MemoryProtocol.FileName);
    const input = ['*** Begin Patch', '*** Update File: business.ts', '*** Move to: ' + target, '@@', '-old', '+new', '*** End Patch'].join('\n');
    expect(extractWriteTargets(MemoryProtocol.Patch, { input })).toEqual(['business.ts', target]);
    expect(hook({ toolName: MemoryProtocol.Patch, params: { input } }, context)?.block).toBe(true);
  });

  test('invalid context cannot obtain the tool', () => {
    const { factory } = fixture();
    expect(factory({})).toBeNull();
    expect(factory({ agentId: 'main', sessionKey: 'agent:designer:lobsterai:desktop' })).toBeNull();
  });

  test('accepts only exact loopback callbacks', () => {
    expect(isTrustedCallback('http://127.0.0.1:12345/memory/write')).toBe(true);
    for (const url of ['https://example.com/memory/write', 'http://127.0.0.1:12345/memory/write?x=1', 'http://user@127.0.0.1:12345/memory/write', 'http://127.0.0.1:12345/other']) expect(isTrustedCallback(url)).toBe(false);
  });

  test('normalizes Windows case, trailing-dot aliases and data streams', () => {
    const { mainWorkspace, project } = fixture();
    if (process.platform !== 'win32') return;
    expect(targetsMemory([path.join(mainWorkspace.toUpperCase(), 'memory.md.')], project, [mainWorkspace])).toBe(true);
    expect(targetsMemory([path.join(mainWorkspace, 'MEMORY.md::$DATA')], project, [mainWorkspace])).toBe(true);
    expect(targetsMemory([path.join(mainWorkspace + '.', 'MEMORY.md')], project, [mainWorkspace])).toBe(true);
  });
});
