import fs from 'node:fs';
import path from 'node:path';

import type { OpenClawPluginApi, OpenClawPluginToolContext } from 'openclaw/plugin-sdk';
import { resolveAgentWorkspaceDir, resolveSessionAgentIdsStrict } from 'openclaw/plugin-sdk/agent-scope-runtime';

export const MemoryProtocol = {
  PluginId: 'memory-write',
  ToolName: 'memory_write',
  FileName: 'MEMORY.md',
  BridgePath: '/memory/write',
  Hook: 'before_tool_call',
  Http: 'http:',
  Write: 'write',
  Edit: 'edit',
  Patch: 'apply_patch',
  Exec: 'exec',
  CronTrigger: 'cron',
  MaxTextCharacters: 500,
} as const;

const GUARDED_TOOLS: Set<string> = new Set([
  MemoryProtocol.Write,
  MemoryProtocol.Edit,
  MemoryProtocol.Patch,
  MemoryProtocol.Exec,
]);
const record = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
);

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

export function isTrustedCallback(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === MemoryProtocol.Http && url.hostname === '127.0.0.1' && Boolean(url.port)
      && url.pathname === MemoryProtocol.BridgePath && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function canonicalPath(value: string): string {
  const absolute = path.resolve(value);
  let current = absolute;
  const suffix: string[] = [];
  for (;;) {
    try {
      const resolved = path.join(fs.realpathSync.native(current), ...suffix);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function extractWriteTargets(toolName: string, params: Record<string, unknown>): string[] {
  if (toolName !== MemoryProtocol.Patch) {
    return [text(params.path), text(params.file_path)].filter(Boolean);
  }
  const patch = text(params.input) || text(params.patch);
  return patch.split(/\r?\n/u).flatMap(line => {
    const match = line.match(/^\s*\*\*\*\s*(?:(?:Add|Update|Delete) File|Move to):\s*(.+?)\s*$/u);
    return match ? [match[1]] : [];
  });
}

export function targetsMemory(targets: string[], cwd: string, workspaces: string[]): boolean {
  const protectedFiles = new Set(workspaces.map(workspace => canonicalPath(path.join(workspace, MemoryProtocol.FileName))));
  return targets.some(target => {
    const absolute = path.resolve(cwd, target);
    if (protectedFiles.has(canonicalPath(absolute))) return true;
    if (process.platform !== 'win32') return false;
    const root = path.parse(absolute).root;
    const normalized = root + absolute.slice(root.length).split(path.sep)
      .map(part => part.split(':')[0].replace(/[. ]+$/u, '')).join(path.sep);
    return protectedFiles.has(canonicalPath(normalized));
  });
}

function normalizeCommandPath(value: string): string {
  const normalized = value.replace(/\\/gu, '/').replace(/\/{2,}/gu, '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function extractExecMemoryTargets(command: string): string[] {
  const targets: string[] = [];
  const addTarget = (value: string) => {
    const cleaned = value.trim().replace(/^[\[({\x22']+|[\])},\x22']+$/gu, '');
    if (/memory\.md/iu.test(cleaned)) targets.push(cleaned);
  };
  for (const match of command.matchAll(/([\x22'])([^\r\n]*?memory\.md[^\r\n]*?)\1/giu)) {
    addTarget(match[2]);
  }
  for (const token of command.split(/\s+/u)) {
    if (!/memory\.md/iu.test(token)) continue;
    for (const segment of token.split(/[<>=|;&]/u)) addTarget(segment);
  }
  return [...new Set(targets)];
}

export function execTargetsMemory(params: Record<string, unknown>, cwd: string, workspaces: string[]): boolean {
  const commandValue = params.command;
  const commands = typeof commandValue === 'string'
    ? [commandValue]
    : Array.isArray(commandValue) ? commandValue.filter((value): value is string => typeof value === 'string') : [];
  const requestedWorkdir = text(params.workdir) || text(params.cwd);
  const workdir = requestedWorkdir ? path.resolve(cwd, requestedWorkdir) : cwd;
  return commands.some(command => {
    if (!/memory\.md/iu.test(command)) return false;
    if (targetsMemory(extractExecMemoryTargets(command), workdir, workspaces)) return true;
    const normalizedCommand = normalizeCommandPath(command);
    return workspaces.some(workspace => {
      const normalizedWorkspace = normalizeCommandPath(workspace).replace(/\/+$/u, '');
      const normalizedMemory = normalizeCommandPath(path.join(workspace, MemoryProtocol.FileName));
      return normalizedCommand.includes(normalizedMemory)
        || (normalizedCommand.includes(normalizedWorkspace) && /memory\.md/iu.test(command));
    });
  });
}

const plugin = {
  id: MemoryProtocol.PluginId,
  name: 'Memory Write',
  register(api: OpenClawPluginApi) {
    const pluginConfig = record(api.pluginConfig);
    const callbackUrl = text(pluginConfig.callbackUrl);
    const secret = text(pluginConfig.secret);
    const timeoutMs = Math.min(30_000, Math.max(1_000, Number(pluginConfig.requestTimeoutMs) || 15_000));
    const sessionDirectories = new Map<string, string>();
    const currentConfig = () => api.runtime?.config?.current?.() ?? api.config;
    const canWrite = () => {
      const entries = record(record(record(currentConfig()).plugins).entries);
      const live = record(record(entries[MemoryProtocol.PluginId]).config);
      return (Object.keys(live).length ? live.allowWrite : pluginConfig.allowWrite) === true;
    };

    api.registerTool((ctx: OpenClawPluginToolContext) => {
      const trigger = text((ctx as OpenClawPluginToolContext & { trigger?: string }).trigger);
      const sessionKey = text(ctx.sessionKey);
      if (sessionKey && ctx.workspaceDir) {
        if (sessionDirectories.size >= 256) sessionDirectories.delete(sessionDirectories.keys().next().value!);
        sessionDirectories.set(sessionKey, ctx.workspaceDir);
      }
      if (trigger === MemoryProtocol.CronTrigger || !sessionKey || !text(ctx.agentId)
        || !canWrite() || !secret || !isTrustedCallback(callbackUrl)) return null;
      let agentId: string;
      try {
        agentId = resolveSessionAgentIdsStrict({ config: currentConfig(), agentId: ctx.agentId, sessionKey }).sessionAgentId;
        if (agentId !== ctx.agentId) return null;
      } catch {
        return null;
      }
      return {
        name: MemoryProtocol.ToolName,
        label: 'Memory Write',
        description: 'Remember one durable fact only when explicitly requested. Corrections are saved as new memories; existing memories are not edited, deleted, or merged. Exact or near-duplicate writes may be ignored. Uses the active agent memory gate. Never use file tools or shell as a fallback; denied writes are not saved.',
        parameters: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              minLength: 1,
              maxLength: MemoryProtocol.MaxTextCharacters,
              description: `One complete durable fact or preference, up to ${MemoryProtocol.MaxTextCharacters} characters. Split longer content into multiple atomic facts.`,
            },
          },
          required: ['text'],
          additionalProperties: false,
        },
        async execute(_id: string, params: unknown, signal?: AbortSignal) {
          try {
            const memoryText = text(record(params).text);
            if (!canWrite() || !memoryText) throw new Error('Memory writing is disabled or the input is invalid.');
            if (Array.from(memoryText).length > MemoryProtocol.MaxTextCharacters) {
              throw new Error(`A single memory can contain at most ${MemoryProtocol.MaxTextCharacters} characters. Split it into multiple atomic facts.`);
            }
            const timeout = AbortSignal.timeout(timeoutMs);
            const response = await fetch(callbackUrl, {
              method: 'POST',
              redirect: 'error',
              headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': secret },
              body: JSON.stringify({ text: memoryText, agentId, sessionKey, ...(trigger ? { trigger } : {}) }),
              signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            });
            const result = record(await response.json());
            if (!response.ok || result.success !== true) {
              throw new Error(text(result.error) || 'Memory was not saved.');
            }
            const duplicate = record(result.entry).duplicate === true;
            return {
              content: [{ type: 'text', text: duplicate ? 'This memory already exists; nothing was changed.' : 'Memory saved.' }],
              details: { success: true, duplicate, written: !duplicate },
            };
          } catch (error) {
            return {
              content: [{ type: 'text', text: 'Memory was not confirmed saved: ' + (error instanceof Error ? error.message : 'Request failed.') + ' Do not bypass the memory gate.' }],
              isError: true,
            };
          }
        },
      };
    });

    api.on(MemoryProtocol.Hook, (event: { toolName: string; params: unknown; derivedPaths?: string[] }, ctx: { agentId?: string; sessionKey?: string }) => {
      if (!GUARDED_TOOLS.has(event.toolName)) return undefined;
      const config = currentConfig();
      const params = record(event.params);
      const configured = record(record(config).agents).list;
      const agentIds = Array.isArray(configured) ? configured.map(agent => text(record(agent).id)).filter(Boolean) : [];
      if (ctx.agentId) agentIds.push(ctx.agentId);
      const workspaces = [...new Set(agentIds)].flatMap(agentId => {
        try { return [resolveAgentWorkspaceDir(config, agentId)]; } catch { return []; }
      });
      const targets = [...extractWriteTargets(event.toolName, params), ...(event.derivedPaths ?? [])];
      let cwd = sessionDirectories.get(ctx.sessionKey ?? '');
      if (!cwd && ctx.agentId) {
        try { cwd = resolveAgentWorkspaceDir(config, ctx.agentId); } catch { cwd = undefined; }
      }
      const absoluteTargets = targets.filter(target => path.isAbsolute(target));
      const blocked = (event.toolName === MemoryProtocol.Exec
        && execTargetsMemory(params, cwd ?? path.parse(process.cwd()).root, workspaces))
        || targetsMemory(absoluteTargets, path.parse(process.cwd()).root, workspaces)
        || (cwd && workspaces.length ? targetsMemory(targets, cwd, workspaces) : targets.some(target => path.basename(target).replace(/[. ]+$/u, '').toLowerCase() === MemoryProtocol.FileName.toLowerCase()));
      return blocked ? { block: true, blockReason: 'Agent MEMORY.md is protected. Use memory_write; if unavailable or denied, do not retry with file tools or shell. Manual changes belong in Settings.' } : undefined;
    }, { matcher: [...GUARDED_TOOLS] });
  },
};

export default plugin;
