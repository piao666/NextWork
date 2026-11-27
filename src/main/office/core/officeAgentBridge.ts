import { randomUUID } from 'node:crypto';

import type { BrowserWindow, IpcMainEvent } from 'electron';

import type { OfficeAgentRequest, OfficeAgentResponse, OfficeAgentToolResult } from '../../../shared/office/core/officeFile';

const failure = (text: string): OfficeAgentToolResult => ({ content: [{ type: 'text', text }], isError: true });

function isToolResult(value: unknown): value is OfficeAgentToolResult {
  const result = value as OfficeAgentToolResult | null;
  return !!result && Array.isArray(result.content)
    && result.content.every(block => block && block.type === 'text' && typeof block.text === 'string');
}

interface PendingCall {
  resolve: (result: OfficeAgentToolResult) => void;
  timer: ReturnType<typeof setTimeout>;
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
}

/**
 * Forwards agent tool calls to the main window, whose renderer owns the live editor. Only
 * that window's top frame may answer, and every call ends within the timeout.
 */
export class OfficeAgentBridge {
  private readonly pending = new Map<string, PendingCall>();
  private readonly tools: Set<string>;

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
    call.resolve(isToolResult(result) ? result : failure(`The ${this.options.editorName} editor returned an invalid result.`));
  };

  call(tool: string, args: Record<string, unknown>): Promise<OfficeAgentToolResult> {
    const { editorName } = this.options;
    if (!this.tools.has(tool)) return Promise.resolve(failure(`Unknown ${editorName} tool "${tool}".`));
    const window = this.options.getWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      return Promise.resolve(failure(`NextWork's main window is not open, so the ${editorName} editor is unavailable.`));
    }
    const requestId = randomUUID();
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
        console.warn(`${this.options.logTag} Tool ${tool} timed out after ${this.options.timeoutMs}ms`);
        settle(failure(`The ${editorName} editor accepted "${tool}" but did not finish within ${Math.round(this.options.timeoutMs / 1000)}s. Do not retry the same call. Read or edit the file with the office skills instead (openpyxl / SheetJS for spreadsheets, the docx skill for Word), and tell the user the in-app editor did not respond.`));
      }, this.options.timeoutMs);
      // 没有任何编辑器接管时快速失败：否则模型每次都白等满 timeoutMs（实测 5×60s）。
      const ackTimer = setTimeout(() => {
        const call = this.pending.get(requestId);
        if (!call || call.acked) return;
        console.warn(`${this.options.logTag} Tool ${tool} got no editor acknowledgement within ${ACK_TIMEOUT_MS}ms`);
        settle(failure(`No ${editorName} editor is handling this file, so "${tool}" cannot run. This is not a size or loading problem — retrying will fail the same way. Ask the user to open the file in the NextWork ${editorName} editor, or work on it with the office skills instead (openpyxl / SheetJS for spreadsheets, the docx skill for Word). Do not hand-edit the OOXML zip.`));
      }, ACK_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, timer, acked: false, ackTimer });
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
