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
/** 审计提交去重：按归一化文件路径（与 artifact.id 无关）。 */
const auditSubmittedPaths = new Set<string>();
const auditSubmitsInFlight = new Set<string>();

const normalizeAuditPath = (filePath: string): string => {
  const clean = filePath.split(/[?#]/, 1)[0].replace(/\\/g, '/').trim().toLowerCase();
  // file:// 前缀与重复斜杠归一。
  return clean.replace(/^file:\/\/+/, '').replace(/\/{2,}/g, '/');
};

export const isTianwenAutoUploadArtifact = (artifact: Artifact): boolean => {
  if (!artifact.filePath) return false;
  const cleanPath = artifact.filePath.split(/[?#]/, 1)[0];
  const extensionMatch = cleanPath.match(/\.([^.\\/]+)$/);
  return extensionMatch
    ? tianwenAutoUploadExtensions.has(extensionMatch[1].toLowerCase())
    : false;
};

/**
 * Agent 生成/修改的文档进入入云前本地审计（开发方案 §16.2）。
 *
 * 不再直接调用天问上传：先本地检测，检测完成并经用户在
 * “知识库”页面确认选择后才上传。
 *
 * 去重按归一化文件路径而非 artifact.id：同一文件会经历多个
 * artifact 身份（mid-turn MEDIA 检测、turn 结束后的消息内容检测、
 * 会话回放的 setSessionArtifacts），它们都指向同一磁盘文件，
 * 只应产生一条审计任务。
 */
const submitArtifactsToKnowledgeAudit = async (
  sessionId: string,
  artifacts: Artifact[],
): Promise<void> => {
  const audit = window.electron?.knowledgeAudit;
  if (!audit?.submitBatch) return;
  void sessionId;

  for (const artifact of artifacts) {
    if (!isTianwenAutoUploadArtifact(artifact) || !artifact.filePath) continue;
    const normalizedPath = normalizeAuditPath(artifact.filePath);
    if (auditSubmittedPaths.has(normalizedPath) || auditSubmitsInFlight.has(normalizedPath)) continue;

    auditSubmitsInFlight.add(normalizedPath);
    try {
      const result = await audit.submitBatch({
        filePaths: [artifact.filePath],
        sourceType: 'agent_generated',
      });
      if (result.batchId) {
        auditSubmittedPaths.add(normalizedPath);
      } else {
        console.debug('[KnowledgeAudit] Generated document was not accepted for local audit.');
      }
    } catch (error) {
      console.debug('[KnowledgeAudit] Generated document audit submit failed:', error);
    } finally {
      auditSubmitsInFlight.delete(normalizedPath);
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
      submitArtifactsToKnowledgeAudit(sessionId, [artifact]),
    ]);
  },
});

libraryArtifactListener.startListening({
  actionCreator: setSessionArtifacts,
  effect: async action => {
    const { sessionId, artifacts } = action.payload;
    await Promise.all([
      recordCandidates(artifacts.map(artifact => toCandidate(sessionId, artifact))),
      submitArtifactsToKnowledgeAudit(sessionId, artifacts),
    ]);
  },
});
