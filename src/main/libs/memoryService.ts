import path from 'path';

import { AgentId } from '../../shared/agent/constants';
import { CoworkIpcChannel } from '../../shared/cowork/constants';
import { type MemoryEditVersion, MemoryErrorCode, type MemoryFailure, MemorySupersessionSource, MemoryWrite, type MemoryWriteRequest } from '../../shared/memory/constants';
import { hashMemoryFileContent, MemoryFileError } from './memoryFileAtomic';
import { addMemoryEntry, deleteMemoryEntry, parseMemoryMd, readMemoryFileRaw, supersedeMemoryEntry, writeMemoryFileRaw } from './openclawMemoryFile';

export interface MemoryAuthorization {
  agentId: string;
  identityVerified: boolean;
  channelAllowed: boolean;
  memberAuthorized: boolean;
}

interface MemoryServiceDependencies {
  getStateDir(): string;
  isEnabled(): boolean;
  authorize(request: MemoryWriteRequest): MemoryAuthorization | null;
}

function memoryFailure(error: unknown): MemoryFailure {
  if (error instanceof MemoryFileError) {
    return { success: false, code: error.code, error: error.message };
  }
  console.error('[Memory] Operation failed.', error);
  return { success: false, code: MemoryErrorCode.Io, error: 'Memory operation failed.' };
}

function execute<Result>(action: () => Result): Result | MemoryFailure {
  try {
    return action();
  } catch (error) {
    return memoryFailure(error);
  }
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MemoryFileError(MemoryErrorCode.InvalidInput, 'Invalid memory request.');
  }
  return input as Record<string, unknown>;
}

function textInput(input: Record<string, unknown>): string {
  if (typeof input.text !== 'string' || !input.text.trim()) {
    throw new MemoryFileError(MemoryErrorCode.InvalidInput, 'Memory text is required.');
  }
  if (Buffer.byteLength(input.text, 'utf8') > MemoryWrite.MaxTextBytes) {
    throw new MemoryFileError(MemoryErrorCode.TooLarge, 'Memory text exceeds the supported size.');
  }
  return input.text;
}

function supersedesInput(input: Record<string, unknown>): string | undefined {
  if (input.supersedes === undefined) return undefined;
  if (typeof input.supersedes !== 'string' || !input.supersedes.trim()) {
    throw new MemoryFileError(MemoryErrorCode.InvalidInput, 'Superseded memory text is invalid.');
  }
  if (Buffer.byteLength(input.supersedes, 'utf8') > MemoryWrite.MaxTextBytes) {
    throw new MemoryFileError(MemoryErrorCode.TooLarge, 'Superseded memory text exceeds the supported size.');
  }
  return input.supersedes;
}

function revisionInput(input: Record<string, unknown>): string {
  if (typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision)) {
    throw new MemoryFileError(MemoryErrorCode.Conflict, 'Reload memory before editing.');
  }
  return input.revision;
}

function entryInput(input: Record<string, unknown>): MemoryEditVersion & { id: string } {
  const revision = revisionInput(input);
  if (typeof input.id !== 'string' || !Number.isSafeInteger(input.entryRef) || (input.entryRef as number) < 0) {
    throw new MemoryFileError(MemoryErrorCode.InvalidInput, 'Invalid memory entry.');
  }
  return { id: input.id, revision, entryRef: input.entryRef as number };
}

