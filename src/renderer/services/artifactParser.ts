import { getArtifactTypeByExtension } from '../../shared/artifacts/extensionTypes';
import { isPptxSlidePartPath } from '../../shared/library/slidePartPolicy';
import {
  ShareDeploymentCandidateSource,
  type ShareDeploymentProjectCandidate,
} from '../../shared/shareDeployment/constants';
import {
  type Artifact,
  ArtifactMediaOriginType,
  type ArtifactType,
  ArtifactTypeValue,
} from '../types/artifact';
import type { CoworkMessage } from '../types/cowork';

/**
 * Collapse repeated path separators (`C:\\Users\\x` → `C:\Users\x`).
 *
 * The model over-escapes Windows paths inside tool-call arguments: measured on
 * a real session (2026-09-26), `write`'s `toolInput.path` and the engine's own
 * `Successfully wrote ... bytes to <path>` receipt both carry double
 * backslashes, while the model writes the same path with single backslashes in
 * its final reply. The two forms then hash to different dedupe keys, so one
 * file yields two artifact cards in the same turn — the tool-side card and the
 * reply-side card — even though `dedupeArtifactsForDisplay` runs on both.
 *
 * A leading `\\` (UNC prefix) is preserved: collapsing it to `\server\share`
 * could make a network path collide with a same-named local one.
 */
function collapseRepeatedPathSeparators(filePath: string): string {
  const uncPrefix = /^[\\/]{2}(?![\\/])/.test(filePath) ? filePath.slice(0, 2) : '';
  return uncPrefix + filePath.slice(uncPrefix.length).replace(/([\\/])\1+/g, '$1');
}

/**
 * Normalize a local artifact path from markdown, MEDIA tokens, or tool metadata.
 */
export function normalizeArtifactFilePath(filePath: string): string {
  let normalized = filePath.trim();
  const mediaMatch = normalized.match(/(?:^|[\\/])MEDIA:\s*(.+)$/i);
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
  } else if (normalized.startsWith('localfile:///')) {
    normalized = normalized.slice(12);
  } else if (normalized.startsWith('localfile://')) {
    normalized = normalized.slice(12);
  }
  const queryIndex = normalized.search(/[?#]/);
  if (queryIndex >= 0) {
    normalized = normalized.slice(0, queryIndex);
  }
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    // Keep the original value if it contains a literal percent sign.
  }
  // Strip leading / before drive letter (e.g. /D:/path from file:///D:/path)
  if (/^\/[A-Za-z]:/.test(normalized)) normalized = normalized.slice(1);
  return collapseRepeatedPathSeparators(normalized);
}

/**
 * Normalize file path for deduplication comparison.
 * Handles Windows file:// URL leading slash and backslash differences.
 */
export function normalizeFilePathForDedup(p: string): string {
  const normalized = normalizeArtifactFilePath(p);
  // Unify separators and case for comparison
  return normalized.replace(/\\/g, '/').toLowerCase();
}

export function normalizeProjectDirectoryForDedup(projectDirectory: string): string {
  let normalized = projectDirectory.trim().replace(/\\/g, '/');
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized.toLowerCase();
}

/**
 * Resolve a detected artifact path to an absolute path, mirroring the
 * resolution used when loading artifact files from disk: strip file:
 * prefixes, keep absolute paths as-is, and join relative paths to the
 * session working directory.
 */
export function toAbsoluteArtifactPath(filePath: string, cwd?: string): string {
  let rawPath = filePath;
  if (rawPath.startsWith('file:///')) {
    rawPath = rawPath.slice(7);
  } else if (rawPath.startsWith('file://')) {
    rawPath = rawPath.slice(7);
  } else if (rawPath.startsWith('file:/')) {
    rawPath = rawPath.slice(5);
  }
  // Strip leading / before Windows drive letter (e.g. /D:/path from file:///D:/path)
  if (/^\/[A-Za-z]:/.test(rawPath)) {
    rawPath = rawPath.slice(1);
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath) || rawPath.startsWith('~')) {
    return rawPath;
  }
  const base = cwd?.trim().replace(/[\\/]+$/, '');
  if (!base) return rawPath;
  return `${base}/${rawPath.replace(/^\.\//, '')}`;
}

/**
 * Directories whose contents are intermediate/tooling files and must not
 * surface as deliverable artifact cards. Dot-prefixed segments (.cowork-temp,
 * .git, hidden files) are ignored by rule; this set covers non-dot names.
 */
const IGNORED_ARTIFACT_DIRECTORY_NAMES = new Set(['node_modules']);

// PPT 流水线写出的逐页 HTML（pptx 技能的中间产物）：判定与主进程入库闸
// 同源，见 shared/library/slidePartPolicy。2026-11-26 诊断包 5b27e039：
// 旧规则只认 slideN.html，模型自拟的 slide1-cover.html 等 9 张中间页全部
// 漏闸进了作品库。

export function isIgnoredArtifactPath(filePath: string): boolean {
  const normalized = normalizeArtifactFilePath(filePath).replace(/\\/g, '/');
  const segments = normalized
    .split('/')
    .filter(segment => segment && segment !== '.' && segment !== '..' && segment !== '~');
  if (segments.some(segment => {
    const lower = segment.toLowerCase();
    return lower.startsWith('.') || IGNORED_ARTIFACT_DIRECTORY_NAMES.has(lower);
  })) {
    return true;
  }
  return isPptxSlidePartPath(normalized);
}

export function isPathInsideDirectory(filePath: string, directory: string): boolean {
  const file = normalizeFilePathForDedup(filePath);
  const dir = normalizeProjectDirectoryForDedup(directory);
  if (!file || !dir) return false;
  if (file === dir) return true;
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  return file.startsWith(prefix);
}

export function getLocalServicePortIdentityKey(url?: string): string {
  if (!url?.trim()) return '';
  try {
    const parsed = new URL(trimLocalServiceUrl(url));
    const port = parsed.port ||
      (parsed.protocol === 'https:' ? '443' : parsed.protocol === 'http:' ? '80' : '');
    return port ? `local-service-port:${port}` : `local-service:${normalizeLocalServiceUrlForDedup(url)}`;
  } catch {
    return `local-service:${normalizeLocalServiceUrlForDedup(url)}`;
  }
}

interface DedupeArtifactsOptions {
  defaultProjectDirectory?: string;
}

