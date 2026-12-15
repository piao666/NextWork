import { randomUUID } from 'node:crypto';

import type { BrowserWindow, IpcMainEvent } from 'electron';

import type { OfficeAgentRequest, OfficeAgentResponse, OfficeAgentToolResult } from '../../../shared/office/core/officeFile';
import { WordAgentTool } from '../../../shared/office/word/wordAgent';
import { verifyOfficeAgentToolResult } from './officeAgentWordResult';

const failure = (text: string): OfficeAgentToolResult => ({ content: [{ type: 'text', text }], isError: true });

export const OFFICE_AGENT_MAX_CONSECUTIVE_TIMEOUTS = 2;

/** Identity sentinel for a call whose outcome is unconfirmed; JSON copies must not match. */
export const OFFICE_AGENT_TIMEOUT_SENTINEL = Object.freeze({ kind: 'office-agent-timeout' as const });
export function isOfficeAgentTimeoutSentinel(value: unknown): value is typeof OFFICE_AGENT_TIMEOUT_SENTINEL {
  return value === OFFICE_AGENT_TIMEOUT_SENTINEL;
}

interface PendingCall {
  resolve: (result: OfficeAgentToolResult) => void;
  timer: ReturnType<typeof setTimeout>;
  /** File key, used for the consecutive-timeout circuit breaker. */
  key: string;
  tool: string;
  /** Edit count from the request, used to verify the per-edit outcomes the renderer reports. */
  expectedEditCount: number;
  /** 渲染端是否已回执接管；未回执说明没有任何编辑器在监听。 */
  acked: boolean;
  ackTimer?: ReturnType<typeof setTimeout>;
}

/**
 * 等渲染端回执接管的上限（2026-11-27）。回执只是一次 IPC 往返，正常在毫秒级；
 * 3s 足够覆盖渲染进程繁忙（大文档加载中）的情形，又远小于 60s 的工具超时。
 * 超时未回执 = 没有编辑器接管，立刻失败，不再让模型白等一分钟。
 */
const ACK_TIMEOUT_MS = 3000;

export interface OfficeAgentBridgeOptions {
  getWindow: () => BrowserWindow | null;
  tools: readonly string[];
  requestChannel: string;
  timeoutMs: number;
  /** Product name used in messages the agent reads, e.g. `Excel`. */
  editorName: string;
  logTag: string;
  /** Per-call timeout, e.g. an edit batch scaling with its edit count. */
  timeoutForTool?: (tool: string, args: Record<string, unknown>) => number;
  /** Whether a tool mutates the document: gates pausing and selects mutation timeout wording. */
  isMutatingTool?: (tool: string) => boolean;
}

/**
 * Forwards agent tool calls to the main window, whose renderer owns the live editor. Only
 * that window's top frame may answer, and every call ends within the timeout.
 */
export class OfficeAgentBridge {
  private readonly pending = new Map<string, PendingCall>();
  private readonly tools: Set<string>;
  /**
   * Per-file count of acknowledged calls that reached the tool timeout, including reads.
   * Non-mutating calls stay available; edits and resolutions pause at the limit.
   */
  private readonly consecutiveTimeouts = new Map<string, number>();

  constructor(private readonly options: OfficeAgentBridgeOptions) {
    this.tools = new Set(options.tools);
  }

