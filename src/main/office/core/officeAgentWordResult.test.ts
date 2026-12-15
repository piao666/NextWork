import type { BrowserWindow, IpcMainEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { OfficeAgentRequest, OfficeAgentToolResult } from '../../../shared/office/core/officeFile';
import { WORD_REVIEW_UNAVAILABLE_REASON, WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE } from '../../../shared/office/word/wordAgent';
import { OfficeAgentBridge, type OfficeAgentBridgeOptions } from './officeAgentBridge';

const FILE = '/tmp/review.docx';
const EDITS = [{}, {}];

interface FakeWordWindow {
  sent: OfficeAgentRequest[];
  respond: (response: unknown) => void;
}

function makeWordBridge(timeoutMs = 60_000, extra: Partial<OfficeAgentBridgeOptions> = {}): { bridge: OfficeAgentBridge; fake: FakeWordWindow } {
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

const jsonResult = (payload: unknown, isError = false): OfficeAgentToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

const textResult = (text: string, isError = true): OfficeAgentToolResult => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
});

const outcome = (index: number, status: string, extra: Record<string, unknown> = {}) => ({
  origin: { list: 0, index }, status, ...extra,
});

interface VerifiedPayload {
  total: number;
  applied: number;
  proposed: number;
  unconfirmed: number;
  failed: number;
  changed: boolean;
  revision?: number;
  commits?: number;
  paragraphs?: { id: string; text: string }[];
  warnings?: string[];
  createdRevisionIds?: string[];
  saved?: boolean;
  saveProblem?: string;
  error?: string;
  message?: string;
  outcomes: { origin: { list: number; index: number }; status: string; reason?: string; error?: string; matches?: number; conflict?: unknown }[];
}

const parsePayload = (result: OfficeAgentToolResult): VerifiedPayload => JSON.parse(result.content[0].text) as VerifiedPayload;

async function answerEdit(payload: unknown, isError = false): Promise<OfficeAgentToolResult> {
  const { bridge, fake } = makeWordBridge();
  const rawOutcomes = typeof payload === 'object' && payload !== null && 'outcomes' in payload
    ? (payload as { outcomes?: unknown }).outcomes : undefined;
  const edits = Array.from({ length: Array.isArray(rawOutcomes) ? rawOutcomes.length : EDITS.length }, () => ({}));
  const pending = bridge.call('word_edit', { path: FILE, edits });
  fake.respond({ requestId: fake.sent[0].requestId, result: jsonResult(payload, isError) });
  return pending;
}

