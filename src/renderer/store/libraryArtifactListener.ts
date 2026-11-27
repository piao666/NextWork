import { createListenerMiddleware } from '@reduxjs/toolkit';

import { KnowledgeAuditSourceType } from '../../shared/knowledgeAudit/constants';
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
/**
 * 审计提交去重：按归一化文件路径 → 内容指纹（mtime+size）。
 * 指纹未变 = 重复发现（mid-turn/turn-end/回放的多个 artifact 身份）→ 跳过；
 * 指纹已变 = agent 修改了文件 → 重新提交，最新内容进入审计，
 * 主进程 supersedeJobsByPath 让旧任务失效。
 */
const auditSubmittedFingerprints = new Map<string, string>();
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
 * 去重按「归一化路径 + 内容指纹（mtime+size）」而非 artifact.id：
 * 同一文件会经历多个 artifact 身份（mid-turn MEDIA 检测、turn 结束
 * 后的消息内容检测、会话回放），指纹相同只提交一次；agent 修改
 * 文件后指纹变化 → 重新提交最新内容（旧任务由主进程按路径失效）。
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
    if (auditSubmitsInFlight.has(normalizedPath)) continue;

    // 读取最新内容指纹（size+mtime）；stat 失败时用时间戳兜底（视为变化）。
    const stat = await window.electron?.dialog?.statFile?.(artifact.filePath);
    const fingerprint = stat?.success ? `${stat.size}:${stat.mtimeMs}` : `unknown:${Date.now()}`;

    // 指纹未变 = 重复发现（多 artifact 身份 / 回放）→ 跳过；
    // 指纹已变 = agent 修改了文件 → 放行重新提交最新内容。
    if (auditSubmittedFingerprints.get(normalizedPath) === fingerprint) continue;

    auditSubmitsInFlight.add(normalizedPath);
    try {
      const result = await audit.submitBatch({
        filePaths: [artifact.filePath],
        sourceType: KnowledgeAuditSourceType.AgentGenerated,
      });
      if (
        result.batchId
        || (result.skippedCount ?? 0) > 0
        || (result.ignoredCount ?? 0) > 0
        || (result.oversizedCount ?? 0) > 0
      ) {
        auditSubmittedFingerprints.set(normalizedPath, fingerprint);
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