const getArtifactIdentityKeys = (artifact: Artifact): string[] => {
  const keys: string[] = [];
  if (artifact.filePath) {
    keys.push(`file:${artifact.type}:${normalizeFilePathForDedup(artifact.filePath)}`);
  }
  const remoteUrl = artifact.remoteUrl?.trim();
  if (remoteUrl) {
    keys.push(`url:${artifact.type}:${remoteUrl}`);
  }
  if ((artifact.type === 'image' || artifact.type === 'video') && artifact.content?.trim()) {
    keys.push(`url:${artifact.type}:${artifact.content.trim()}`);
  }
  if (artifact.type === ArtifactTypeValue.LocalService) {
    const localServiceUrl = artifact.url?.trim() || artifact.content?.trim();
    if (localServiceUrl) {
      keys.push(getLocalServicePortIdentityKey(localServiceUrl));
    }
  }
  const fileName = artifact.fileName?.trim() || artifact.title?.trim();
  if (artifact.type === 'video' && fileName) {
    keys.push(`name:${artifact.type}:${fileName.toLowerCase()}`);
  }
  return keys;
};

function getLocalServiceProjectConfidence(
  artifact: Artifact,
  options: DedupeArtifactsOptions = {},
): number {
  if (artifact.type !== ArtifactTypeValue.LocalService) return 0;
  const projectDirectory = artifact.localService?.projectDirectory?.trim();
  if (!projectDirectory) return 0;

  const defaultProjectDirectory = options.defaultProjectDirectory?.trim()
    ? normalizeProjectDirectoryForDedup(options.defaultProjectDirectory)
    : '';
  const normalizedProjectDirectory = normalizeProjectDirectoryForDedup(projectDirectory);
  return defaultProjectDirectory && normalizedProjectDirectory === defaultProjectDirectory ? 0 : 1;
}

function getGeneratedVideoOriginConfidence(artifact: Artifact): number {
  if (artifact.type !== ArtifactTypeValue.Video) return 0;
  if (artifact.mediaOrigin?.type === ArtifactMediaOriginType.GeneratedVideo) return 2;
  if (
    artifact.legacyGeneratedVideoCandidate
    && /^https:\/\//i.test(artifact.remoteUrl?.trim() || '')
  ) {
    return 1;
  }
  return 0;
}

export const shouldPreferArtifactForDisplay = (
  candidate: Artifact,
  current: Artifact,
  options: DedupeArtifactsOptions = {},
): boolean => {
  if (
    candidate.type === ArtifactTypeValue.LocalService &&
    current.type === ArtifactTypeValue.LocalService
  ) {
    const candidateProjectConfidence = getLocalServiceProjectConfidence(candidate, options);
    const currentProjectConfidence = getLocalServiceProjectConfidence(current, options);
    if (candidateProjectConfidence !== currentProjectConfidence) {
      return candidateProjectConfidence > currentProjectConfidence;
    }
  }

  const candidateGeneratedVideoOriginConfidence = getGeneratedVideoOriginConfidence(candidate);
  const currentGeneratedVideoOriginConfidence = getGeneratedVideoOriginConfidence(current);
  if (candidateGeneratedVideoOriginConfidence !== currentGeneratedVideoOriginConfidence) {
    return candidateGeneratedVideoOriginConfidence > currentGeneratedVideoOriginConfidence;
  }

  const currentHasFileProtocol = Boolean(current.filePath && /^file:/i.test(current.filePath));
  const candidateHasFileProtocol = Boolean(candidate.filePath && /^file:/i.test(candidate.filePath));
  if (current.filePath && !candidate.filePath) return false;
  if (!current.filePath && candidate.filePath) return true;
  if (currentHasFileProtocol && candidate.filePath && !candidateHasFileProtocol) return true;
  if (!currentHasFileProtocol && current.filePath && candidateHasFileProtocol) return false;
  if (!current.remoteUrl && candidate.remoteUrl) return true;
  if (!current.content && candidate.content) return true;
  if (candidate.createdAt !== current.createdAt) return candidate.createdAt > current.createdAt;
  return true;
};

export function dedupeArtifactsForDisplay(
  artifacts: Artifact[],
  options: DedupeArtifactsOptions = {},
): Artifact[] {
  const result: Artifact[] = [];
  const keyToIndex = new Map<string, number>();

  for (const artifact of artifacts) {
    const keys = getArtifactIdentityKeys(artifact);
    const existingIndex = keys
      .map(key => keyToIndex.get(key))
      .find((index): index is number => index !== undefined);

    if (existingIndex === undefined) {
      const nextIndex = result.length;
      result.push(artifact);
      for (const key of keys) {
        keyToIndex.set(key, nextIndex);
      }
      continue;
    }

    if (shouldPreferArtifactForDisplay(artifact, result[existingIndex], options)) {
      result[existingIndex] = artifact;
    }
    for (const key of keys) {
      keyToIndex.set(key, existingIndex);
    }
  }

  return result;
}

export function resolveArtifactIdForDisplay(
  artifacts: Artifact[],
  artifactId: string,
  options: DedupeArtifactsOptions = {},
): string {
  const target = artifacts.find(artifact => artifact.id === artifactId);
  if (!target) return artifactId;

  const displayArtifacts = dedupeArtifactsForDisplay(artifacts, options);
  if (displayArtifacts.some(artifact => artifact.id === artifactId)) {
    return artifactId;
  }

  const targetKeys = new Set(getArtifactIdentityKeys(target));
  if (targetKeys.size === 0) return artifactId;

  const displayArtifact = displayArtifacts.find(artifact =>
    getArtifactIdentityKeys(artifact).some(key => targetKeys.has(key))
  );

  return displayArtifact?.id ?? artifactId;
}

export function dedupeArtifactsWithinMessages(artifacts: Artifact[]): Artifact[] {
  const result: Artifact[] = [];
  const keyToIndex = new Map<string, number>();

  for (const artifact of artifacts) {
    const keys = getArtifactIdentityKeys(artifact).map(key => `${artifact.messageId}:${key}`);
    const existingIndex = keys
      .map(key => keyToIndex.get(key))
      .find((index): index is number => index !== undefined);

    if (existingIndex === undefined) {
      const nextIndex = result.length;
      result.push(artifact);
      for (const key of keys) {
        keyToIndex.set(key, nextIndex);
      }
      continue;
    }

    if (shouldPreferArtifactForDisplay(artifact, result[existingIndex])) {
      result[existingIndex] = artifact;
    }
    for (const key of keys) {
      keyToIndex.set(key, existingIndex);
    }
  }

  return result;
}

