import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { KnowledgeAuditSourceType, type KnowledgeAuditSubmitBatchResponse } from '../../shared/knowledgeAudit/constants';
import type { Artifact } from '../types/artifact';
import { isTianwenAutoUploadArtifact, libraryArtifactListener } from './libraryArtifactListener';
import { addArtifact, setSessionArtifacts } from './slices/artifactSlice';

const artifact = (filePath?: string): Artifact => ({
  id: 'artifact-1',
  messageId: 'message-1',
  sessionId: 'session-1',
  type: 'document',
  title: 'report',
  content: '',
  filePath,
  createdAt: 1,
});

afterEach(() => vi.unstubAllGlobals());

const flushEffects = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

function setupAudit(result: KnowledgeAuditSubmitBatchResponse) {
  const submitBatch = vi.fn().mockResolvedValue(result);
  const statFile = vi.fn().mockResolvedValue({ success: true, size: 100, mtimeMs: 1 });
  vi.stubGlobal('window', { electron: { knowledgeAudit: { submitBatch }, dialog: { statFile } } });
  const store = configureStore({
    reducer: (state = null) => state,
    middleware: getDefaultMiddleware => getDefaultMiddleware().prepend(libraryArtifactListener.middleware),
  });
  return { store, submitBatch, statFile };
}

describe('artifact audit submission fingerprints', () => {
  test('remembers skipped unchanged files across new artifact identities and session replay', async () => {
    const { store, submitBatch, statFile } = setupAudit({ batchId: '', jobIds: [], skippedCount: 1 });
    const doc = artifact('/workspace/already-admitted.md');
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: doc }));
    await flushEffects();
    expect(submitBatch).toHaveBeenCalledWith({
      filePaths: [doc.filePath],
      sourceType: KnowledgeAuditSourceType.AgentGenerated,
    });

    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: { ...doc, id: 'new-identity' } }));
    await flushEffects();
    store.dispatch(setSessionArtifacts({ sessionId: doc.sessionId, artifacts: [{ ...doc, id: 'replayed' }] }));
    await flushEffects();
    expect(submitBatch).toHaveBeenCalledTimes(1);

    statFile.mockResolvedValue({ success: true, size: 100, mtimeMs: 2 });
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: { ...doc, id: 'modified' } }));
    await flushEffects();
    expect(submitBatch).toHaveBeenCalledTimes(2);
  });

  test('remembers silently ignored unsupported documents without retrying on rediscovery', async () => {
    const { store, submitBatch } = setupAudit({ batchId: '', jobIds: [], ignoredCount: 1 });
    const doc = artifact('/workspace/unsupported.doc');
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: doc }));
    await flushEffects();
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: { ...doc, id: 'rediscovered-unsupported' } }));
    await flushEffects();
    expect(submitBatch).toHaveBeenCalledTimes(1);
  });

  test('remembers oversized documents without retrying on rediscovery', async () => {
    const { store, submitBatch } = setupAudit({ batchId: '', jobIds: [], oversizedCount: 1 });
    const doc = artifact('/workspace/too-large.pdf');
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: doc }));
    await flushEffects();
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: { ...doc, id: 'rediscovered-oversized' } }));
    await flushEffects();
    expect(submitBatch).toHaveBeenCalledTimes(1);
  });

  test('remembers accepted legacy submissions without skippedCount', async () => {
    const { store, submitBatch } = setupAudit({ batchId: 'batch-1', jobIds: ['job-1'] });
    const doc = artifact('/workspace/newly-submitted.md');
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: doc }));
    await flushEffects();
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: { ...doc, id: 'rediscovered' } }));
    await flushEffects();
    expect(submitBatch).toHaveBeenCalledTimes(1);
  });

  test('does not remember an unsuccessful empty response', async () => {
    const { store, submitBatch } = setupAudit({ batchId: '', jobIds: [], skippedCount: 0 });
    const doc = artifact('/workspace/not-accepted.md');
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: doc }));
    await flushEffects();
    store.dispatch(addArtifact({ sessionId: doc.sessionId, artifact: { ...doc, id: 'retry' } }));
    await flushEffects();
    expect(submitBatch).toHaveBeenCalledTimes(2);
  });
});

describe('isTianwenAutoUploadArtifact', () => {
  test.each([
    'D:\\workspace\\report.docx',
    '/workspace/report.PDF',
    '/workspace/slides.pptx',
    '/workspace/data.xlsx',
    '/workspace/notes.md',
  ])('accepts supported generated documents: %s', filePath => {
    expect(isTianwenAutoUploadArtifact(artifact(filePath))).toBe(true);
  });

  test.each([
    '/workspace/image.png',
    '/workspace/video.mp4',
    '/workspace/site.html',
    '/workspace/no-extension',
  ])('does not auto-upload unsupported artifacts: %s', filePath => {
    expect(isTianwenAutoUploadArtifact(artifact(filePath))).toBe(false);
  });
});
