import {
  HtmlShareAccessMode,
  type HtmlShareAccessMode as HtmlShareAccessModeValue,
  HtmlShareSourceType,
} from '@shared/htmlShare/constants';

import {
  type Artifact,
  ArtifactMediaOriginType,
  type ArtifactType,
  ArtifactTypeValue,
} from '@/types/artifact';

export const ArtifactFileShareRequestSource = {
  HtmlFile: 'htmlFile',
  ArtifactFile: 'artifactFile',
  GeneratedVideo: 'generatedVideo',
} as const;

export type ArtifactFileShareRequestSource =
  (typeof ArtifactFileShareRequestSource)[keyof typeof ArtifactFileShareRequestSource];

export type ArtifactFileShareSourceType =
  | typeof HtmlShareSourceType.HtmlFile
  | typeof HtmlShareSourceType.ImageFile
  | typeof HtmlShareSourceType.SvgFile
  | typeof HtmlShareSourceType.DocumentFile
  | typeof HtmlShareSourceType.MarkdownFile
  | typeof HtmlShareSourceType.MermaidFile
  | typeof HtmlShareSourceType.GeneratedVideoFile;

export interface ArtifactFileShareRequest {
  source: ArtifactFileShareRequestSource;
  sourceType: ArtifactFileShareSourceType;
  sessionId: string;
  artifactId: string;
  lookupKey: string;
  title: string;
  accessMode: HtmlShareAccessModeValue;
  fileName?: string;
  filePath?: string;
  content?: string;
  remoteUrl?: string;
  taskId?: string;
  outputIndex?: number;
  legacyResultUrl?: string;
}

const ARTIFACT_FILE_SHARE_SOURCE_TYPES: Partial<Record<ArtifactType, ArtifactFileShareSourceType>> =
  {
    [ArtifactTypeValue.Html]: HtmlShareSourceType.HtmlFile,
    [ArtifactTypeValue.Image]: HtmlShareSourceType.ImageFile,
    [ArtifactTypeValue.Svg]: HtmlShareSourceType.SvgFile,
    [ArtifactTypeValue.Document]: HtmlShareSourceType.DocumentFile,
    [ArtifactTypeValue.Markdown]: HtmlShareSourceType.MarkdownFile,
    [ArtifactTypeValue.Mermaid]: HtmlShareSourceType.MermaidFile,
    [ArtifactTypeValue.Text]: HtmlShareSourceType.DocumentFile,
  };

// 本地服务产物的分享入口：部署入口已于 2026-09-03 下线（服务端不支持
// static_service_deployment），本地服务卡片改走分享，把项目目录当作静态
// 站分享（与 HTML 文件分享同链路，打包时只收集入口引用到的资源）。
// 项目目录两级回退：artifact 自带的 projectDirectory 优先，其次会话工作
// 目录（与卡片展示目录的回退语义一致）。
export interface ArtifactFileShareLocalServiceContext {
  localServiceDirectory?: string;
}

function getLocalServiceShareEntryPath(
  artifact: Artifact,
  localServiceDirectory?: string,
): string | null {
  if (artifact.type !== ArtifactTypeValue.LocalService) return null;
  const projectDirectory =
    artifact.localService?.projectDirectory?.trim() ||
    localServiceDirectory?.trim();
  if (!projectDirectory) return null;
  return `${projectDirectory.replace(/[\\/]+$/, '')}/index.html`;
}

export function getArtifactFileShareSourceType(
  artifact: Artifact,
  context: ArtifactFileShareLocalServiceContext = {},
): ArtifactFileShareSourceType | null {
  if (
    artifact.type === ArtifactTypeValue.Video
    && (
      artifact.mediaOrigin?.type === ArtifactMediaOriginType.GeneratedVideo
      || (
        artifact.legacyGeneratedVideoCandidate
        && /^https:\/\//i.test(artifact.remoteUrl?.trim() || '')
      )
    )
  ) {
    return HtmlShareSourceType.GeneratedVideoFile;
  }
  if (artifact.type === ArtifactTypeValue.LocalService) {
    return getLocalServiceShareEntryPath(artifact, context.localServiceDirectory)
      ? HtmlShareSourceType.HtmlFile
      : null;
  }
  return ARTIFACT_FILE_SHARE_SOURCE_TYPES[artifact.type] ?? null;
}

function hasShareableSource(
  artifact: Artifact,
  sourceType: ArtifactFileShareSourceType,
  context: ArtifactFileShareLocalServiceContext = {},
): boolean {
  if (sourceType === HtmlShareSourceType.GeneratedVideoFile) {
    return artifact.mediaOrigin?.type === ArtifactMediaOriginType.GeneratedVideo
      || Boolean(
        artifact.legacyGeneratedVideoCandidate
        && /^https:\/\//i.test(artifact.remoteUrl?.trim() || ''),
      );
  }
  if (sourceType === HtmlShareSourceType.HtmlFile) {
    // LocalService artifacts carry a project directory instead of a file path.
    if (artifact.type === ArtifactTypeValue.LocalService) {
      return Boolean(getLocalServiceShareEntryPath(artifact, context.localServiceDirectory));
    }
    return Boolean(artifact.filePath);
  }
  if (
    sourceType === HtmlShareSourceType.DocumentFile ||
    sourceType === HtmlShareSourceType.MarkdownFile ||
    sourceType === HtmlShareSourceType.MermaidFile
  ) {
    return Boolean(artifact.filePath || artifact.content.trim());
  }
  return Boolean(artifact.filePath || artifact.content.trim() || artifact.remoteUrl?.trim());
}