export function createMemoryService(dependencies: MemoryServiceDependencies) {
  const filePath = (agentId: string = AgentId.Main) => {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agentId)) {
      throw new MemoryFileError(MemoryErrorCode.Unauthorized, 'Invalid agent identity.');
    }
    return path.join(dependencies.getStateDir(), 'workspace-' + agentId, MemoryWrite.FileName);
  };
  const historyFilePath = (agentId: string) => path.join(
    dependencies.getStateDir(),
    MemoryWrite.HistoryDirectoryName,
    `${agentId}.jsonl`,
  );
  const snapshot = () => {
    const content = readMemoryFileRaw(filePath());
    const revision = hashMemoryFileContent(content);
    const entries = parseMemoryMd(content, { deduplicate: false }).map((entry, entryRef) => ({ ...entry, entryRef, revision }));
    return { content, revision, entries };
  };
  return {
    list: (input: unknown) => execute(() => {
      const queryInput = record(input ?? {}).query;
      const query = typeof queryInput === 'string' ? queryInput.trim().toLowerCase() : '';
      const { entries, revision } = snapshot();
      return { success: true as const, revision, entries: entries.filter(entry => !query || entry.text.toLowerCase().includes(query) || entry.section?.toLowerCase().includes(query)) };
    }),
    create: (input: unknown) => execute(() => ({ success: true as const, entry: addMemoryEntry(filePath(), textInput(record(input))) })),
    update: (input: unknown) => execute(() => {
      const request = record(input);
      const version = entryInput(request);
      const entry = supersedeMemoryEntry(
        filePath(),
        version,
        textInput(request),
        {
          historyFilePath: historyFilePath(AgentId.Main),
          agentId: AgentId.Main,
          source: MemorySupersessionSource.Settings,
        },
      );
      if (!entry) throw new MemoryFileError(MemoryErrorCode.NotFound, 'Memory entry no longer exists.');
      return { success: true as const, entry };
    }),
    remove: (input: unknown) => execute(() => {
      const version = entryInput(record(input));
      if (!deleteMemoryEntry(filePath(), version.id, version)) {
        throw new MemoryFileError(MemoryErrorCode.NotFound, 'Memory entry no longer exists.');
      }
      return { success: true as const };
    }),
    readRaw: () => execute(() => {
      const { content, revision } = snapshot();
      return { success: true as const, content, revision };
    }),
    writeRaw: (input: unknown) => execute(() => {
      const request = record(input);
      const revision = revisionInput(request);
      if (typeof request.content !== 'string') {
        throw new MemoryFileError(MemoryErrorCode.InvalidInput, 'Memory content is required.');
      }
      writeMemoryFileRaw(filePath(), request.content, revision);
      return { success: true as const };
    }),
    stats: () => execute(() => ({ success: true as const, stats: { total: snapshot().entries.length } })),
    writeFromAgent: (input: unknown) => execute(() => {
      if (!dependencies.isEnabled()) throw new MemoryFileError(MemoryErrorCode.Disabled, 'Memory writing is disabled.');
      const request = record(input);
      if (typeof request.agentId !== 'string' || typeof request.sessionKey !== 'string' || !request.sessionKey.trim()) {
        throw new MemoryFileError(MemoryErrorCode.Unauthorized, 'Trusted session identity is required.');
      }
      const text = textInput(request);
      const supersedes = supersedesInput(request);
      const authorization = dependencies.authorize({
        text,
        ...(supersedes ? { supersedes } : {}),
        agentId: request.agentId,
        sessionKey: request.sessionKey,
      });
      if (!authorization || authorization.agentId !== request.agentId || authorization.identityVerified !== true
        || authorization.channelAllowed !== true || authorization.memberAuthorized !== true) {
        throw new MemoryFileError(MemoryErrorCode.Unauthorized, 'Memory write permission could not be verified.');
      }
      const entry = supersedes
        ? supersedeMemoryEntry(
          filePath(authorization.agentId),
          { text: supersedes },
          text,
          {
            historyFilePath: historyFilePath(authorization.agentId),
            agentId: authorization.agentId,
            source: MemorySupersessionSource.Agent,
          },
        )
        : addMemoryEntry(filePath(authorization.agentId), text);
      if (!entry) {
        throw new MemoryFileError(
          MemoryErrorCode.Conflict,
          'The active memory to correct was not found; reload memory before retrying.',
        );
      }
      return { success: true as const, entry };
    }),
  };
}

export function registerMemoryIpcHandlers(
  ipc: { handle(channel: string, listener: (event: unknown, input: unknown) => unknown): void },
  service: ReturnType<typeof createMemoryService>,
  beforeList: () => void,
): void {
  ipc.handle(CoworkIpcChannel.MemoryListEntries, (_event, input) => execute(() => { beforeList(); return service.list(input); }));
  ipc.handle(CoworkIpcChannel.MemoryCreateEntry, (_event, input) => service.create(input));
  ipc.handle(CoworkIpcChannel.MemoryUpdateEntry, (_event, input) => service.update(input));
  ipc.handle(CoworkIpcChannel.MemoryDeleteEntry, (_event, input) => service.remove(input));
  ipc.handle(CoworkIpcChannel.MemoryReadRaw, () => service.readRaw());
  ipc.handle(CoworkIpcChannel.MemoryWriteRaw, (_event, input) => service.writeRaw(input));
  ipc.handle(CoworkIpcChannel.MemoryGetStats, () => service.stats());
}