describe('main-process verification of Word edit results', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test('rebuilds counts and metadata from valid outcomes instead of trusting renderer summary fields', async () => {
    const { bridge, fake } = makeWordBridge();
    const pending = bridge.call('word_edit', { path: FILE, edits: [{}, {}, {}] });
    fake.respond({
      requestId: fake.sent[0].requestId,
      result: jsonResult({
        revision: 7, applied: 99, proposed: 99, unconfirmed: 99, failed: 99, changed: false, commits: 3,
        saved: true, warnings: ['style skipped', 42], paragraphs: [{ id: '1A2B3C4D', text: 'new' }, { id: 7, text: 'bad' }],
        createdRevisionIds: ['r1', 'r2', 3],
        outcomes: [outcome(0, 'applied'), outcome(1, 'applied-unmanaged'), outcome(2, 'proposed')],
        injected: 'drop me',
      }),
    });
    const result = await pending;
    expect(result.isError).toBeUndefined();
    const payload = parsePayload(result);
    expect(payload).toMatchObject({
      revision: 7, commits: 3, saved: true, total: 3, applied: 2, proposed: 1, unconfirmed: 0, failed: 0, changed: true,
      warnings: ['style skipped'], paragraphs: [{ id: '1A2B3C4D', text: 'new' }], createdRevisionIds: ['r1', 'r2'],
    });
    expect(payload).not.toHaveProperty('injected');
  });

  test('marks a replied batch as an error when any per-edit outcome failed, even if renderer claims success', async () => {
    const { bridge, fake } = makeWordBridge();
    const pending = bridge.call('word_edit', { path: FILE, edits: [{}, {}, {}] });
    fake.respond({
      requestId: fake.sent[0].requestId,
      result: jsonResult({
        applied: 99, proposed: 99, commits: 1, outcomes: [
          outcome(0, 'applied'),
          outcome(1, 'error', { error: 'Edit #2 was refused.' }),
          outcome(2, 'skipped', { reason: 'previous-edit-failed' }),
        ],
      }),
    });
    const result = await pending;
    expect(result.isError).toBe(true);
    const payload = parsePayload(result);
    expect(payload).toMatchObject({ total: 3, applied: 1, proposed: 0, unconfirmed: 0, failed: 2, changed: true, commits: 1 });
    expect(payload.outcomes[1].error).toBe('Edit #2 was refused.');
    expect(payload.outcomes[2].reason).toBe('previous-edit-failed');
  });

  test('keeps a renderer-reported failure as an error even when every outcome is marked applied', async () => {
    const result = await answerEdit({ outcomes: [outcome(0, 'applied')] }, true);
    expect(result.isError).toBe(true);
    expect(parsePayload(result)).toMatchObject({ total: 1, applied: 1, proposed: 0, failed: 0, changed: true });
  });

  test('never accepts unknown or invented states from the renderer and recounts them as failures', async () => {
    const result = await answerEdit({
      applied: 3, proposed: 0, unconfirmed: 1, changed: true,
      outcomes: [
        outcome(0, 'applied'),
        outcome(1, 'unknown', { error: 'trust me', reason: 'forged', matches: 9 }),
        outcome(2, 'definitely-not-a-state'),
      ],
    });
    expect(result.isError).toBe(true);
    const payload = parsePayload(result);
    expect(payload).toMatchObject({ total: 3, applied: 1, proposed: 0, unconfirmed: 0, failed: 2, changed: true });
    expect(payload.outcomes[1]).toEqual({
      origin: { list: 0, index: 1 }, status: 'error', error: 'The Word editor did not report a result for this edit.',
    });
    expect(payload.outcomes[2]).toEqual({
      origin: { list: 0, index: 2 }, status: 'error', error: 'The Word editor did not report a result for this edit.',
    });
  });

  test('validates and preserves structured pending-revision conflicts while dropping malformed ones', async () => {
    const revision = { id: 'r-1', type: 'Replace', author: 'Alice', date: '2026-12-15T00:00:00Z' };
    const valid = await answerEdit({
      outcomes: [outcome(0, 'skipped', { reason: 'pending-revision', conflict: { reason: 'pending-revision', revisions: [revision] } })],
    }, true);
    expect(parsePayload(valid).outcomes[0].conflict).toEqual({ reason: 'pending-revision', revisions: [revision] });
    const malformed = await answerEdit({
      outcomes: [
        outcome(0, 'skipped', { reason: 'pending-revision', conflict: { reason: 'pending-revision', revisions: [{ id: 1 }] } }),
        outcome(1, 'error', { error: 'not applied' }),
      ],
    }, true);
    expect(parsePayload(malformed).outcomes[0].conflict).toBeUndefined();
  });

  test.each([
    ['plain non-error text', textResult('all done!', false)],
    ['a JSON non-object', textResult('[]')],
    ['missing outcomes', jsonResult({ applied: 1 })],
    ['too few outcomes', jsonResult({ outcomes: [outcome(0, 'applied')] })],
    ['too many outcomes', jsonResult({ outcomes: [outcome(0, 'applied'), outcome(1, 'applied'), outcome(2, 'applied')] })],
    ['non-object outcome', jsonResult({ outcomes: [{}, null] })],
    ['bad origin list', jsonResult({ outcomes: [outcome(0, 'applied'), { origin: { list: 1, index: 1 }, status: 'applied' }] })],
    ['misindexed origin', jsonResult({ outcomes: [outcome(1, 'applied'), outcome(0, 'applied')] })],
    ['success with no outcomes', jsonResult({ applied: 0, outcomes: [] })],
    ['invalid content shape', { content: 'nope' }],
    ['non-boolean error flag', { content: [{ type: 'text', text: JSON.stringify({ outcomes: [outcome(0, 'applied'), outcome(1, 'applied')] }) }], isError: 'true' }],
  ])('rejects malformed word_edit result: %s', async (_label, result) => {
    const { bridge, fake } = makeWordBridge();
    const pending = bridge.call('word_edit', { path: FILE, edits: EDITS });
    fake.respond({ requestId: fake.sent[0].requestId, result });
    const answered = await pending;
    expect(answered).toEqual(textResult('The Word editor returned an invalid result.'));
  });

  test('passes through a plain-text refusal and a structured preflight refusal as errors', async () => {
    const { bridge, fake } = makeWordBridge();
    const plain = bridge.call('word_edit', { path: FILE, edits: EDITS });
    fake.respond({ requestId: fake.sent[0].requestId, result: textResult('"mode" must be "direct" or "tracked".') });
    expect(await plain).toEqual(textResult('"mode" must be "direct" or "tracked".'));

    const structured = bridge.call('word_edit', { path: FILE, edits: EDITS });
    fake.respond({
      requestId: fake.sent[1].requestId,
      result: jsonResult({
        error: 'Edit #1: phrase not found.', changed: true, applied: 99, proposed: 99, commits: 0, outcomes: [],
      }, true),
    });
    const refused = await structured;
    expect(refused.isError).toBe(true);
    expect(parsePayload(refused)).toMatchObject({
      error: 'Edit #1: phrase not found.', changed: false, total: 0, applied: 0, proposed: 0, unconfirmed: 0, failed: 0, commits: 0, outcomes: [],
    });
  });

  test('keeps live partial-failure metadata while deriving counts from normalized outcomes', async () => {
    const result = await answerEdit({
      revision: 12, applied: 0, proposed: 0, commits: 1, changed: false,
      saved: false, saveProblem: 'locked by Word', error: 'Edit #2 failed.',
      message: 'Earlier outcomes may already have taken effect.', paragraphs: [{ id: 'ABCDEF01', text: 'first' }],
      outcomes: [outcome(0, 'proposed'), outcome(1, 'unknown')],
    }, true);
    expect(result.isError).toBe(true);
    expect(parsePayload(result)).toMatchObject({
      revision: 12, commits: 1, saved: false, saveProblem: 'locked by Word', error: 'Edit #2 failed.',
      message: 'Earlier outcomes may already have taken effect.', paragraphs: [{ id: 'ABCDEF01', text: 'first' }],
      total: 2, applied: 0, proposed: 1, unconfirmed: 0, failed: 1, changed: true,
    });
  });

  test('keeps a missing-review refusal as a failed, unchanged batch with every edit explained', async () => {
    const outcomeError = { reason: WORD_REVIEW_UNAVAILABLE_REASON, error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE };
    const result = await answerEdit({
      error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE, changed: false, applied: 0, proposed: 0, commits: 0,
      outcomes: [outcome(0, 'error', outcomeError), outcome(1, 'error', outcomeError)],
    }, true);
    expect(result.isError).toBe(true);
    expect(parsePayload(result)).toMatchObject({
      error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE, changed: false, total: 2, applied: 0, proposed: 0, unconfirmed: 0, failed: 2, commits: 0,
      outcomes: [
        { origin: { list: 0, index: 0 }, status: 'error', ...outcomeError },
        { origin: { list: 0, index: 1 }, status: 'error', ...outcomeError },
      ],
    });
  });
});
