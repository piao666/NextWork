import { createServerAutomationHost } from '@docx-editor.dev/core/automation';

import { OfficeFileError } from '../../../../shared/office/core/officeFile';
import { WORD_EDITOR } from '../../../../shared/office/editors';
import {
  WORD_AGENT_AUTHOR, WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE, WORD_REVIEW_UNAVAILABLE_REASON,
  WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE, WordAgentTool, WordEditMode, WordEditOutcomeStatus, WordRevisionAction,
} from '../../../../shared/office/word/wordAgent';
import { isWordEditSuccess } from '../../../../shared/office/word/wordEditOutcomes';
import {
  agentFailure, agentReply, agentSaveOutcome, createOfficeAgentHandler, numberArg, type OfficeAgentAdapter,
} from '../core/officeAgentRunner';
import {
  applyWordEdits, listWordRevisions, readWordDocument, resolveWordRevisions, type WordAgentEdit, WordAgentError,
} from './wordAgentOperations';
import { acquireWordEditor, type WordEditorSession } from './wordEditorSession';
import { findStructurallyDeletedParagraphIds } from './wordStructuralRevisions';

const LOCKING_APPS = 'Word or WPS';

const OPEN_FAILURE: Record<string, string> = {
  [OfficeFileError.InvalidFile]: 'The file is not a valid .docx package.',
  [OfficeFileError.TooLarge]: 'The document exceeds the 2 MB editor gate; larger files open as a read-only preview instead of the editor. Ask the user to use the system Word or WPS to edit it, or to reduce its size.',
  [OfficeFileError.Unsupported]: 'The editor cannot open this document (encrypted, ZIP64 or damaged).',
  [OfficeFileError.Forbidden]: 'The Word editor refused this request.',
  [OfficeFileError.Missing]: 'The document was moved or deleted. Ask the user to locate it again in the editor.',
  [OfficeFileError.InUse]: `The document is open in another program (such as ${LOCKING_APPS}) that locks it. Ask the user to close it there, then try again.`,
  [OfficeFileError.Io]: 'The file could not be read. Check that it exists and is accessible.',
};

