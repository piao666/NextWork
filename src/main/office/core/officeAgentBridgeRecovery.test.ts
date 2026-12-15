import type { BrowserWindow, IpcMainEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { OfficeAgentRequest, OfficeAgentToolResult } from '../../../shared/office/core/officeFile';
import { OfficeAgentBridge, type OfficeAgentBridgeOptions } from './officeAgentBridge';

const FILE = '/tmp/review.docx';

interface FakeAgentWindow {
  sent: OfficeAgentRequest[];
  respond: (response: unknown) => void;
}

function makeBridge(timeoutMs = 60_000, extra: Partial<OfficeAgentBridgeOptions> = {}): { bridge: OfficeAgentBridge; fake: FakeAgentWindow } {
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
    tools: ['word_read', 'word_edit', 'word_resolve_revisions'],
    requestChannel: 'artifact:word:agent-request',
    timeoutMs,
    editorName: 'Word',
    logTag: '[WordAgent]',
    ...extra,
  });
  const respond = (response: unknown): void => {
    bridge.handleResponse({ sender: webContents, senderFrame: mainFrame } as unknown as IpcMainEvent, response);
  };
  return { bridge, fake: { sent, respond } };
}

const textResult = (text: string, isError = true): OfficeAgentToolResult => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
});

const jsonResult = (payload: unknown, isError = false): OfficeAgentToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(payload) }],
  ...(isError ? { isError: true } : {}),
});

const outcome = (index: number, status: string, extra: Record<string, unknown> = {}) => ({
  origin: { list: 0, index }, status, ...extra,
});

async function timeOutEdit(bridge: OfficeAgentBridge, fake: FakeAgentWindow, path = FILE): Promise<OfficeAgentToolResult> {
  const sentBefore = fake.sent.length;
  const pending = bridge.call('word_edit', { path, edits: [{}] });
  expect(fake.sent).toHaveLength(sentBefore + 1);
  fake.respond({ requestId: fake.sent[sentBefore].requestId, ack: true });
  await vi.advanceTimersByTimeAsync(60_000);
  return pending;
}

