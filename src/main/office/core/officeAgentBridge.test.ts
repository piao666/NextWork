import type { BrowserWindow, IpcMainEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { OfficeAgentRequest, OfficeAgentResponse } from '../../../shared/office/core/officeFile';
import { wordAgentTimeoutMs } from '../../../shared/office/word/wordAgent';
import {
  isOfficeAgentTimeoutSentinel, OFFICE_AGENT_TIMEOUT_SENTINEL, OfficeAgentBridge, type OfficeAgentBridgeOptions,
} from './officeAgentBridge';

/**
 * 桥接层的三条路径（2026-11-27 新增）：
 *   1. 没有编辑器回执 → 3s 快速失败，且文案指向「换个路子」而不是「重试」；
 *   2. 有回执但工具算不完 → 等满 timeoutMs 才失败；
 *   3. 有回执且正常返回 → 原样透传结果。
 * 背景：excel_read 实测连调 5 次全部等满 60s，模型白烧 5 分钟后改道自写脚本拆 OOXML。
 */

interface FakeWindow {
  window: BrowserWindow;
  webContents: { mainFrame: unknown; isDestroyed: () => boolean };
  sent: OfficeAgentRequest[];
  respond: (response: OfficeAgentResponse) => void;
}

function makeBridge(timeoutMs = 60_000, extra: Partial<OfficeAgentBridgeOptions> = {}): { bridge: OfficeAgentBridge; fake: FakeWindow } {
  const sent: OfficeAgentRequest[] = [];
  const mainFrame = {};
  const webContents = {
    mainFrame,
    isDestroyed: () => false,
    send: (_channel: string, request: OfficeAgentRequest) => { sent.push(request); },
  };
  const window = { webContents, isDestroyed: () => false } as unknown as BrowserWindow;
  const bridge = new OfficeAgentBridge({
    getWindow: () => window,
    tools: ['excel_read', 'excel_edit'],
    requestChannel: 'office:sheet:agent-request',
    timeoutMs,
    editorName: 'Excel',
    logTag: '[SheetAgent]',
    ...extra,
  });
  const respond = (response: OfficeAgentResponse): void => {
    bridge.handleResponse(
      { sender: webContents, senderFrame: mainFrame } as unknown as IpcMainEvent,
      response,
    );
  };
  return { bridge, fake: { window, webContents, sent, respond } };
}

describe('OfficeAgentBridge acknowledgement', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test('fails fast when no editor acknowledges, and does not tell the agent to retry', async () => {
    const { bridge, fake } = makeBridge();
    const pending = bridge.call('excel_read', { path: 'C:/tmp/a.xlsx' });
    expect(fake.sent).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false); // 还没到 3s，不该提前失败

    await vi.advanceTimersByTimeAsync(2);
    const result = await pending;
    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain('No Excel editor is handling this file');
    expect(text).toContain('retrying will fail the same way');
    expect(text).toContain('openpyxl');
    expect(text).not.toContain('try again');
    // 快速失败远早于工具超时
    expect(text).not.toContain('60s');
  });

  test('keeps waiting for the full timeout once the editor acknowledged', async () => {
    const { bridge, fake } = makeBridge(60_000);
    const pending = bridge.call('excel_read', { path: 'C:/tmp/a.xlsx' });
    fake.respond({ requestId: fake.sent[0].requestId, ack: true } as OfficeAgentResponse);

    await vi.advanceTimersByTimeAsync(10_000);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false); // 已接管，3s 那道闸不该触发

    await vi.advanceTimersByTimeAsync(50_000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('did not confirm within 60s');
    expect(result.content[0].text).toContain('The Excel editor accepted "excel_read" but did not confirm within 60s.');
    expect(result.content[0].text).toContain('This was a read-only call, so no document changes were requested by it.');
    expect(result.content[0].text).toContain('You may retry this read-only call when the editor is responsive.');
    expect(result.content[0].text).not.toContain('MAY OR MAY NOT');
    expect(result.content[0].text).not.toContain('do not retry the same call');
  });

  test('passes a normal result through after acknowledging', async () => {
    const { bridge, fake } = makeBridge();
    const pending = bridge.call('excel_read', { path: 'C:/tmp/a.xlsx' });
    const { requestId } = fake.sent[0];
    fake.respond({ requestId, ack: true } as OfficeAgentResponse);
    await vi.advanceTimersByTimeAsync(5_000);
    fake.respond({ requestId, result: { content: [{ type: 'text', text: '{"sheets":["总览"]}' }] } });

    const result = await pending;
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe('{"sheets":["总览"]}');
  });

  test('a result without any acknowledgement still resolves', async () => {
    const { bridge, fake } = makeBridge();
    const pending = bridge.call('excel_read', { path: 'C:/tmp/a.xlsx' });
    fake.respond({ requestId: fake.sent[0].requestId, result: { content: [{ type: 'text', text: 'ok' }] } });
    const result = await pending;
    expect(result.content[0].text).toBe('ok');
  });

  test('rejects replies from a foreign sender', async () => {
    const { bridge, fake } = makeBridge();
    const pending = bridge.call('excel_read', { path: 'C:/tmp/a.xlsx' });
    bridge.handleResponse(
      { sender: {}, senderFrame: {} } as unknown as IpcMainEvent,
      { requestId: fake.sent[0].requestId, result: { content: [{ type: 'text', text: 'spoofed' }] } },
    );
    await vi.advanceTimersByTimeAsync(3_001);
    const result = await pending;
    expect(result.content[0].text).not.toContain('spoofed');
    expect(result.isError).toBe(true);
  });

  test('cancelAll clears both timers and fails outstanding calls', async () => {
    const { bridge } = makeBridge();
    const pending = bridge.call('excel_read', { path: 'C:/tmp/a.xlsx' });
    bridge.cancelAll('The editor window reloaded.');
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('The editor window reloaded.');
  });

  test('uses the per-call timeout and lets edit batches scale with their size', async () => {
    const { bridge: sheetBridge, fake: sheetFake } = makeBridge(60_000, {
      timeoutForTool: (tool, args) => tool === 'excel_edit' ? 30_000 + 3_000 * ((args.edits as unknown[])?.length ?? 0) : 60_000,
    });
    const pending = sheetBridge.call('excel_edit', { path: 'C:/tmp/a.xlsx', edits: [{}, {}] });
    sheetFake.respond({ requestId: sheetFake.sent[0].requestId, ack: true } as OfficeAgentResponse);
    await vi.advanceTimersByTimeAsync(35_999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.content[0].text).toContain('did not confirm within 36s');
    expect(wordAgentTimeoutMs('word_edit', { edits: [{}] })).toBe(33_000);
    expect(wordAgentTimeoutMs('word_edit', { edits: Array.from({ length: 200 }, () => ({})) })).toBe(180_000);
    expect(wordAgentTimeoutMs('word_read', {})).toBe(60_000);
  });

  test('pauses edits after two consecutive timeouts until a confirmed call resets the streak', async () => {
    const { bridge, fake } = makeBridge(60_000);
    for (let index = 0; index < 2; index++) {
      const pending = bridge.call('excel_edit', { path: 'C:/tmp/a.xlsx', edits: [{}] });
      fake.respond({ requestId: fake.sent[index].requestId, ack: true } as OfficeAgentResponse);
      await vi.advanceTimersByTimeAsync(60_000);
      await pending;
    }
    expect(fake.sent).toHaveLength(2);
    const paused = await bridge.call('excel_edit', { path: 'C:/tmp/a.xlsx', edits: [{}] });
    expect(paused.isError).toBe(true);
    expect(paused.content[0].text).toContain('timed out twice in a row');
    expect(paused.content[0].text).toContain('ask the user');
    expect(fake.sent).toHaveLength(2);
    // A confirmed read for the same file clears the streak so a later edit is allowed again.
    const read = bridge.call('excel_read', { path: 'C:/tmp/a.xlsx' });
    fake.respond({ requestId: fake.sent[2].requestId, result: { content: [{ type: 'text', text: '{}' }] } });
    await read;
    bridge.call('excel_edit', { path: 'C:/tmp/a.xlsx', edits: [{}] });
    expect(fake.sent).toHaveLength(4);
  });

  test('a word_edit timeout reports unknown per-edit outcomes and the sentinel is identity-only', async () => {
    expect(isOfficeAgentTimeoutSentinel(OFFICE_AGENT_TIMEOUT_SENTINEL)).toBe(true);
    expect(isOfficeAgentTimeoutSentinel({ ...OFFICE_AGENT_TIMEOUT_SENTINEL })).toBe(false);
    const sent: OfficeAgentRequest[] = [];
    const mainFrame = {};
    const webContents = { mainFrame, isDestroyed: () => false, send: (_channel: string, request: OfficeAgentRequest) => { sent.push(request); } };
    const window = { webContents, isDestroyed: () => false } as unknown as BrowserWindow;
    const bridge = new OfficeAgentBridge({
      getWindow: () => window, tools: ['word_read', 'word_edit'], requestChannel: 'artifact:word:agent-request',
      timeoutMs: 60_000, editorName: 'Word', logTag: '[WordAgent]',
    });
    const pending = bridge.call('word_edit', { path: 'C:/tmp/a.docx', edits: [{}, {}] });
    bridge.handleResponse(
      { sender: webContents, senderFrame: mainFrame } as unknown as IpcMainEvent,
      { requestId: sent[0].requestId, ack: true } as OfficeAgentResponse,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await pending;
    expect(result.isError).toBe(true);
    const payload = JSON.parse(result.content[0].text) as { unconfirmed: number; outcomes: { status: string }[] };
    expect(payload.unconfirmed).toBe(2);
    expect(payload.outcomes.map(outcome => outcome.status)).toEqual(['unknown', 'unknown']);
  });
});
