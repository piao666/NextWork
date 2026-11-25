import { ArtifactLocalFileHost, ArtifactPreviewProtocol } from '@shared/artifactPreview/constants';

function normalizeLocalPath(filePath: string): string {
  let normalized = filePath.trim();
  const mediaMatch = normalized.match(/(?:^|\/)MEDIA:\s*(.+)$/i);
  if (mediaMatch) {
    normalized = mediaMatch[1].trim();
  } else {
    normalized = normalized.replace(/^MEDIA:\s*/i, '').trim();
  }
  if (normalized.startsWith('file:///')) {
    normalized = normalized.slice(7);
  } else if (normalized.startsWith('file://')) {
    normalized = normalized.slice(7);
  } else if (normalized.startsWith('file:/')) {
    normalized = normalized.slice(5);
  }
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    // Keep the original path when it contains a literal percent sign.
  }
  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }
  return normalized.replace(/\\/g, '/');
}

export function buildLocalFileSrc(filePath: string, cacheKey: number): string {
  const normalized = normalizeLocalPath(filePath);
  const pathForUrl = /^[A-Za-z]:/.test(normalized) || normalized.startsWith('/')
    ? normalized
    : `/${normalized}`;
  const encoded = pathForUrl.split('/').map(encodeURIComponent).join('/');
  // 自定义 scheme 注册成了 standard（main.ts 的 registerSchemesAsPrivileged），
  // standard scheme 的 URL 必须有 host，否则渲染进程直接判 Invalid URL——详见
  // ArtifactLocalFileHost 的注释。main 侧解析时会把占位 host 剥掉。
  const host = ArtifactLocalFileHost.Placeholder;
  return `${ArtifactPreviewProtocol.LocalFile}://${host}${encoded.startsWith('/') ? encoded : `/${encoded}`}?v=${cacheKey}`;
}

export function buildVideoSources(
  filePath: string | undefined,
  remoteUrl: string | undefined,
  content: string,
  createdAt: number,
): string[] {
  const sources: string[] = [];
  if (filePath) {
    sources.push(buildLocalFileSrc(filePath, createdAt));
  }
  for (const candidate of [remoteUrl, content]) {
    const value = candidate?.trim();
    if (value && /^https:\/\//i.test(value) && !sources.includes(value)) {
      sources.push(value);
    }
  }
  return sources;
}