describe('OfficeAgentBridge recovery boundaries (R3)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test('after two timeouts only a confirmed successful read unlocks edits and revision resolution', async () => {
    const { bridge, fake } = makeBridge();
    for (let index = 0; index < 2; index++) {
      const timedOut = await timeOutEdit(bridge, fake);
      expect(timedOut.isError).toBe(true);
      const payload = JSON.parse(timedOut.content[0].text) as { outcomes: { status: string }[] };
      expect(payload.outcomes.map(item => item.status)).toEqual(['unknown']);
    }
    expect(fake.sent).toHaveLength(2);

    const pausedEdit = await bridge.call('word_edit', { path: FILE, edits: [{}] });
    expect(pausedEdit.isError).toBe(true);
    expect(pausedEdit.content[0].text).toContain('timed out twice in a row');
    expect(pausedEdit.content[0].text).toContain('word_read');
    const pausedResolve = await bridge.call('word_resolve_revisions', { path: FILE, action: 'accept' });
    expect(pausedResolve.isError).toBe(true);
    expect(pausedResolve.content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(2);

    // Reads stay available. An acknowledgement alone does not confirm anything.
    const readPending = bridge.call('word_read', { path: FILE });
    expect(fake.sent).toHaveLength(3);
    fake.respond({ requestId: fake.sent[2].requestId, ack: true });
    const stillPausedAfterAck = await bridge.call('word_edit', { path: FILE, edits: [{}] });
    expect(stillPausedAfterAck.content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(3);
    // A failed read is a valid answer, but it does not confirm the document state.
    fake.respond({ requestId: fake.sent[2].requestId, result: textResult('The document could not be read.') });
    expect((await readPending).isError).toBe(true);
    expect((await bridge.call('word_edit', { path: FILE, edits: [{}] })).content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(3);

    // A malformed read reply is not confirmation either.
    const badRead = bridge.call('word_read', { path: FILE });
    expect(fake.sent).toHaveLength(4);
    fake.respond({ requestId: fake.sent[3].requestId, result: { content: 'not-a-tool-result' } });
    expect(await badRead).toEqual(textResult('The Word editor returned an invalid result.'));
    expect((await bridge.call('word_edit', { path: FILE, edits: [{}] })).content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(4);

    const goodRead = bridge.call('word_read', { path: FILE });
    expect(fake.sent).toHaveLength(5);
    fake.respond({ requestId: fake.sent[4].requestId, result: textResult('{"paragraphs":[]}', false) });
    expect((await goodRead).isError).toBeUndefined();
    const unlocked = bridge.call('word_edit', { path: FILE, edits: [{}] });
    expect(fake.sent).toHaveLength(6);
    fake.respond({ requestId: fake.sent[5].requestId, result: textResult('No edits were provided.') });
    expect((await unlocked).isError).toBe(true);
  });

  test('late replies to a timed-out call are ignored: no replay and no streak reset', async () => {
    const { bridge, fake } = makeBridge();
    const first = await timeOutEdit(bridge, fake);
    expect(first.isError).toBe(true);
    const firstId = fake.sent[0].requestId;

    fake.respond({ requestId: firstId, result: jsonResult({ outcomes: [outcome(0, 'applied')] }) });
    expect(fake.sent).toHaveLength(1);

    const second = await timeOutEdit(bridge, fake);
    expect(second.isError).toBe(true);
    expect(fake.sent[1].requestId).not.toBe(firstId);
    const paused = await bridge.call('word_edit', { path: FILE, edits: [{}] });
    expect(paused.content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(2);
  });

  test('read timeouts count toward the breaker without claiming a change was requested', async () => {
    const { bridge, fake } = makeBridge();
    for (let index = 0; index < 2; index++) {
      const pending = bridge.call('word_read', { path: FILE });
      fake.respond({ requestId: fake.sent[index].requestId, ack: true });
      await vi.advanceTimersByTimeAsync(60_000);
      const timedOut = await pending;
      expect(timedOut.isError).toBe(true);
      expect(timedOut.content[0].text).toContain('The Word editor accepted "word_read" but did not confirm within 60s.');
      expect(timedOut.content[0].text).toContain('This was a read-only call, so no document changes were requested by it.');
      expect(timedOut.content[0].text).not.toContain('MAY OR MAY NOT');
      expect(timedOut.content[0].text).not.toContain('do not retry the same call');
    }
    expect(fake.sent).toHaveLength(2);

    expect((await bridge.call('word_edit', { path: FILE, edits: [{}] })).content[0].text).toContain('timed out twice in a row');
    expect((await bridge.call('word_resolve_revisions', { path: FILE, action: 'accept' })).content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(2);

    const read = bridge.call('word_read', { path: FILE });
    expect(fake.sent).toHaveLength(3);
    fake.respond({ requestId: fake.sent[2].requestId, result: textResult('{"paragraphs":[]}', false) });
    expect((await read).isError).toBeUndefined();
    const unlocked = bridge.call('word_edit', { path: FILE, edits: [{}] });
    expect(fake.sent).toHaveLength(4);
    fake.respond({ requestId: fake.sent[3].requestId, result: textResult('No edits were provided.') });
    expect((await unlocked).isError).toBe(true);
  });

  test('PowerPoint pauses ppt_edit after mixed read/edit timeouts without a slides_edit tool', async () => {
    const { bridge, fake } = makeBridge(60_000, { tools: ['ppt_read', 'ppt_edit'], editorName: 'PowerPoint', logTag: '[SlidesAgent]' });
    const readPending = bridge.call('ppt_read', { path: '/tmp/a.pptx' });
    fake.respond({ requestId: fake.sent[0].requestId, ack: true });
    await vi.advanceTimersByTimeAsync(60_000);
    const readTimeout = await readPending;
    expect(readTimeout.content[0].text).toContain('The PowerPoint editor accepted "ppt_read" but did not confirm within 60s.');
    expect(readTimeout.content[0].text).not.toContain('MAY OR MAY NOT');

    const editPending = bridge.call('ppt_edit', { path: '/tmp/a.pptx', edits: [{}] });
    expect(fake.sent).toHaveLength(2);
    fake.respond({ requestId: fake.sent[1].requestId, ack: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await editPending).content[0].text).toContain('The changes MAY OR MAY NOT have been applied.');

    const paused = await bridge.call('ppt_edit', { path: '/tmp/a.pptx', edits: [{}] });
    expect(paused.isError).toBe(true);
    expect(paused.content[0].text).toContain('timed out twice in a row');
    expect(paused.content[0].text).toContain('ppt_read');
    expect(fake.sent).toHaveLength(2);

    const reread = bridge.call('ppt_read', { path: '/tmp/a.pptx' });
    expect(fake.sent).toHaveLength(3);
    fake.respond({ requestId: fake.sent[2].requestId, result: textResult('{"slides":[]}', false) });
    expect((await reread).isError).toBeUndefined();
    const allowed = bridge.call('ppt_edit', { path: '/tmp/a.pptx', edits: [{}] });
    expect(fake.sent).toHaveLength(4);
    fake.respond({ requestId: fake.sent[3].requestId, result: textResult('No edits were provided.') });
    expect((await allowed).isError).toBe(true);
  });

  test.each([
    ['malformed plain text', textResult('all done', false)],
    ['malformed non-text content', { content: [{ type: 'image', text: 'x' }] }],
    ['structured failure marked isError', jsonResult({ outcomes: [outcome(0, 'error', { error: 'refused' })] }, true)],
    ['structured failure without isError', jsonResult({ applied: 1, outcomes: [outcome(0, 'error', { error: 'refused' })] })],
    ['plain-text refusal', textResult('No edits were provided.')],
    ['blank plain-text error', textResult('   ')],
  ])('does not reset the timeout streak for %s', async (_label, reply) => {
    const { bridge, fake } = makeBridge();
    expect((await timeOutEdit(bridge, fake)).isError).toBe(true);
    const second = bridge.call('word_edit', { path: FILE, edits: [{}] });
    fake.respond({ requestId: fake.sent[1].requestId, result: reply });
    expect((await second).isError).toBe(true);
    expect((await timeOutEdit(bridge, fake)).isError).toBe(true);
    const paused = await bridge.call('word_edit', { path: FILE, edits: [{}] });
    expect(paused.content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(3);
  });

  test('a failed Excel edit result does not reset the timeout streak', async () => {
    const { bridge, fake } = makeBridge(60_000, { tools: ['excel_read', 'excel_edit'], editorName: 'Excel', logTag: '[SheetAgent]' });
    const firstTimeout = bridge.call('excel_edit', { path: '/tmp/a.xlsx', edits: [{}] });
    fake.respond({ requestId: fake.sent[0].requestId, ack: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await firstTimeout).isError).toBe(true);

    const failedEdit = bridge.call('excel_edit', { path: '/tmp/a.xlsx', edits: [{}] });
    fake.respond({ requestId: fake.sent[1].requestId, result: textResult('failed') });
    expect((await failedEdit).isError).toBe(true);

    const secondTimeout = bridge.call('excel_edit', { path: '/tmp/a.xlsx', edits: [{}] });
    fake.respond({ requestId: fake.sent[2].requestId, ack: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await secondTimeout).isError).toBe(true);

    const paused = await bridge.call('excel_edit', { path: '/tmp/a.xlsx', edits: [{}] });
    expect(paused.content[0].text).toContain('timed out twice in a row');
    expect(fake.sent).toHaveLength(3);
  });

  test('pause state is per file and per bridge instance, never persisted across a fresh bridge', async () => {
    const first = makeBridge();
    await timeOutEdit(first.bridge, first.fake);
    await timeOutEdit(first.bridge, first.fake);
    expect((await first.bridge.call('word_edit', { path: FILE, edits: [{}] })).content[0].text).toContain('timed out twice in a row');
    const otherFile = first.bridge.call('word_edit', { path: '/tmp/other.docx', edits: [{}] });
    expect(first.fake.sent).toHaveLength(3);
    first.fake.respond({ requestId: first.fake.sent[2].requestId, result: textResult('No edits were provided.') });
    expect((await otherFile).isError).toBe(true);

    const fresh = makeBridge();
    const allowed = fresh.bridge.call('word_edit', { path: FILE, edits: [{}] });
    expect(fresh.fake.sent).toHaveLength(1);
    fresh.fake.respond({ requestId: fresh.fake.sent[0].requestId, result: textResult('No edits were provided.') });
    expect((await allowed).isError).toBe(true);
  });
});