  /** Accept a reply from the renderer; anything else is ignored. */
  handleResponse = (event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>, response: unknown): void => {
    const owner = this.options.getWindow()?.webContents;
    if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame) return;
    const { requestId, result, ack } = (response ?? {}) as Partial<OfficeAgentResponse>;
    const call = typeof requestId === 'string' ? this.pending.get(requestId) : undefined;
    if (!call) return;
    // 回执：只解除「没人接管」的快速失败，工具本身的超时继续等。
    if (ack && !result) {
      call.acked = true;
      if (call.ackTimer) {
        clearTimeout(call.ackTimer);
        call.ackTimer = undefined;
      }
      return;
    }
    clearTimeout(call.timer);
    if (call.ackTimer) clearTimeout(call.ackTimer);
    this.pending.delete(requestId!);
    const verified = verifyOfficeAgentToolResult(call.tool, call.expectedEditCount, result, this.options.editorName);
    // Only a valid, non-error completion breaks the timeout streak for this file. Malformed
    // replies, failed edits and acknowledgements leave the breaker closed.
    if (verified.valid && verified.result.isError !== true) this.consecutiveTimeouts.delete(call.key);
    call.resolve(verified.result);
  };

  private isMutating(tool: string): boolean {
    if (this.options.isMutatingTool) return this.options.isMutatingTool(tool);
    return /_edit$/i.test(tool) || tool === WordAgentTool.ResolveRevisions;
  }

  private readToolName(): string {
    return this.options.tools.find(tool => /_read$/i.test(tool)) ?? 'the read tool';
  }

  private timeoutResult(tool: string, args: Record<string, unknown>, timeoutMs: number): OfficeAgentToolResult {
    const seconds = Math.round(timeoutMs / 1000);
    const readTool = this.readToolName();
    if (!this.isMutating(tool)) {
      return failure(`The ${this.options.editorName} editor accepted "${tool}" but did not confirm within ${seconds}s. This was a read-only call, so no document changes were requested by it. You may retry this read-only call when the editor is responsive.`);
    }
    const text = `The ${this.options.editorName} editor accepted "${tool}" but did not confirm within ${seconds}s. The changes MAY OR MAY NOT have been applied. Call ${readTool} first and check whether the changes are already present before deciding what to do; do not retry the same call, because retrying an applied edit would duplicate it.`;
    if (tool === WordAgentTool.Edit && Array.isArray(args.edits)) {
      const outcomes = (args.edits as unknown[]).map((_, index) => ({
        origin: { list: 0, index }, status: 'unknown', error: text,
      }));
      return failure(JSON.stringify({ error: text, unconfirmed: outcomes.length, outcomes }));
    }
    return failure(text);
  }

  call(tool: string, args: Record<string, unknown>): Promise<OfficeAgentToolResult> {
    const { editorName } = this.options;
    if (!this.tools.has(tool)) return Promise.resolve(failure(`Unknown ${editorName} tool "${tool}".`));
    const key = typeof args.path === 'string' ? args.path.trim() : '';
    const expectedEditCount = tool === WordAgentTool.Edit && Array.isArray(args.edits) ? args.edits.length : 0;
    if (this.isMutating(tool) && (this.consecutiveTimeouts.get(key) ?? 0) >= OFFICE_AGENT_MAX_CONSECUTIVE_TIMEOUTS) {
      return Promise.resolve(failure(`The ${editorName} editor timed out twice in a row for this file, so further edits are paused. Call ${this.readToolName()} to check the document and ask the user how to continue before trying another edit.`));
    }
    const window = this.options.getWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      return Promise.resolve(failure(`KoniKoni's main window is not open, so the ${editorName} editor is unavailable.`));
    }
    const requestId = randomUUID();
    const timeoutMs = Math.max(0, this.options.timeoutForTool?.(tool, args) ?? this.options.timeoutMs);
    return new Promise(resolve => {
      const settle = (result: OfficeAgentToolResult): void => {
        const call = this.pending.get(requestId);
        if (!call) return;
        clearTimeout(call.timer);
        if (call.ackTimer) clearTimeout(call.ackTimer);
        this.pending.delete(requestId);
        resolve(result);
      };
      const timer = setTimeout(() => {
        // Every acknowledged timeout counts, including reads; call() gates only mutating tools.
        const failures = (this.consecutiveTimeouts.get(key) ?? 0) + 1;
        this.consecutiveTimeouts.set(key, failures);
        console.warn(`${this.options.logTag} Tool ${tool} timed out after ${timeoutMs}ms (${failures} consecutive)`);
        settle(this.timeoutResult(tool, args, timeoutMs));
      }, timeoutMs);
      // 没有任何编辑器接管时快速失败：否则模型每次都白等满 timeoutMs（实测 5×60s）。
      const ackTimer = setTimeout(() => {
        const call = this.pending.get(requestId);
        if (!call || call.acked) return;
        console.warn(`${this.options.logTag} Tool ${tool} got no editor acknowledgement within ${ACK_TIMEOUT_MS}ms`);
        settle(failure(`No ${editorName} editor is handling this file, so "${tool}" cannot run. This is not a size or loading problem — retrying will fail the same way. Ask the user to open the file in the NextWork ${editorName} editor, or work on it with the office skills instead (openpyxl / SheetJS for spreadsheets, the docx skill for Word). Do not hand-edit the OOXML zip.`));
      }, ACK_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, timer, key, tool, expectedEditCount, acked: false, ackTimer });
      window.webContents.send(this.options.requestChannel, { requestId, tool, args } satisfies OfficeAgentRequest);
    });
  }

  /** Fail outstanding calls, e.g. when the renderer reloads. */
  cancelAll(reason: string): void {
    for (const [requestId, call] of this.pending) {
      clearTimeout(call.timer);
      if (call.ackTimer) clearTimeout(call.ackTimer);
      call.resolve(failure(reason));
      this.pending.delete(requestId);
    }
  }
}