export function hasToolResultMediaAssets(toolResultMsg: CoworkMessage | undefined): boolean {
  if (!toolResultMsg?.metadata || toolResultMsg.metadata.isError) return false;

  const details = toolResultMsg.metadata.toolResultDetails;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return false;

  const assets = (details as Record<string, unknown>).assets;
  if (!Array.isArray(assets)) return false;

  return assets.some(asset => {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return false;
    const item = asset as Record<string, unknown>;
    if (item.type !== 'image' && item.type !== 'video') return false;
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    const filePath = typeof item.filePath === 'string' ? item.filePath.trim() : '';
    const localPath = typeof item.localPath === 'string' ? item.localPath.trim() : '';
    return Boolean(url || filePath || localPath);
  });
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov']);
const BINARY_DOCUMENT_EXTENSIONS = new Set(['.docx', '.xlsx', '.pptx', '.pdf', '.csv', '.tsv', '.xls']);
const LOCAL_SERVICE_URL_RE = /\bhttps?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d{1,5})?(?:\/[^\s<>"'`)\]]*)?/gi;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi;
const FILE_MARKDOWN_LINK_RE = /\[([^\]]+)\]\((file:\/\/[^)\s]+)\)/gi;
const LOCAL_SERVICE_TRAILING_PUNCTUATION_RE = /[.,;:!?，。；：！？、]+$/;
const PROJECT_DIRECTORY_LABEL_RE = /(?:项目目录|项目路径|工程目录|工作目录|project\s+directory|project\s+path|working\s+directory)\s*[:：]\s*([^\n]+)|(?:项目位置|项目位于)\s*(?:[:：]|为|是|在)?\s*([^\n]+)/gi;
const CD_COMMAND_RE = /(?:^|\n|;|&&|\|\|)\s*(?:[$>]\s*)?cd(?:\s+\/d)?\s+(?:"([^"]+)"|'([^']+)'|`([^`]+)`|([^\s\n;&|]+))/gi;
const FILE_LIKE_PATH_EXTENSION_RE = /\.[A-Za-z0-9]{1,12}$/;


export function getArtifactTypeFromExtension(ext: string): ArtifactType | null {
  return getArtifactTypeByExtension(ext);
}

export function isImageExtension(ext: string): boolean {
  return IMAGE_EXTENSIONS.has(ext.toLowerCase());
}

export function isVideoExtension(ext: string): boolean {
  return VIDEO_EXTENSIONS.has(ext.toLowerCase());
}

export function isBinaryDocumentExtension(ext: string): boolean {
  return BINARY_DOCUMENT_EXTENSIONS.has(ext.toLowerCase());
}

function trimLocalServiceUrl(rawUrl: string): string {
  let url = rawUrl.trim();
  while (url.endsWith(')') && !url.includes('(')) {
    url = url.slice(0, -1);
  }
  while (url.endsWith(']') && !url.includes('[')) {
    url = url.slice(0, -1);
  }
  return url.replace(LOCAL_SERVICE_TRAILING_PUNCTUATION_RE, '');
}

function decodeProjectDirectoryFileUrl(value: string): string {
  const trimmed = value.trim();
  if (!/^file:/i.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[A-Za-z]:/.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return pathname;
  } catch {
    return '';
  }
}

function cleanProjectDirectoryCandidate(value: string): string {
  let candidate = value.trim();
  const markdownLinkMatch = candidate.match(/^\[\s*`?([^`\]\n]+?)`?\s*\]\(([^)\n]+)\)/);
  if (markdownLinkMatch) {
    const linkText = markdownLinkMatch[1].trim();
    const hrefPath = decodeProjectDirectoryFileUrl(markdownLinkMatch[2]);
    candidate = isAbsoluteProjectDirectoryCandidate(linkText) || linkText.includes('/') || linkText.includes('\\')
      ? linkText
      : hrefPath || linkText;
  }

  return candidate
    .trim()
    .replace(/^`+|`+$/g, '')
    .replace(/[，。；;,.]+$/g, '')
    .trim();
}

function isAbsoluteProjectDirectoryCandidate(value: string): boolean {
  return /^\/[^/]/.test(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^\\\\/.test(value) ||
    /^~\//.test(value);
}

function isPlausibleProjectDirectoryCandidate(value: string): boolean {
  if (!value) return false;
  if (/^[`[\](){}<>]+$/.test(value)) return false;
  return isAbsoluteProjectDirectoryCandidate(value) ||
    value.includes('/') ||
    value.includes('\\') ||
    /^[\w.-]+$/.test(value);
}

function resolveRelativeProjectDirectory(candidate: string, baseDirectory?: string): string {
  const base = baseDirectory?.trim();
  if (!base || isAbsoluteProjectDirectoryCandidate(candidate)) return candidate;
  if (!candidate || candidate.startsWith('$')) return candidate;

  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const normalizedBase = base.replace(/[\\/]+$/g, '');
  const combined = `${normalizedBase}${separator}${candidate}`;
  const parts = combined.replace(/\\/g, '/').split('/');
  const resolvedParts: string[] = [];
  const prefix = combined.startsWith('/') ? '/' : '';

  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolvedParts.pop();
      continue;
    }
    resolvedParts.push(part);
  }

  return `${prefix}${resolvedParts.join('/')}`;
}

function pathDirectoryName(value: string): string {
  let normalized = value.trim().replace(/\\/g, '/');
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  const separatorIndex = normalized.lastIndexOf('/');
  if (separatorIndex <= 0) return normalized;
  return normalized.slice(0, separatorIndex);
}

function fileUrlPathToDirectory(value: string, linkText?: string): string {
  const decoded = decodeProjectDirectoryFileUrl(value);
  if (!decoded) return '';
  const link = linkText?.trim() || '';
  if (decoded.endsWith('/') || link.endsWith('/')) {
    return decoded.replace(/[\\/]+$/g, '');
  }
  const lastSegment = decoded.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  const linkLastSegment = link.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  const targetLooksLikeFile = FILE_LIKE_PATH_EXTENSION_RE.test(lastSegment) ||
    FILE_LIKE_PATH_EXTENSION_RE.test(linkLastSegment);
  return targetLooksLikeFile ? pathDirectoryName(decoded) : decoded;
}

function normalizeDirectoryForCompare(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
}

function splitDirectoryParts(value: string): {
  prefix: string;
  parts: string[];
} {
  const normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/g, '');
  if (/^[A-Za-z]:\//.test(normalized)) {
    return {
      prefix: normalized.slice(0, 3),
      parts: normalized.slice(3).split('/').filter(Boolean),
    };
  }
  if (normalized.startsWith('/')) {
    return {
      prefix: '/',
      parts: normalized.slice(1).split('/').filter(Boolean),
    };
  }
  return {
    prefix: '',
    parts: normalized.split('/').filter(Boolean),
  };
}

