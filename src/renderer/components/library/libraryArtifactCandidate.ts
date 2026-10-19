import { LibraryAvailability, LibraryOrigin } from '../../../shared/library/constants';
import type { LocalArtifactItem } from '../../../shared/library/types';
import type { Artifact } from '../../types/artifact';
import { isArtifactFileShareable } from '../artifacts/artifactFileSharePolicy';

export const createLibraryArtifactCandidate = (item: LocalArtifactItem): Artifact => ({
  id: `library-${item.itemId}`,
  messageId: item.latestSession.lastMessageId ?? `library-${item.itemId}`,
  sessionId: item.latestSession.sessionId,
  type: item.artifactType,
  title: item.title,
  content: '',
  fileName: item.title,
  filePath: item.filePath,
  source: 'file',
  createdAt: item.createdAt,
});

export const canShareLibraryArtifact = (item: LocalArtifactItem): boolean => (
  item.availability === LibraryAvailability.Available
  // 手动添加 / 从磁盘导入的产物没有真实会话（latestSession 是哨兵），后端拿哨兵
  // sessionId 取分享上下文必然失败，直接禁用入口。
  && item.origin !== LibraryOrigin.Manual
  && isArtifactFileShareable(createLibraryArtifactCandidate(item))
);
