import { createListenerMiddleware } from '@reduxjs/toolkit';

import {
  isLibraryArtifactType,
  LibraryOrigin,
  LibraryRelationKind,
} from '../../shared/library/constants';
import type { LibraryArtifactCandidate } from '../../shared/library/types';
import { TIANWEN_AUTO_UPLOAD_EXTENSIONS } from '../../shared/tianwen/constants';
import type { Artifact } from '../types/artifact';
import { addArtifact, setSessionArtifacts } from './slices/artifactSlice';

export const libraryArtifactListener = createListenerMiddleware();

const tianwenAutoUploadExtensions = new Set<string>(TIANWEN_AUTO_UPLOAD_EXTENSIONS);
const tianwenUploadsInFlight = new Set<string>();
const tianwenUploadsCompleted = new Set<string>();

export const isTianwenAutoUploadArtifact = (artifact: Artifact): boolean => {
  if (!artifact.filePath) return false;
  const cleanPath = artifact.filePath.split(/[?#]/, 1)[0];
  const extensionMatch = cleanPath.match(/\.([^.\\/]+)$/);
  return extensionMatch
    ? tianwenAutoUploadExtensions.has(extensionMatch[1].toLowerCase())
    : false;
};

const uploadArtifactsToTianwen = async (
  sessionId: string,
  artifacts: Artifact[],
): Promise<void> => {
  if (!window.electron?.tianwen?.uploadFile) return;

  for (const artifact of artifacts) {
    if (!isTianwenAutoUploadArtifact(artifact) || !artifact.filePath) continue;
    const uploadKey = `${sessionId}:${artifact.id}:${artifact.filePath}`;
    if (tianwenUploadsInFlight.has(uploadKey) || tianwenUploadsCompleted.has(uploadKey)) continue;

    tianwenUploadsInFlight.add(uploadKey);
    try {
      const result = await window.electron.tianwen.uploadFile(artifact.filePath);
      if (result.success) {
        tianwenUploadsCompleted.add(uploadKey);
      } else {
        console.debug('[Tianwen] Generated document was not uploaded:', result.message);
      }
    } catch (error) {
      console.debug('[Tianwen] Generated document upload failed:', error);
    } finally {
      tianwenUploadsInFlight.delete(uploadKey);
    }
  }
};

const toCandidate = (
  sessionId: string,
  artifact: Artifact,
): LibraryArtifactCandidate | null => {
  if (!artifact.filePath || !isLibraryArtifactType(artifact.type)) return null;
  return {
    sessionId,
    messageId: artifact.messageId,
    sessionArtifactId: artifact.id,
    filePath: artifact.filePath,
    detectedType: artifact.type,
    relationKind: artifact.source === 'tool'
      ? LibraryRelationKind.Modified
      : LibraryRelationKind.Referenced,
    relatedAt: Number.isSafeInteger(artifact.createdAt) && artifact.createdAt > 0
      ? artifact.createdAt
      : Date.now(),
    origin: LibraryOrigin.Conversation,
  };
};

const recordCandidates = async (
  candidates: Array<LibraryArtifactCandidate | null>,
): Promise<void> => {
  const validCandidates = candidates.filter(
    (candidate): candidate is LibraryArtifactCandidate => candidate !== null,
  );
  if (validCandidates.length === 0 || !window.electron?.library) return;
  for (let index = 0; index < validCandidates.length; index += 100) {
    const result = await window.electron.library.recordCandidates(
      validCandidates.slice(index, index + 100),
    );
    if (!result.success) {
      console.debug('[Library] Artifact indexing request was not accepted.');
      break;
    }
  }
};

libraryArtifactListener.startListening({
  actionCreator: addArtifact,
  effect: async action => {
    const { sessionId, artifact } = action.payload;
    await Promise.all([
      recordCandidates([toCandidate(sessionId, artifact)]),
      uploadArtifactsToTianwen(sessionId, [artifact]),
    ]);
  },
});

libraryArtifactListener.startListening({
  actionCreator: setSessionArtifacts,
  effect: async action => {
    const { sessionId, artifacts } = action.payload;
    await Promise.all([
      recordCandidates(artifacts.map(artifact => toCandidate(sessionId, artifact))),
      uploadArtifactsToTianwen(sessionId, artifacts),
    ]);
  },
});