function commonProjectDirectory(directories: string[]): string {
  const normalizedDirectories = Array.from(new Set(
    directories
      .map(directory => directory.trim())
      .filter(Boolean)
      .map(directory => directory.replace(/\\/g, '/').replace(/\/+$/g, '')),
  ));
  if (normalizedDirectories.length < 2) return '';

  const first = splitDirectoryParts(normalizedDirectories[0]);
  const commonParts = [...first.parts];
  for (const directory of normalizedDirectories.slice(1)) {
    const current = splitDirectoryParts(directory);
    if (current.prefix.toLowerCase() !== first.prefix.toLowerCase()) return '';
    let index = 0;
    while (
      index < commonParts.length &&
      index < current.parts.length &&
      commonParts[index].toLowerCase() === current.parts[index].toLowerCase()
    ) {
      index++;
    }
    commonParts.length = index;
  }

  if (commonParts.length === 0) return '';
  return `${first.prefix}${commonParts.join('/')}`;
}

function addProjectDirectoryCandidate(
  candidates: ShareDeploymentProjectCandidate[],
  inputDirectory: string,
  source: ShareDeploymentProjectCandidate['source'],
  confidence: number,
  options: {
    fallbackProjectDirectory?: string;
    reason?: string;
    evidence?: string;
    messageId?: string;
  } = {},
): void {
  const cleaned = cleanProjectDirectoryCandidate(inputDirectory);
  if (!isPlausibleProjectDirectoryCandidate(cleaned)) return;
  const directory = resolveRelativeProjectDirectory(cleaned, options.fallbackProjectDirectory);
  if (!isPlausibleProjectDirectoryCandidate(directory)) return;
  const normalized = normalizeDirectoryForCompare(directory);
  if (!normalized) return;

  const existing = candidates.find(candidate => normalizeDirectoryForCompare(candidate.directory) === normalized);
  const candidate: ShareDeploymentProjectCandidate = {
    directory,
    source,
    confidence,
    ...(options.reason ? { reason: options.reason } : {}),
    ...(options.evidence ? { evidence: options.evidence } : {}),
    ...(options.messageId ? { messageId: options.messageId } : {}),
    detectedAt: Date.now(),
  };
  if (!existing) {
    candidates.push(candidate);
    return;
  }
  if (candidate.confidence > existing.confidence) {
    Object.assign(existing, candidate);
  }
}

function selectBestProjectDirectoryCandidate(
  candidates: ShareDeploymentProjectCandidate[],
): ShareDeploymentProjectCandidate | undefined {
  return [...candidates].sort((a, b) => b.confidence - a.confidence)[0];
}

export function collectProjectDirectoryCandidatesFromText(
  messageContent: string,
  fallbackProjectDirectory?: string,
  messageId?: string,
): ShareDeploymentProjectCandidate[] {
  const candidates: ShareDeploymentProjectCandidate[] = [];

  const labelRe = new RegExp(PROJECT_DIRECTORY_LABEL_RE.source, 'gi');
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = labelRe.exec(messageContent)) !== null) {
    addProjectDirectoryCandidate(
      candidates,
      labelMatch[1] || labelMatch[2] || '',
      ShareDeploymentCandidateSource.TextLabeledPath,
      85,
      {
        fallbackProjectDirectory,
        reason: 'Matched an explicit project directory label in the assistant response.',
        evidence: labelMatch[0],
        messageId,
      },
    );
  }

  const cdRe = new RegExp(CD_COMMAND_RE.source, 'gi');
  let cdMatch: RegExpExecArray | null;
  while ((cdMatch = cdRe.exec(messageContent)) !== null) {
    addProjectDirectoryCandidate(
      candidates,
      cdMatch[1] || cdMatch[2] || cdMatch[3] || cdMatch[4] || '',
      ShareDeploymentCandidateSource.TextCdCommand,
      80,
      {
        fallbackProjectDirectory,
        reason: 'Matched a cd command near the local service output.',
        evidence: cdMatch[0],
        messageId,
      },
    );
  }

  const fileLinkDirectories: string[] = [];
  const fileLinkRe = new RegExp(FILE_MARKDOWN_LINK_RE.source, 'gi');
  let fileLinkMatch: RegExpExecArray | null;
  while ((fileLinkMatch = fileLinkRe.exec(messageContent)) !== null) {
    const directory = fileUrlPathToDirectory(fileLinkMatch[2], fileLinkMatch[1]);
    if (!directory) continue;
    fileLinkDirectories.push(directory);
    addProjectDirectoryCandidate(
      candidates,
      directory,
      ShareDeploymentCandidateSource.TextFileLink,
      82,
      {
        reason: 'Matched a local file link in the assistant response.',
        evidence: fileLinkMatch[0],
        messageId,
      },
    );
  }

  const commonDirectory = commonProjectDirectory(fileLinkDirectories);
  if (commonDirectory) {
    addProjectDirectoryCandidate(
      candidates,
      commonDirectory,
      ShareDeploymentCandidateSource.TextCommonParent,
      84,
      {
        reason: 'Matched the common parent directory of local file links.',
        messageId,
      },
    );
  }

  return candidates;
}

export function normalizeLocalServiceUrlForDedup(url: string): string {
  try {
    const parsed = new URL(trimLocalServiceUrl(url));
    const pathname = parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return trimLocalServiceUrl(url).toLowerCase();
  }
}

export function normalizeLocalServiceOrigin(url: string): string {
  try {
    const parsed = new URL(trimLocalServiceUrl(url));
    return parsed.origin.toLowerCase();
  } catch {
    return trimLocalServiceUrl(url).replace(/\/+$/, '').toLowerCase();
  }
}

function isLocalServiceUrl(url: string): boolean {
  try {
    const parsed = new URL(trimLocalServiceUrl(url));
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    if (!isHttp) return false;

    return parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '0.0.0.0' ||
      parsed.hostname === '[::1]' ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(parsed.hostname);
  } catch {
    return false;
  }
}

function buildLocalServiceTitle(url: string, linkText?: string): string {
  const title = linkText?.trim();
  if (title && !/^https?:\/\//i.test(title)) {
    return title;
  }

  try {
    const parsed = new URL(url);
    const pathPart = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '');
    return pathPart || parsed.host;
  } catch {
    return url;
  }
}

