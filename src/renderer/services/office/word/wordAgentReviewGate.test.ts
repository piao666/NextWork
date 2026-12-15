import { describe, expect, test, vi } from 'vitest';

import {
  WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE, WORD_REVIEW_UNAVAILABLE_REASON, WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE,
  WordEditMode, WordEditOutcomeStatus,
} from '../../../../shared/office/word/wordAgent';
import type { WordEditorSession } from './wordEditorSession';

vi.mock('./wordEditorSession', () => ({ acquireWordEditor: vi.fn() }));
vi.mock('../core/officeAgentRunner', () => ({
  agentFailure: (message: string) => ({ content: [{ type: 'text', text: message }], isError: true }),
  agentReply: (value: unknown) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] }),
  agentSaveOutcome: vi.fn(),
  createOfficeAgentHandler: vi.fn(() => vi.fn()),
  numberArg: (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined,
}));

import { wordAgentAdapter } from './wordAgent';

function fakeSession(supportsTracked: boolean) {
  const save = vi.fn(async () => { throw new Error('save must not be reached'); });
  const withAutomation = vi.fn(() => { throw new Error('live automation must not be reached'); });
  const supportsTrackedChanges = vi.fn(() => supportsTracked);
  return {
    session: { supportsTrackedChanges, save, withAutomation } as unknown as WordEditorSession,
    save, withAutomation, supportsTrackedChanges,
  };
}

describe('Word adapter without the review module', () => {
  test('tracked edits are refused before saving or rehearsing and report each edit', async () => {
    const { session, save, withAutomation, supportsTrackedChanges } = fakeSession(false);
    const reply = await wordAgentAdapter.edit(session, {
      path: '/tmp/document.docx', expectedRevision: 7, mode: WordEditMode.Tracked,
      edits: [
        { type: 'replace_text', paragraph: 'p1', find: '旧', replace: '新' },
        { type: 'format_text', paragraph: 'p1', bold: true },
      ],
    }, 7);
    expect(reply.isError).toBe(true);
    expect(reply.content).toHaveLength(1);
    expect(JSON.parse(reply.content[0].text)).toMatchObject({
      error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE, changed: false, applied: 0, proposed: 0, commits: 0,
      outcomes: [0, 1].map(index => ({
        origin: { list: 0, index }, status: WordEditOutcomeStatus.Error,
        reason: WORD_REVIEW_UNAVAILABLE_REASON, error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE,
      })),
    });
    expect(supportsTrackedChanges).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    expect(withAutomation).not.toHaveBeenCalled();
  });

  test('resolve is refused before live automation, whether ids are omitted or supplied', async () => {
    const { session, save, withAutomation, supportsTrackedChanges } = fakeSession(false);
    for (const args of [
      { path: '/tmp/document.docx', expectedRevision: 7, action: 'accept' },
      { path: '/tmp/document.docx', expectedRevision: 7, action: 'reject', revisions: ['someone-elses-revision'] },
    ]) {
      const reply = await wordAgentAdapter.resolve!(session, args, 7);
      expect(reply).toEqual({ content: [{ type: 'text', text: WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE }], isError: true });
    }
    expect(supportsTrackedChanges).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
    expect(withAutomation).not.toHaveBeenCalled();
  });

  test('direct edits do not take the tracked refusal path', async () => {
    const { session, save, withAutomation, supportsTrackedChanges } = fakeSession(false);
    await expect(wordAgentAdapter.edit(session, {
      path: '/tmp/document.docx', expectedRevision: 7, mode: WordEditMode.Direct,
      edits: [{ type: 'replace_text', paragraph: 'p1', find: '旧', replace: '新' }],
    }, 7)).rejects.toThrow('save must not be reached');
    expect(supportsTrackedChanges).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(withAutomation).not.toHaveBeenCalled();
  });
});
