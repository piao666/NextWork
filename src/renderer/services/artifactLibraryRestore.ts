import { LibraryAvailability } from '../../shared/library/constants';
import type { LibrarySessionArtifactFile } from '../../shared/library/types';
import { type Artifact, type ArtifactType, ArtifactTypeValue } from '../types/artifact';
import {
  isIgnoredArtifactPath,
  normalizeFilePathForDedup,
} from './artifactParser';

/**
 * 会话产物恢复（治本层，2026-11-25 ae60e4c8）。
 *
 * 问题：消息流产物卡片（artifact-preview-card-row）的数据源是渲染端 redux
 * `artifactsBySession`，重启后靠重扫当前消息窗口重建；而 `getSession` 首屏
 * 只加载最近 COWORK_MESSAGE_PAGE_SIZE=30 条消息 —— 会话早期的产物锚点消息
 * 不在窗口里，`collectSessionArtifacts` 扫不到，卡片永远恢复不出来。用户
 * 只能通过「我的文件 → 定位到会话」（loadMessageWindowAroundIndex 整窗
 * 替换触发重扫）才能让文件重新显示，重启后又消失。
 *
 * 修法：会话打开时从 library 持久层（library_artifact_sessions ×
 * library_local_artifacts）直接拉回该会话登记过的全部产物，hydrate 成
 * Artifact 灌回 redux。消息窗口重扫继续作为「增量补充」来源（窗口里新
 * 检出的产物与库恢复的按归一化 filePath 去重共存），不再决定「有没有」。
 */

const LIBRARY_TYPE_TO_ARTIFACT_TYPE: Record<string, ArtifactType> = {
  html: ArtifactTypeValue.Html,
  svg: ArtifactTypeValue.Svg,
  image: ArtifactTypeValue.Image,
  video: ArtifactTypeValue.Video,
  audio: ArtifactTypeValue.Audio,
  mermaid: ArtifactTypeValue.Mermaid,
  code: ArtifactTypeValue.Code,
  markdown: ArtifactTypeValue.Markdown,
  text: ArtifactTypeValue.Text,
  document: ArtifactTypeValue.Document,
};

/**
 * library 的 LibraryArtifactType → 渲染端 ArtifactType。
 * local-service 没有 library 登记（不落盘），不在这条恢复链上，返回 null。
 */
export const mapLibraryArtifactType = (libraryType: string): ArtifactType | null =>
  LIBRARY_TYPE_TO_ARTIFACT_TYPE[libraryType] ?? null;

/**
 * 恢复产物统一 id 前缀。与窗口重扫生成的 id（artifact-media-/artifact-tool-/
 * artifact-link- …）不同源，去重必须按归一化 filePath，不能按 id。
 */
export const RESTORED_ARTIFACT_ID_PREFIX = 'artifact-restored-';

/**
 * library 关联行 → 渲染端 Artifact。
 *
 * - messageId 用关联行的 last_message_id（卡片归位到轮次的锚点）；缺失时
 *   用一个不可能命中任何消息的哨兵（`__library__`），卡片走轮次兜底渲染。
 * - 不带 content：文件内容由 loadDetectedFileArtifact 按需读盘 hydrate
 *   （与窗口重扫同一条路），这里只恢复「身份」。
 */
export const toRestoredArtifact = (
  file: LibrarySessionArtifactFile,
  sessionId: string,
): Artifact | null => {
  const type = mapLibraryArtifactType(file.artifactType);
  if (!type) return null;
  // missing 的文件不恢复：卡片点开必然「文件不存在」，重启后一堆死卡比
  // 不显示更糟。available 恢复；shared/unknown 等其它可用态不在这张表里
  // 出现（library_local_artifacts.availability 只有 available|missing）。
  if (file.availability !== LibraryAvailability.Available) return null;
  // 与窗口重扫同闸（artifactDetection 的 isIgnoredArtifactPath）。库行是
  // 历史入库的，规则收窄前漏进去的中间文件（如 pptx 逐页 html）如果不在这里
  // 再过一遍，重启后会被恢复链路原样灌回，看上去像「修复没生效」。
  if (isIgnoredArtifactPath(file.filePath)) return null;
  return {
    id: `${RESTORED_ARTIFACT_ID_PREFIX}${file.artifactId}`,
    messageId: file.lastMessageId || '__library__',
    sessionId,
    type,
    title: file.fileName,
    content: '',
    fileName: file.fileName,
    filePath: file.filePath,
    source: 'file',
    createdAt: file.lastRelatedAt,
  };
};

/**
 * 库恢复产物去重键：与 addArtifact 的同消息 filePath 去重口径同源。
 * messageId 为空的恢复产物用哨兵值，保证键稳定。
 */
export const getRestoredArtifactDedupeKey = (artifact: Artifact): string => {
  const messageId = artifact.messageId || '__library__';
  const normalizedPath = artifact.filePath
    ? normalizeFilePathForDedup(artifact.filePath)
    : '';
  return `${messageId}|${normalizedPath}`;
};

/**
 * 从库行构建恢复产物列表。
 *
 * 库侧同一文件理论上只有一行（path_key 唯一），但一个会话内同名不同路径、
 * 或历史上消息 id 变更产生的多条关联行都可能出现 —— 按 (messageId, filePath)
 * 去重，同键保留 lastRelatedAt 新的（files 已按 last_related_at DESC 排序，
 * 先到的胜出）。
 */
export const buildRestoredArtifacts = (
  files: LibrarySessionArtifactFile[],
  sessionId: string,
): Artifact[] => {
  const seen = new Set<string>();
  const restored: Artifact[] = [];
  for (const file of files) {
    const artifact = toRestoredArtifact(file, sessionId);
    if (!artifact) continue;
    const key = getRestoredArtifactDedupeKey(artifact);
    if (seen.has(key)) continue;
    seen.add(key);
    restored.push(artifact);
  }
  return restored;
};

/**
 * 拉取一个会话在 library 里登记过的产物并转换为恢复产物。
 * IPC 通道不可用 / 查询失败时返回空数组（恢复是增强路径，不阻断会话打开）。
 */
export const fetchRestoredArtifacts = async (sessionId: string): Promise<Artifact[]> => {
  const library = window.electron?.library;
  if (!library?.getSessionArtifactFiles) return [];
  try {
    const result = await library.getSessionArtifactFiles(sessionId);
    if (!result?.success || !result.data?.sessionId) return [];
    return buildRestoredArtifacts(result.data.files ?? [], sessionId);
  } catch {
    return [];
  }
};
