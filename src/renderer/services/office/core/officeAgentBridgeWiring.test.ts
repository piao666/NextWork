import type { BrowserWindow, IpcMainEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { OfficeAgentBridge } from '../../../../main/office/core/officeAgentBridge';
import type { OfficeAgentRequest, OfficeAgentResponse, OfficeAgentToolResult } from '../../../../shared/office/core/officeFile';
import { installOfficeAgentBridges } from '../officeFormats';

/**
 * 接线回归（2026-11-30，修复项 F-01）。
 *
 * 背景：`installOfficeAgentBridges()` 2026-11-13 引入时漏了调用点，被 tree-shaking 从渲染
 * bundle 里摇掉，发布版 1.1.44 三个 Office 编辑器的 agent 工具全部必然报
 * 「No Excel editor is handling this file」。上游已在 App.tsx 补上接线，但这条链路此前
 * 零测试覆盖，同类断线可以再次静默发生。
 *
 * 本文件跑通「主进程发请求 → 渲染层 ack → 工具结果回传」的完整链路，Word / Sheet / Slides
 * 各一条，并验证返回的清理函数真的摘掉监听。
 */

const handlers = vi.hoisted(() => ({
  word: vi.fn(),
  sheet: vi.fn(),
  slides: vi.fn(),
}));

// loadAgent 是动态 import，真实模块会拉起编辑器引擎；测试里换成受控的假处理器。
vi.mock('../word/wordAgent', () => ({ handleWordAgentRequest: handlers.word }));
vi.mock('../sheet/sheetAgent', () => ({ handleSheetAgentRequest: handlers.sheet }));
vi.mock('../slides/slidesAgent', () => ({ handleSlidesAgentRequest: handlers.slides }));

interface Harness {
  /** 主进程侧的桥；工具调用从这里进来。 */
  bridge: OfficeAgentBridge;
  /** 主进程收到的请求（webContents.send 的载荷）。 */
  sent: OfficeAgentRequest[];
  /** 渲染层经由 preload 回给主进程的消息，按顺序排列（ack 在前、结果在后）。 */
  responses: OfficeAgentResponse[];
  /** 渲染层监听是否仍然挂着。 */
  isListening: () => boolean;
}

type Wiring = Record<'word' | 'sheet' | 'slides', Harness>;

/**
 * 把 `window.electron.artifact.office` 换成三条假桥：`onAgentRequest` 收监听，
 * `respondAgent` 把回执投回主进程的 `OfficeAgentBridge.handleResponse`。
 *
 * 注意：渲染层收到请求后会**先 ack、再**异步 import 引擎并回结果，两条消息都走
 * `respondAgent`。这里记录整条消息流，测试据此断言「ack 在 3s 内到达、结果随后回传」。
 */
function wireBridges(): Wiring {
  const offices: Record<string, unknown> = {};
  const harnesses = {} as Record<'word' | 'sheet' | 'slides', Harness>;

  const ids = [
    { id: 'word', editorName: 'Word', tool: 'word_read', logTag: '[WordAgent]' },
    { id: 'sheet', editorName: 'Excel', tool: 'excel_read', logTag: '[SheetAgent]' },
    { id: 'slides', editorName: 'PowerPoint', tool: 'ppt_read', logTag: '[SlidesAgent]' },
  ] as const;

  for (const { id, editorName, tool, logTag } of ids) {
    const listeners = new Set<(request: OfficeAgentRequest) => void>();
    const sent: OfficeAgentRequest[] = [];
    const responses: OfficeAgentResponse[] = [];
    const mainFrame = {};
    const webContents = {
      mainFrame,
      isDestroyed: () => false,
      send: (_channel: string, request: OfficeAgentRequest) => {
        sent.push(request);
        // 主进程发出即唤醒渲染层监听（真实链路里是 IPC 投递）。
        for (const listener of listeners) listener(request);
      },
    };
    const window = { webContents, isDestroyed: () => false } as unknown as BrowserWindow;
    const bridge = new OfficeAgentBridge({
      getWindow: () => window,
      tools: [tool],
      requestChannel: `artifact:${id}:agent-request`,
      timeoutMs: 60_000,
      editorName,
      logTag,
    });
    const respond = (response: OfficeAgentResponse): void => {
      responses.push(response);
      bridge.handleResponse(
        { sender: webContents, senderFrame: mainFrame } as unknown as IpcMainEvent,
        response,
      );
    };

    offices[id] = {
      onAgentRequest: (listener: (request: OfficeAgentRequest) => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      respondAgent: respond,
    };
    harnesses[id] = { bridge, sent, responses, isListening: () => listeners.size > 0 };
  }

  vi.stubGlobal('window', { electron: { artifact: { office: offices } } });

  return harnesses;
}

/** 一个正常的工具结果。 */
const reply = (text: string): OfficeAgentToolResult => ({ content: [{ type: 'text', text }] });

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('installOfficeAgentBridges wiring', () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    handlers.word.mockReset();
    handlers.sheet.mockReset();
    handlers.slides.mockReset();
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test.each([
    { id: 'word' as const, tool: 'word_read', handler: () => handlers.word, expected: '{"paragraphs":["总览"]}' },
    { id: 'sheet' as const, tool: 'excel_read', handler: () => handlers.sheet, expected: '{"sheets":["总览"]}' },
    { id: 'slides' as const, tool: 'ppt_read', handler: () => handlers.slides, expected: '{"slides":["封面"]}' },
  ])('$id: acknowledges within 3s, then returns the tool result', async ({ id, tool, handler, expected }) => {
    // 引擎的应答由测试控制，才能观察「先 ack、后结果」两个阶段。
    const engine = deferred<OfficeAgentToolResult>();
    handler().mockReturnValue(engine.promise);

    const wiring = wireBridges();
    stop = installOfficeAgentBridges();
    const harness = wiring[id];
    expect(harness.isListening()).toBe(true);

    const pending = harness.bridge.call(tool, { path: 'C:/tmp/demo' });
    expect(harness.sent).toHaveLength(1);
    const { requestId } = harness.sent[0];
    expect(harness.sent[0].tool).toBe(tool);

    // 第一条回给主进程的消息就是 ack，且发生在引擎加载之前。
    expect(harness.responses).toHaveLength(1);
    expect(harness.responses[0]).toEqual({ requestId, ack: true });

    await vi.advanceTimersByTimeAsync(0);
    expect(handler()).toHaveBeenCalledWith({ requestId, tool, args: { path: 'C:/tmp/demo' } });

    // 已经 ack：3s 的快速失败闸不该触发，调用仍在等工具超时。
    await vi.advanceTimersByTimeAsync(3_001);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    // 结果回传，主进程原样透传。
    engine.resolve(reply(expected));
    const result = await pending;
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe(expected);
    expect(harness.responses[1]).toEqual({ requestId, result: reply(expected) });
  });

  test('uninstalling removes every listener, so tool calls fail fast again', async () => {
    const wiring = wireBridges();
    stop = installOfficeAgentBridges();
    const harness = wiring.sheet;
    expect(harness.isListening()).toBe(true);

    stop();
    stop = undefined;
    expect(harness.isListening()).toBe(false);

    const result = await (async () => {
      const pending = harness.bridge.call('excel_read', { path: 'C:/tmp/demo.xlsx' });
      await vi.advanceTimersByTimeAsync(3_001);
      return pending;
    })();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No Excel editor is handling this file');
  });

  test('a throwing engine still answers with an error result instead of hanging', async () => {
    handlers.word.mockRejectedValue(new Error('boom'));
    const wiring = wireBridges();
    stop = installOfficeAgentBridges();
    const harness = wiring.word;

    const pending = harness.bridge.call('word_read', { path: 'C:/tmp/demo.docx' });
    await vi.advanceTimersByTimeAsync(0);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('The NextWork Word editor failed: boom');
  });
});