export function parseLocalServiceUrlsFromText(
  messageContent: string,
  messageId: string,
  sessionId: string,
  context?: { projectDirectory?: string },
): Artifact[] {
  if (!messageContent) return [];

  const artifacts: Artifact[] = [];
  const seenUrls = new Set<string>();
  const projectCandidates = collectProjectDirectoryCandidatesFromText(
    messageContent,
    context?.projectDirectory,
    messageId,
  );
  const projectDirectory = selectBestProjectDirectoryCandidate(projectCandidates)?.directory || '';
  let index = 0;

  const addUrl = (rawUrl: string, linkText?: string) => {
    const url = trimLocalServiceUrl(rawUrl);
    if (!url || !isLocalServiceUrl(url)) return;

    const normalized = normalizeLocalServiceUrlForDedup(url);
    if (seenUrls.has(normalized)) return;
    seenUrls.add(normalized);

    artifacts.push({
      id: `artifact-local-service-${messageId}-${index}`,
      messageId,
      sessionId,
      type: ArtifactTypeValue.LocalService,
      title: buildLocalServiceTitle(url, linkText),
      content: url,
      url,
      localService: {
        url,
        origin: normalizeLocalServiceOrigin(url),
        ...(projectDirectory
          ? { projectDirectory }
          : {}),
        ...(projectCandidates.length > 0
          ? { projectCandidates }
          : {}),
      },
      createdAt: Date.now(),
    });
    index++;
  };

  const markdownRe = new RegExp(MARKDOWN_LINK_RE.source, 'gi');
  let markdownMatch: RegExpExecArray | null;
  while ((markdownMatch = markdownRe.exec(messageContent)) !== null) {
    addUrl(markdownMatch[2], markdownMatch[1]);
  }

  const urlRe = new RegExp(LOCAL_SERVICE_URL_RE.source, 'gi');
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlRe.exec(messageContent)) !== null) {
    addUrl(urlMatch[0]);
  }

  return artifacts;
}

// 前导 `[`、尾随 `]` 都是可选的：模型会把 MEDIA 指令写成 markdown 链接样式
// （实测 2026-10-10，kimi-k2.5 输出 `[MEDIA:C:\…\青禾二期会议邀请函.pptx]`）。
// 不认这对括号的话，捕获到的是 `…邀请函.pptx]`，扩展名变成 `.pptx]`，类型解析
// 失败，这条 MEDIA 交付就整条丢掉。
export const MEDIA_TOKEN_RE = /(?:^|[^\w])[ \t]*\[?MEDIA:\s*`?([^`\n]+?)`?\]?\s*$/gim;

export function parseMediaTokensFromText(
  messageContent: string,
  messageId: string,
  sessionId: string,
): Artifact[] {
  if (!messageContent) return [];

  const artifacts: Artifact[] = [];
  const re = new RegExp(MEDIA_TOKEN_RE.source, 'gim');
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = re.exec(messageContent)) !== null) {
    const filePath = normalizeArtifactFilePath(match[1]);
    if (!filePath) continue;

    const ext = getFileExtension(filePath);
    const artifactType = getArtifactTypeFromExtension(ext);
    if (!artifactType) continue;

    const fileName = getFileName(filePath);

    artifacts.push({
      id: `artifact-media-${messageId}-${index}`,
      messageId,
      sessionId,
      type: artifactType,
      title: fileName,
      content: '',
      fileName,
      filePath,
      createdAt: Date.now(),
    });

    index++;
  }

  return artifacts;
}

const REMOTE_MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;

/**
 * Resolve a markdown link href to a local file path, or null when the href
 * is not a local path (web URL, anchor, mail link, ...). Accepts file://
 * URLs, absolute POSIX/Windows paths, ~-prefixed paths, and relative paths
 * that contain a separator. Bare names without any separator are rejected
 * as too ambiguous. Mirrors the href forms the message renderer treats as
 * local file links.
 */
function resolveLocalHrefPath(rawHref: string): string | null {
  let href = rawHref.trim();
  if (href.startsWith('<') && href.endsWith('>')) {
    href = href.slice(1, -1).trim();
  }
  if (!href || href.startsWith('#') || href.startsWith('//')) return null;
  if (/^(?:file|localfile):/i.test(href)) {
    let decoded = href;
    try {
      decoded = decodeURIComponent(href);
    } catch {
      // Keep the original value if it contains a literal percent sign.
    }
    return normalizeArtifactFilePath(decoded) || null;
  }
  const isWindowsAbsolute = /^[A-Za-z]:[\\/]/.test(href);
  // Any other scheme (http:, https:, mailto:, tel:, ...) is not a local path.
  if (!isWindowsAbsolute && /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;

  const candidate = normalizeArtifactFilePath(href);
  if (!candidate) return null;
  const isPosixAbsolute = candidate.startsWith('/');
  const isHomePath = candidate === '~' || candidate.startsWith('~/') || candidate.startsWith('~\\');
  const hasSeparator = candidate.includes('/') || candidate.includes('\\');
  if (isPosixAbsolute || isWindowsAbsolute || isHomePath || hasSeparator) {
    return candidate;
  }
  return null;
}
const REMOTE_IMAGE_URL_RE = /(?:^|[\s<("'`])(https?:\/\/[^\s<>"'`)]*\.(?:png|jpe?g|gif|webp|bmp|avif)(?:\?[^\s<>"'`)]*)?)(?:[\s>)"'`]|$)/gi;

type MarkdownLinkMatch = {
  fullMatch: string;
  linkText: string;
  href: string;
  start: number;
  end: number;
};

function findMarkdownLinkMatches(text: string): MarkdownLinkMatch[] {
  const matches: MarkdownLinkMatch[] = [];
  let searchIndex = 0;

  while (searchIndex < text.length) {
    const openBracket = text.indexOf('[', searchIndex);
    if (openBracket < 0) break;

    const closeBracket = text.indexOf(']', openBracket + 1);
    if (closeBracket < 0 || text[closeBracket + 1] !== '(') {
      searchIndex = openBracket + 1;
      continue;
    }

    const start = openBracket > 0 && text[openBracket - 1] === '!' ? openBracket - 1 : openBracket;
    let cursor = closeBracket + 2;
    const hrefStart = cursor;
    let depth = 0;
    let hrefEnd = -1;

    while (cursor < text.length) {
      const char = text[cursor];
      const previousChar = cursor > hrefStart ? text[cursor - 1] : '';
      if (char === '(' && previousChar !== '\\') {
        depth += 1;
      } else if (char === ')' && previousChar !== '\\') {
        if (depth === 0) {
          hrefEnd = cursor;
          break;
        }
        depth -= 1;
      }
      cursor += 1;
    }

    if (hrefEnd < 0) {
      searchIndex = closeBracket + 1;
      continue;
    }

    matches.push({
      fullMatch: text.slice(start, hrefEnd + 1),
      linkText: text.slice(openBracket + 1, closeBracket),
      href: text.slice(hrefStart, hrefEnd),
      start,
      end: hrefEnd + 1,
    });
    searchIndex = hrefEnd + 1;
  }

  return matches;
}

export function stripFileLinksFromText(text: string): string {
  const matches = findMarkdownLinkMatches(text);
  if (matches.length === 0) return text;

  let result = '';
  let cursor = 0;
  for (const match of matches) {
    result += text.slice(cursor, match.start);
    if (!isLocalArtifactLinkHref(match.href)) {
      result += match.fullMatch;
    }
    cursor = match.end;
  }
  result += text.slice(cursor);
  return result;
}

// 「标签：值」式交付必须抓成干净路径，这需要两处配合（实测 2026-09-26：
// 「- 位置：C:\…\中秋节月饼.pptx」）。
//
// 路径体里的全角冒号必须排除：中文答复几乎都用「标签：值」交付路径，而标签前
// 的空格本身就是合法起始边界，只靠边界字符集的话匹配会从空格处起跳、把「位置：」
// 一并吞进路径；排掉全角冒号后这个起点自然失败。
// 起始边界则要补上全角冒号，好让引擎回退到「：」之后重新起跳，抓到真正的路径。
//
// 不这么做的后果是静默的：吞了标签的脏路径被 toAbsoluteArtifactPath 当相对路径
// 拼到 cwd 前面 → 落盘校验必然找不到这个文件 → 卡片被丢，用户界面上一条交付卡片
// 都没有，而模型明明已经写好了文件。全角冒号在 Windows 路径里非法，两处改动都
// 不会误伤正常路径。
const BARE_FILE_PATH_RE = /(?:^|[\s"'`(：])((?:\/|[A-Za-z]:[\\/])?(?:[^\s"'`()\[\]\\/：]+[\\/]+)+[^\s"'`()\[\]\\/：]+\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov|docx|xlsx|pptx|pdf|md|txt|log|csv|yaml|yml|html?|svg))(?:[\s"'`)]|$)/gm;
// 引擎 home 目录名带版本后缀（v2026.8.1 起为 `openclaw-8.1`），前缀匹配必须容忍
// 这个后缀，否则整条路径抓不出来——macOS 上 "Application Support" 含空格，
// 只有本正则能跨空格抓到完整路径，BARE_FILE_PATH_RE 会断在空格处。
const OPENCLAW_WORKSPACE_FILE_PATH_RE = /((?:~|\/Users\/[^/\n]+|[A-Za-z]:[\\/][^\n"'`]+?)[\\/]?(?:Library[\\/]Application Support|AppData[\\/]Roaming|\.config)[\\/][^\n"'`]+?[\\/]openclaw(?:-[^\\/\n"'`]+)?[\\/]state[\\/]workspace-[^\n"'`]+?\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov|docx|xlsx|pptx|pdf|md|txt|log|csv|yaml|yml|html?|svg))(?=$|[\s"'`)])/g;
// Explicit "file delivered here" statements are high-trust intent signals,
// like markdown file links: they surface deliverables regardless of the
// session cwd. A bare path in prose only becomes an artifact when it lives
// inside the cwd.
// A bare `位置：` counts as such a statement too (model phrasing measured
// 2026-09-26: "- 位置：C:\…\中秋节月饼.pptx"). Accepting it is safe because the
// downstream checks still require a file extension plus an explicit
// directory/drive, so prose like "位置：第 3 页" produces nothing.
const SAVED_FILE_INTENT_LABEL_RE =
  /(?:文件(?:已)?保存(?:在|到|为|至|于)?(?:当前|指定|目标)?目录|文件(?:已)?保存(?:在|到|为|至|于)?|文件(?:已)?路径|(?:文件)?位置|保存(?:到|在|为|至|于)|输出(?:到|为|至)|导出(?:到|为|至)|下载(?:到|至)|写入(?:到|至)?)\s*[:：]?[\s"'`（）()]*/g;
const SAVED_FILE_INTENT_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov|docx|xlsx|pptx|pdf|md|txt|log|csv|yaml|yml|html?|svg)\b/i;