export function isArtifactFileShareable(
  artifact: Artifact,
  context: ArtifactFileShareLocalServiceContext = {},
): boolean {
  if (artifact.type === ArtifactTypeValue.LocalService) {
    return Boolean(getLocalServiceShareEntryPath(artifact, context.localServiceDirectory));
  }
  const sourceType = getArtifactFileShareSourceType(artifact);
  return sourceType ? hasShareableSource(artifact, sourceType) : false;
}

function normalizeArtifactFileShareLookupPath(filePath: string): string {
  let normalized = filePath.trim();
  if (/^file:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^file:\/\//i, '');
    try {
      normalized = decodeURIComponent(normalized);
    } catch {
      // Keep malformed percent sequences unchanged, matching the main-process fallback.
    }
  }
  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }
  return normalized.replace(/\\/g, '/').toLowerCase();
}

export function buildArtifactFileShareLookupKey(
  artifact: Artifact,
  sourceType: ArtifactFileShareSourceType,
  fallbackSessionId = '',
): string {
  if (sourceType === HtmlShareSourceType.GeneratedVideoFile) {
    if (artifact.mediaOrigin?.type === ArtifactMediaOriginType.GeneratedVideo) {
      return `${sourceType}:task:${artifact.mediaOrigin.taskId}:${artifact.mediaOrigin.outputIndex}`;
    }
    return `${sourceType}:legacy:${artifact.sessionId || fallbackSessionId}:${artifact.id}`;
  }
  if (artifact.filePath) {
    return `${sourceType}:file:${normalizeArtifactFileShareLookupPath(artifact.filePath)}`;
  }
  return `${sourceType}:artifact:${artifact.sessionId || fallbackSessionId}:${artifact.id}`;
}

export function buildArtifactFileShareRequest(
  artifact: Artifact,
  fallbackSessionId: string,
  fallbackTitle = '',
  context: ArtifactFileShareLocalServiceContext = {},
): ArtifactFileShareRequest | null {
  const sourceType = getArtifactFileShareSourceType(artifact, context);
  if (!sourceType || !hasShareableSource(artifact, sourceType, context)) return null;

  const sessionId = artifact.sessionId || fallbackSessionId;
  const title = artifact.title || artifact.fileName || fallbackTitle;
  const lookupKey = buildArtifactFileShareLookupKey(artifact, sourceType, fallbackSessionId);

  if (sourceType === HtmlShareSourceType.GeneratedVideoFile) {
    return {
      source: ArtifactFileShareRequestSource.GeneratedVideo,
      sourceType,
      sessionId,
      artifactId: artifact.id,
      lookupKey,
      title,
      accessMode: HtmlShareAccessMode.Code,
      ...(artifact.mediaOrigin?.type === ArtifactMediaOriginType.GeneratedVideo
        ? {
            taskId: artifact.mediaOrigin.taskId,
            outputIndex: artifact.mediaOrigin.outputIndex,
          }
        : { legacyResultUrl: artifact.remoteUrl?.trim() }),
    };
  }

  if (sourceType === HtmlShareSourceType.HtmlFile) {
    // LocalService shares the project directory's entry HTML instead of a
    // file the artifact itself carries.
    const entryPath = artifact.type === ArtifactTypeValue.LocalService
      ? getLocalServiceShareEntryPath(artifact, context.localServiceDirectory)
      : artifact.filePath;
    if (!entryPath) return null;
    return {
      source: ArtifactFileShareRequestSource.HtmlFile,
      sourceType,
      sessionId,
      artifactId: artifact.id,
      lookupKey: `${sourceType}:file:${normalizeArtifactFileShareLookupPath(entryPath)}`,
      filePath: entryPath,
      title,
      accessMode: HtmlShareAccessMode.Code,
    };
  }

  return {
    source: ArtifactFileShareRequestSource.ArtifactFile,
    sourceType,
    sessionId,
    artifactId: artifact.id,
    lookupKey,
    title,
    accessMode: HtmlShareAccessMode.Code,
    fileName: artifact.fileName || artifact.title,
    filePath: artifact.filePath,
    content: artifact.content,
    remoteUrl:
      sourceType === HtmlShareSourceType.DocumentFile ||
      sourceType === HtmlShareSourceType.MarkdownFile ||
      sourceType === HtmlShareSourceType.MermaidFile
        ? undefined
        : artifact.remoteUrl,
  };
}