export const wordAgentAdapter: OfficeAgentAdapter<WordEditorSession> = {
  editor: WORD_EDITOR,
  tools: { read: WordAgentTool.Read, edit: WordAgentTool.Edit, resolve: WordAgentTool.ResolveRevisions },
  noun: 'document',
  desktopApps: 'Word/WPS',
  lockingApps: LOCKING_APPS,
  openFailures: OPEN_FAILURE,
  acquire: acquireWordEditor,
  isRefusal: (error): error is WordAgentError => error instanceof WordAgentError,
  revision: session => session.withAutomation(host => host.revision()),

  read: async (session, args) => {
    const state = session.document.getSnapshot();
    const readKey = `${numberArg(args.offset) ?? 0}:${numberArg(args.limit) ?? 300}`;
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(await session.save());
    const read = session.withAutomation(host => {
      const revision = host.revision();
      if (session.isDuplicateWordRead(readKey, revision)) return { duplicate: true as const };
      const parsed = readWordDocument(host, {
        offset: numberArg(args.offset), limit: numberArg(args.limit), deletedParagraphIds,
      });
      const revisions = listWordRevisions(host).map(revision => ({ ...revision, owned: session.ownsRevision(revision.id) }));
      session.markWordRead(readKey, revision);
      return { duplicate: false as const, document: { ...parsed, revisions } };
    });
    const selection = session.selectionSummary();
    if (read.duplicate) {
      return {
        path: session.document.file.filePath,
        already_read: true,
        status: 'full_text_omitted_already_returned',
        explanation: 'This exact document revision was already returned IN FULL earlier. The text is withheld here only to avoid re-sending it. This is not a truncation, an error, an excerpt, or a placeholder, and the document is not empty.',
        next_required_action: 'Use the full text from the earlier word_read result, or proceed to edit. Do NOT call word_read for this document again until it changes.',
        ...(selection ? { selection } : {}),
      };
    }
    return {
      path: session.document.file.filePath,
      ...read.document,
      ...(state.readOnlyReasons.length ? { readOnly: state.readOnlyReasons } : {}),
      ...(selection ? { selection } : {}),
    };
  },

  edit: async (session, args, revision) => {
    const edits = Array.isArray(args.edits) ? args.edits as WordAgentEdit[] : [];
    if (args.mode !== undefined && args.mode !== WordEditMode.Direct && args.mode !== WordEditMode.Tracked) {
      return agentFailure('"mode" must be "direct" or "tracked".');
    }
    const mode = args.mode === WordEditMode.Tracked ? WordEditMode.Tracked : WordEditMode.Direct;
    if (mode === WordEditMode.Tracked && !session.supportsTrackedChanges()) {
      return agentFailure(JSON.stringify({
        error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE, changed: false, applied: 0, proposed: 0, commits: 0,
        outcomes: edits.map((_, index) => ({
          origin: { list: 0, index }, status: WordEditOutcomeStatus.Error,
          reason: WORD_REVIEW_UNAVAILABLE_REASON, error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE,
        })),
      }, null, 2));
    }
    const sourceBytes = await session.save();
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(sourceBytes);
    // Rehearse on a headless copy: a refusal must leave the visible document untouched.
    const copy = createServerAutomationHost(sourceBytes);
    if (!copy.ok) return agentFailure(`The current document could not be copied for editing (${copy.reason}).`);
    let preview;
    try {
      preview = applyWordEdits(copy.host, {
        edits, mode, author: WORD_AGENT_AUTHOR, deletedParagraphIds, reviewAvailable: session.supportsTrackedChanges(),
      });
    } catch (error) {
      if (error instanceof WordAgentError) {
        return agentFailure(JSON.stringify({
          error: error.message, changed: false, applied: 0, proposed: 0, commits: 0, outcomes: [],
        }));
      }
      throw error;
    } finally {
      copy.host.dispose();
    }
    const refused = preview.outcomes.find(outcome => !isWordEditSuccess(outcome));
    if (refused) {
      const reason = refused.error ?? refused.reason ?? 'An edit could not be applied.';
      return agentFailure(JSON.stringify({
        error: reason, changed: false, applied: 0, proposed: 0, commits: 0, outcomes: preview.outcomes,
      }, null, 2));
    }
    const result = session.withAutomation(host => {
      if (host.revision() !== revision) throw new WordAgentError(`The user edited the document while the change was prepared. Call ${WordAgentTool.Read} again.`);
      return applyWordEdits(host, {
        edits, mode, author: WORD_AGENT_AUTHOR, deletedParagraphIds, expectedRevision: revision,
        reviewAvailable: session.supportsTrackedChanges(),
      });
    });
    session.addOwnedRevisions(result.createdRevisionIds ?? []);
    session.clearWordReadCache();
    session.recordEditSteps(result.commits);
    if (result.paragraphs[0]) session.reveal(result.paragraphs[0].id);
    await session.document.flush();
    const reply = { ...result, ...agentSaveOutcome(session.document, LOCKING_APPS) };
    const failedLive = result.outcomes.find(outcome => !isWordEditSuccess(outcome));
    if (failedLive) {
      return agentFailure(JSON.stringify({
        ...reply, changed: result.applied + result.proposed > 0,
        error: failedLive.error ?? failedLive.reason ?? 'An edit could not be applied.',
        message: 'The live edit stopped at this outcome; earlier outcomes may already have taken effect. Call word_read before retrying.',
      }, null, 2));
    }
    return agentReply(reply);
  },

  resolve: async (session, args, revision) => {
    const action = args.action;
    if (action !== WordRevisionAction.Accept && action !== WordRevisionAction.Reject) {
      return agentFailure('"action" must be "accept" or "reject".');
    }
    let requested: string[] | undefined;
    if (args.revisions !== undefined) {
      if (!Array.isArray(args.revisions) || args.revisions.some(id => typeof id !== 'string' || !id.length)) {
        return agentFailure('"revisions" must be an array of revision ids from word_read.');
      }
      requested = args.revisions as string[];
    }
    if (!session.supportsTrackedChanges()) return agentFailure(WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE);
    try {
      const resolved = session.withAutomation(host => {
        if (host.revision() !== revision) {
          throw new WordAgentError(`The document changed since revision ${revision}. Call ${WordAgentTool.Read} again.`);
        }
        const result = resolveWordRevisions(host, {
          action, revisionIds: requested, ownedIds: session.ownedRevisions(), reviewAvailable: session.supportsTrackedChanges(),
        });
        const remaining = listWordRevisions(host).map(revision => revision.id);
        return { result, remaining };
      });
      session.retainOwnedRevisions(resolved.remaining);
      session.clearWordReadCache();
      session.recordEditSteps(resolved.result.commits);
      if (resolved.result.commits > 0) await session.document.flush();
      return agentReply({ ...resolved.result, ...agentSaveOutcome(session.document, LOCKING_APPS) });
    } catch (error) {
      if (error instanceof WordAgentError) return agentFailure(error.message);
      throw error;
    }
  },
};

export const handleWordAgentRequest = createOfficeAgentHandler(wordAgentAdapter);