function isNormalizedOpenClawWorkspacePath(pathValue: string): boolean {
  return /(?:^|\/)openclaw(?:-[^/]+)?\/state\/workspace-[^/]+\/.+/.test(pathValue);
}

function getMarkdownLinkHrefTarget(href: string): string {
  const trimmed = href.trim();
  if (!trimmed) return '';
  const titleMatch = trimmed.match(/^([^"'`\s]+(?:\s+[^"'`]+)*?)(?:\s+["'`][^"'`]*["'`])$/);
  return (titleMatch?.[1] ?? trimmed).trim();
}

function isLocalArtifactLinkHref(href: string): boolean {
  const filePath = resolveLocalHrefPath(getMarkdownLinkHrefTarget(href));
  return Boolean(filePath && getArtifactTypeFromExtension(getFileExtension(filePath)));
}

export function parseFilePathsFromText(
  messageContent: string,
  messageId: string,
  sessionId: string,
  idPrefix = 'artifact-path',
): Artifact[] {
  if (!messageContent) return [];

  const artifacts: Artifact[] = [];
  const seenPaths = new Set<string>();
  const pushPathArtifact = (rawPath: string, index: number) => {
    const filePath = normalizeArtifactFilePath(rawPath);
    const normalized = normalizeFilePathForDedup(filePath);
    if (
      !filePath
      || seenPaths.has(normalized)
      || (
        isNormalizedOpenClawWorkspacePath(normalized)
        && Array.from(seenPaths).some(seen =>
          isNormalizedOpenClawWorkspacePath(seen)
          && (seen.endsWith(normalized) || normalized.endsWith(seen))
        )
      )
    ) return false;

    const ext = getFileExtension(filePath);
    const artifactType = getArtifactTypeFromExtension(ext);
    if (!artifactType) return false;

    const fileName = getFileName(filePath);

    artifacts.push({
      id: `${idPrefix}-${messageId}-${index}`,
      messageId,
      sessionId,
      type: artifactType,
      title: fileName,
      content: '',
      fileName,
      filePath,
      createdAt: Date.now(),
    });
    seenPaths.add(normalized);
    return true;
  };
  const re = new RegExp(BARE_FILE_PATH_RE.source, 'gm');
  let match: RegExpExecArray | null;
  let index = 0;

  const workspaceRe = new RegExp(OPENCLAW_WORKSPACE_FILE_PATH_RE.source, 'g');
  while ((match = workspaceRe.exec(messageContent)) !== null) {
    if (pushPathArtifact(match[1], index)) index++;
  }

  while ((match = re.exec(messageContent)) !== null) {
    const rawMatch = match[1];
    // Skip URL fragments (e.g. https://host/image.png) — remote images are
    // handled separately; only file: pseudo-URLs are local paths here.
    if (/:\/\//.test(rawMatch) && !/^file:/i.test(rawMatch.trim())) continue;

    if (pushPathArtifact(rawMatch, index)) index++;
  }

  return artifacts;
}

/**
 * Detect files the assistant explicitly says were saved/delivered (e.g.
 * `文件路径：C:\...\report.xlsx`, `文件保存在当前目录：...`). These are
 * high-trust intent signals equivalent to markdown file links, so they are
 * surfaced even when the path lives outside the session working directory
 * (e.g. a Downloads folder). This keeps share availability deterministic
 * regardless of how the model phrases its file delivery.
 */
export function parseSavedFilePathsFromText(
  messageContent: string,
  messageId: string,
  sessionId: string,
): Artifact[] {
  if (!messageContent) return [];

  const artifacts: Artifact[] = [];
  const seenPaths = new Set<string>();
  let index = 0;

  const labelRe = new RegExp(SAVED_FILE_INTENT_LABEL_RE.source, 'g');
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = labelRe.exec(messageContent)) !== null) {
    // Take everything up to the end of the current line after the label,
    // then strip trailing punctuation/quotes. Paths may contain spaces
    // (e.g. "download (7)"), so we accept the whole tail rather than a
    // whitespace-delimited token.
    const afterLabel = messageContent.slice(labelMatch.index + labelMatch[0].length);
    const lineEnd = afterLabel.search(/[\r\n]/);
    let candidate = (lineEnd === -1 ? afterLabel : afterLabel.slice(0, lineEnd)).trim();
    if (!candidate) continue;
    // Handle "保存在当前目录：C:\..." where the label already consumed
    // "保存在" and the value is prefixed by 当前目录/目标目录/工作目录.
    candidate = candidate.replace(/^\s*(?:(?:当前|指定|目标|工作)目录|目录)\s*[:：]?\s*/, '');
    // A markdown hyperlink after the label ([...](file:///...)) is not a raw
    // path — the linked path already becomes its own artifact via
    // parseFileLinksFromMessage. Resolving the wrapper text as a path would
    // produce a bogus artifact card (relative-to-cwd garbage) that always
    // fails to open with "file not found". Skip it.
    if (/\]\s*\(/.test(candidate)) continue;
    // Bound the candidate at the last file extension so trailing prose on the
    // same line ("C:\...\video.mp4 在文件夹中显示") is not absorbed into the
    // path.
    let pathEnd = -1;
    const extScan = new RegExp(SAVED_FILE_INTENT_EXT_RE.source, 'gi');
    let pathExtMatch: RegExpExecArray | null;
    while ((pathExtMatch = extScan.exec(candidate)) !== null) {
      pathEnd = pathExtMatch.index + pathExtMatch[0].length;
    }
    if (pathEnd < 0) continue;
    candidate = candidate.slice(0, pathEnd).trim();
    candidate = candidate.replace(/[\]）)}\]"'"'`。.，,;；]+$/g, '');
    if (!SAVED_FILE_INTENT_EXT_RE.test(candidate)) continue;
    // Require an explicit directory/drive so prose like "保存到桌面" alone
    // doesn't create an artifact.
    if (!/[\\/]/.test(candidate) && !/^[A-Za-z]:/.test(candidate)) continue;

    const filePath = normalizeArtifactFilePath(candidate.replace(/^['"`]|['"`]$/g, ''));
    if (!filePath) continue;
    const normalized = normalizeFilePathForDedup(filePath);
    if (seenPaths.has(normalized)) continue;
    const ext = getFileExtension(filePath);
    const artifactType = getArtifactTypeFromExtension(ext);
    if (!artifactType) continue;

    seenPaths.add(normalized);
    const fileName = getFileName(filePath);
    artifacts.push({
      id: `artifact-saved-${messageId}-${index}`,
      messageId,
      sessionId,
      type: artifactType,
      title: fileName,
      content: '',
      fileName,
      filePath,
      createdAt: Date.now(),
    });
    index++;
  }

  return artifacts;
}

/**
 * 文件链接的显示文字。
 *
 * 现场（2026-12-02 会话 cdeedf83，Mac）：模型把 percent-encode 的整条路径同时写进了
 * 链接文字和 href —— `[ /…/%E4%B8%9C…方案.docx ]( /…/%E4%B8%9C…方案.docx )`。
 * href 本身是对的（解码后与工具回执逐字一致，文件也在），只是链接文字没法看：
 * 卡片标题、正文行内链接都原样显示那串编码。
 *
 * 所以只在「链接文字确实是目标的 percent-encoding」时才换成文件名：
 *   1. 文字里有百分号转义（`%XX`），且解码成功；
 *   2. 解码后的结果就是目标路径，或它的文件名。
 * 两个条件把「`进度100%.docx`」这类字面百分号、以及指向别处的文字都排除在外，
 * 那些情况维持原样（显示模型写的文字）。
 */
export function resolveFileLinkDisplayText(linkText: string, filePath: string): string {
  const text = linkText.trim();
  if (!text || !/%[0-9A-Fa-f]{2}/.test(text)) return linkText;
  let decoded: string;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    return linkText;
  }
  const target = getFileName(filePath).toLowerCase();
  if (!target) return linkText;
  const decodedName = getFileName(decoded).toLowerCase();
  return decodedName === target ? getFileName(filePath) : linkText;
}

export function parseFileLinksFromMessage(
  messageContent: string,
  messageId: string,
  sessionId: string,
): Artifact[] {
  if (!messageContent) return [];

  const artifacts: Artifact[] = [];
  let index = 0;

  for (const match of findMarkdownLinkMatches(messageContent)) {
    const linkText = match.linkText;
    const filePath = resolveLocalHrefPath(getMarkdownLinkHrefTarget(match.href));
    if (!filePath) continue;
    const ext = getFileExtension(filePath);
    const artifactType = getArtifactTypeFromExtension(ext);
    if (!artifactType) continue;

    const fileName = getFileName(filePath);

    artifacts.push({
      id: `artifact-link-${messageId}-${index}`,
      messageId,
      sessionId,
      type: artifactType,
      title: resolveFileLinkDisplayText(linkText, filePath) || fileName,
      content: '',
      fileName,
      filePath,
      createdAt: Date.now(),
    });

    index++;
  }

  return artifacts;
}

export function parseRemoteImageArtifactsFromText(
  messageContent: string,
  messageId: string,
  sessionId: string,
  idPrefix = 'artifact-remote-image',
): Artifact[] {
  if (!messageContent) return [];

  const artifacts: Artifact[] = [];
  const seen = new Set<string>();
  let index = 0;

  const pushImage = (url: string, title?: string) => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl || seen.has(trimmedUrl)) return;
    seen.add(trimmedUrl);
    artifacts.push({
      id: `${idPrefix}-${messageId}-${index++}`,
      messageId,
      sessionId,
      type: 'image',
      title: title?.trim() || `Generated image ${index}`,
      content: trimmedUrl,
      fileName: title?.trim() || `generated-image-${index}`,
      source: 'tool',
      createdAt: Date.now(),
    });
  };

  const markdownRe = new RegExp(REMOTE_MARKDOWN_IMAGE_RE.source, 'g');
  let markdownMatch: RegExpExecArray | null;
  while ((markdownMatch = markdownRe.exec(messageContent)) !== null) {
    pushImage(markdownMatch[2], markdownMatch[1]);
  }

  const bareUrlRe = new RegExp(REMOTE_IMAGE_URL_RE.source, 'gi');
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = bareUrlRe.exec(messageContent)) !== null) {
    pushImage(urlMatch[1]);
  }

  return artifacts;
}

export function parseToolResultMediaArtifacts(
  toolResultMsg: CoworkMessage | undefined,
  sessionId: string,
): Artifact[] {
  if (!toolResultMsg?.metadata || toolResultMsg.metadata.isError) return [];

  const details = toolResultMsg.metadata.toolResultDetails;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return [];

  const detailsRecord = details as Record<string, unknown>;
  const assets = detailsRecord.assets;
  if (!Array.isArray(assets)) return [];
  const taskIdValue = detailsRecord.taskId;
  const taskId = (typeof taskIdValue === 'string' || typeof taskIdValue === 'number')
    && /^[1-9]\d*$/.test(String(taskIdValue).trim())
    ? String(taskIdValue).trim()
    : undefined;
  const isLegacyGeneratedVideoResult = detailsRecord.mediaType === 'video'
    || /^Saved generated videos?:/i.test(toolResultMsg.content.trim())
    || /^Video generation succeeded\./i.test(toolResultMsg.content.trim());

  const artifacts: Artifact[] = [];
  for (let index = 0; index < assets.length; index++) {
    const asset = assets[index];
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) continue;
    const item = asset as Record<string, unknown>;
    if (item.type !== 'image' && item.type !== 'video') continue;
    const artifactType: ArtifactType = item.type === 'video' ? 'video' : 'image';

    const url = typeof item.url === 'string' && item.url.trim()
      ? item.url.trim()
      : '';
    const filePath = typeof item.filePath === 'string' && item.filePath.trim()
      ? normalizeArtifactFilePath(item.filePath)
      : typeof item.localPath === 'string' && item.localPath.trim()
        ? normalizeArtifactFilePath(item.localPath)
        : '';
    if (!url && !filePath) continue;
    const outputIndex = typeof item.outputIndex === 'number'
      && Number.isInteger(item.outputIndex)
      && item.outputIndex >= 0
      ? item.outputIndex
      : index;

    const filename = typeof item.filename === 'string' && item.filename.trim()
      ? item.filename.trim()
      : filePath
        ? getFileName(filePath)
        : `generated-${artifactType}-${index + 1}`;

    artifacts.push({
      id: `artifact-media-${toolResultMsg.id}-${index}`,
      messageId: toolResultMsg.id,
      sessionId,
      type: artifactType,
      title: filename,
      content: filePath ? '' : url,
      fileName: filename,
      ...(filePath ? { filePath } : {}),
      ...(url ? { remoteUrl: url } : {}),
      ...(artifactType === 'video' && taskId
        ? {
            mediaOrigin: {
              type: ArtifactMediaOriginType.GeneratedVideo,
              taskId,
              outputIndex,
            },
          }
        : {}),
      ...(artifactType === 'video' && !taskId && url && isLegacyGeneratedVideoResult
        ? { legacyGeneratedVideoCandidate: true }
        : {}),
      source: 'tool',
      createdAt: toolResultMsg.timestamp || Date.now(),
    });
  }

  return artifacts;
}

/**
 * Tool names (after normalizeToolName: lowercased, underscores/spaces
 * stripped) whose tool input names a file the turn created or updated.
 * Covers both write-style and edit-style tools so edited deliverables get
 * artifact cards without relying on the model linking them in its reply.
 */
const WRITE_TOOL_NAMES = new Set([
  'write',
  'writefile',
  'write_file',
  'edit',
  'editfile',
  'multiedit',
  'createfile',
]);

/**
 * Tool names whose tool_result content may contain bare file paths that should
 * be detected as artifacts. Other tools (e.g. Bash running `find` / `ls`) can
 * produce file listings in their output which should NOT become artifacts.
 */
const IMAGE_GEN_TOOL_NAMES_FOR_PATH_DETECTION = new Set([
  'image_generate',
  'lobsterai_image_generate',
  'nextclaw_image_generate',
]);

export function shouldParseFilePathsFromToolResult(toolName: string | undefined | null): boolean {
  if (!toolName) return false;
  return IMAGE_GEN_TOOL_NAMES_FOR_PATH_DETECTION.has(toolName.toLowerCase());
}

function normalizeToolName(name: string): string {
  return name.toLowerCase().replace(/[_\s]/g, '');
}

function extractFilePath(toolInput: Record<string, unknown>): string | null {
  for (const key of ['file_path', 'path', 'filePath', 'target_file', 'targetFile']) {
    const val = toolInput[key];
    if (typeof val === 'string' && val.length > 0) {
      return val;
    }
  }
  return null;
}

function getFileExtension(filePath: string): string {
  const lastDot = filePath.lastIndexOf('.');
  if (lastDot === -1) return '';
  return filePath.slice(lastDot).toLowerCase();
}

function getFileName(filePath: string): string {
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return lastSlash === -1 ? filePath : filePath.slice(lastSlash + 1);
}

export function parseToolArtifact(
  toolUseMsg: CoworkMessage,
  toolResultMsg: CoworkMessage | undefined,
  sessionId: string,
): Artifact | null {
  const toolName = toolUseMsg.metadata?.toolName;
  if (!toolName || !WRITE_TOOL_NAMES.has(normalizeToolName(toolName))) {
    return null;
  }

  if (toolResultMsg?.metadata?.isError) {
    return null;
  }

  const toolInput = toolUseMsg.metadata?.toolInput as Record<string, unknown> | undefined;
  if (!toolInput) return null;

  const rawFilePath = extractFilePath(toolInput);
  const filePath = rawFilePath ? normalizeArtifactFilePath(rawFilePath) : null;
  if (!filePath) return null;

  const ext = getFileExtension(filePath);
  const artifactType = getArtifactTypeFromExtension(ext);
  if (!artifactType) return null;

  const fileName = getFileName(filePath);
  const isImage = isImageExtension(ext);
  const isVideo = isVideoExtension(ext);
  const isBinaryDoc = isBinaryDocumentExtension(ext);
  const content = (isImage || isVideo || isBinaryDoc) ? '' : (typeof toolInput.content === 'string' ? toolInput.content : '');

  return {
    id: `artifact-tool-${toolUseMsg.id}`,
    messageId: toolUseMsg.id,
    sessionId,
    type: artifactType,
    title: fileName,
    content,
    fileName,
    filePath,
    createdAt: toolUseMsg.timestamp || Date.now(),
  };
}
