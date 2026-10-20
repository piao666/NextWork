import { type Artifact, ArtifactTypeValue } from '../types/artifact';
import type { CoworkMessage } from '../types/cowork';
import {
  isIgnoredArtifactPath,
  isPathInsideDirectory,
  normalizeFilePathForDedup,
  parseFileLinksFromMessage,
  parseFilePathsFromText,
  parseMediaTokensFromText,
  parseRemoteImageArtifactsFromText,
  parseSavedFilePathsFromText,
  parseToolArtifact,
  parseToolResultMediaArtifacts,
  shouldParseFilePathsFromToolResult,
  stripFileLinksFromText,
  toAbsoluteArtifactPath,
} from './artifactParser';
import { parseLocalServiceArtifactsFromMessages } from './localServiceContextParser';

// 引擎 home 从 `openclaw` 改名为 `openclaw-8.1`（v2026.8.1 起），路径里的目录名
// 因此多了一个版本后缀。这里必须跟着放宽：引擎工作区路径多半以裸路径出现在
// 会话文本里，走的是低信任信号，全靠这条豁免绕过 cwd 包含检查；只认 `openclaw/`
// 会让工作区里真正的产物（如 workspace-main/reports/daily.html）升级后整批从
// 产物列表里消失。
//
// 注意这条豁免本身**不区分**工作区里的内容：引擎自己的持久文件（MEMORY.md 等）
// 也落在同一个前缀下，它们的收口在下游的 isAgentInternalWorkspaceFile。
export function isOpenClawWorkspaceArtifactPath(filePath: string): boolean {
  const normalized = normalizeFilePathForDedup(filePath);
  return /(?:^|\/)openclaw(?:-[^/]+)?\/state\/workspace-[^/]+\/.+/.test(normalized);
}

/**
 * 引擎工作区里的「agent 持久文件」不是交付物。
 *
 * 引擎在 Directory Roles 里把 agent workspace 定义为只放持久 agent 文件
 * （AGENTS.md / SOUL.md / IDENTITY.md / USER.md / TOOLS.md / HEARTBEAT.md /
 * MEMORY.md / `memory/**`），产品规则同样写明「内部 Agent workspace 不是用户
 * 交付目录」。但模型只要用 write 工具碰一下这些文件，产物检测就会把它当成交付
 * 卡片挂到界面上：定时任务为了跨会话记住「今天已发送」而写 MEMORY.md，用户看到
 * 的就是一张莫名冒出来的 md 卡片（2026-10-20 定位）。卡片还是整个会话聚合的，
 * 只要任何一轮写过，它就一直挂着。
 *
 * 判据刻意两道都占：**先要求路径在引擎工作区内**，再匹配文件名/`memory/` 目录。
 * 只按 basename 匹配会误伤 —— 用户要求生成一份 `USER.md`、项目里自带 `memory/`
 * 目录这类都在会话工作目录下，不能一起掐掉。
 */
const AGENT_INTERNAL_FILE_BASENAMES = new Set([
  'agents.md',
  'soul.md',
  'identity.md',
  'user.md',
  'tools.md',
  'heartbeat.md',
  'memory.md',
  'dreams.md',
  'bootstrap.md',
]);

export function isAgentInternalWorkspaceFile(filePath: string): boolean {
  const normalized = normalizeFilePathForDedup(filePath);
  if (!isOpenClawWorkspaceArtifactPath(normalized)) return false;
  const segments = normalized.split('/').filter(segment => segment && segment !== '.' && segment !== '..');
  const basename = segments[segments.length - 1] ?? '';
  if (AGENT_INTERNAL_FILE_BASENAMES.has(basename)) return true;
  // 每日记忆日志（memory/YYYY-MM-DD.md）在 workspace 根下的 memory/ 里。
  return segments.includes('memory');
}

/**
 * data URL → 文本的解码兜底。
 *
 * 只在主进程没有 `readTextFileFull`（旧主进程）或那条通道读失败时才走到这里。
 * 用普通 for 循环而不是 `Uint8Array.from(base64, c => c.charCodeAt(0))`：后者的
 * mapFn 是每个字节一次 JS 闭包调用，20MB 文件就是两千万次，会直接占死主线程。
 */
function decodeDataUrlText(dataUrl: string): string {
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Detect artifacts from a session transcript.
 *
 * Detection signals, by trust level:
 * - Tool input paths (write/edit tools) and markdown file links are treated
 *   as intentional signals: kept wherever they point, unless the path is in
 *   an ignored directory (.cowork-temp, node_modules, hidden dirs).
 * - Bare file paths in message text are low-trust: they must additionally be
 *   inside the session working directory.
 * - Media signals (MEDIA: tokens, tool media assets, image-gen tool result
 *   paths) are curated outputs and bypass the directory filters.
 *
 * File paths are resolved to absolute paths (against `cwd`) at collection
 * time so artifacts from different signals dedupe against each other.
 * Existence checks happen later in loadDetectedFileArtifact.
 */
export function collectSessionArtifacts(
  messages: CoworkMessage[],
  sessionId: string,
  cwd?: string,
): Artifact[] {
  const detected = parseLocalServiceArtifactsFromMessages(
    messages,
    sessionId,
    { workingDirectory: cwd },
  );

  const absolutize = (artifact: Artifact): Artifact =>
    artifact.filePath
      ? { ...artifact, filePath: toAbsoluteArtifactPath(artifact.filePath, cwd) }
      : artifact;

  const pushFileArtifactIfNew = (artifact: Artifact, seenFilePaths: Set<string>) => {
    const normalized = artifact.filePath ? normalizeFilePathForDedup(artifact.filePath) : '';
    if (!artifact.filePath || seenFilePaths.has(normalized)) return;
    // 引擎工作区里的持久 agent 文件一律不是交付物（MEMORY.md、memory/*.md 等），
    // 无论它来自哪一路信任级信号。真实交付落在会话工作目录，不受影响。
    if (isAgentInternalWorkspaceFile(artifact.filePath)) return;
    seenFilePaths.add(normalized);
    detected.push(artifact);
  };
  // Intentional signals (markdown links, write/edit tool inputs): no cwd
  // containment so "save to Desktop"-style deliverables still surface.
  const pushLinkedFileArtifact = (artifact: Artifact, seenFilePaths: Set<string>) => {
    const resolved = absolutize(artifact);
    if (!resolved.filePath || isIgnoredArtifactPath(resolved.filePath)) return;
    pushFileArtifactIfNew(resolved, seenFilePaths);
  };
  // Low-trust signals (bare paths in prose): must live inside the session cwd.
  const pushBarePathArtifact = (artifact: Artifact, seenFilePaths: Set<string>) => {
    const resolved = absolutize(artifact);
    if (!resolved.filePath || isIgnoredArtifactPath(resolved.filePath)) return;
    if (
      cwd?.trim()
      && !isPathInsideDirectory(resolved.filePath, cwd)
      && !isOpenClawWorkspaceArtifactPath(resolved.filePath)
    ) return;
    pushFileArtifactIfNew(resolved, seenFilePaths);
  };
  // Curated media outputs: no directory filtering (may live in app data dirs).
  const pushMediaFileArtifact = (artifact: Artifact, seenFilePaths: Set<string>) => {
    pushFileArtifactIfNew(absolutize(artifact), seenFilePaths);
  };
  for (const msg of messages) {
    if (msg.type === 'assistant' && !msg.metadata?.isThinking && msg.content) {
      const seenFilePaths = new Set<string>();
      const fileLinks = parseFileLinksFromMessage(msg.content, msg.id, sessionId);
      for (const fl of fileLinks) {
        pushLinkedFileArtifact(fl, seenFilePaths);
      }

      const savedFilePaths = parseSavedFilePathsFromText(msg.content, msg.id, sessionId);
      for (const sp of savedFilePaths) {
        pushLinkedFileArtifact(sp, seenFilePaths);
      }

      const mediaArtifacts = parseMediaTokensFromText(msg.content, msg.id, sessionId);
      for (const mediaArtifact of mediaArtifacts) {
        pushMediaFileArtifact(mediaArtifact, seenFilePaths);
      }

      // 与 MEDIA_TOKEN_RE 同源（方括号可选）：模型会把 MEDIA 指令写成
      // `[MEDIA:path]` 形态，这里不一起剥掉，残留的方括号会混进下面的裸路径解析。
      const contentWithoutMediaTokens = msg.content.replace(/(?:^|[^\w])[ \t]*\[?MEDIA:\s*`?[^`\n]+?`?\]?\s*$/gim, '');
      const contentWithoutFileLinks = stripFileLinksFromText(contentWithoutMediaTokens);
      const pathArtifacts = parseFilePathsFromText(contentWithoutFileLinks, msg.id, sessionId);
      for (const pa of pathArtifacts) {
        pushBarePathArtifact(pa, seenFilePaths);
      }

      detected.push(...parseRemoteImageArtifactsFromText(msg.content, msg.id, sessionId, 'artifact-remote-assistant'));
    }

    if (msg.type === 'tool_result') {
      const seenFilePaths = new Set<string>();
      const toolMediaArtifacts = parseToolResultMediaArtifacts(msg, sessionId);
      if (toolMediaArtifacts.length > 0) {
        for (const mediaArtifact of toolMediaArtifacts) {
          if (mediaArtifact.filePath) {
            pushMediaFileArtifact(mediaArtifact, seenFilePaths);
          } else {
            detected.push(mediaArtifact);
          }
        }
        continue;
      }

      if (!msg.content) continue;

      const mediaArtifacts = parseMediaTokensFromText(msg.content, msg.id, sessionId);
      for (const ma of mediaArtifacts) {
        pushMediaFileArtifact(ma, seenFilePaths);
      }

      const savedFilePaths = parseSavedFilePathsFromText(msg.content, msg.id, sessionId);
      for (const sp of savedFilePaths) {
        pushLinkedFileArtifact(sp, seenFilePaths);
      }

      // Only parse bare file paths from tool results of image generation tools.
      // Other tools (e.g. Bash running `find`) may output many file paths in their
      // results that should NOT become artifacts.
      const toolUseId = msg.metadata?.toolUseId;
      const pairedToolUse = toolUseId
        ? messages.find(m => m.type === 'tool_use' && m.metadata?.toolUseId === toolUseId)
        : undefined;
      const toolName = pairedToolUse?.metadata?.toolName
        ? String(pairedToolUse.metadata.toolName)
        : '';
      if (shouldParseFilePathsFromToolResult(toolName)) {
        const pathArtifacts = parseFilePathsFromText(msg.content, msg.id, sessionId, 'artifact-toolresult');
        for (const pa of pathArtifacts) {
          pushMediaFileArtifact(pa, seenFilePaths);
        }
      }
      detected.push(...parseRemoteImageArtifactsFromText(msg.content, msg.id, sessionId, 'artifact-remote-toolresult'));
    }

    if (msg.type === 'system') {
      const seenFilePaths = new Set<string>();
      const toolMediaArtifacts = parseToolResultMediaArtifacts(msg, sessionId);
      if (toolMediaArtifacts.length > 0) {
        for (const mediaArtifact of toolMediaArtifacts) {
          if (mediaArtifact.filePath) {
            pushMediaFileArtifact(mediaArtifact, seenFilePaths);
          } else {
            detected.push(mediaArtifact);
          }
        }
        continue;
      }

      if (!msg.content) continue;

      const fileLinks = parseFileLinksFromMessage(msg.content, msg.id, sessionId);
      for (const fl of fileLinks) {
        pushLinkedFileArtifact(fl, seenFilePaths);
      }

      const savedFilePaths = parseSavedFilePathsFromText(msg.content, msg.id, sessionId);
      for (const sp of savedFilePaths) {
        pushLinkedFileArtifact(sp, seenFilePaths);
      }

      const contentWithoutFileLinks = stripFileLinksFromText(msg.content);
      const pathArtifacts = parseFilePathsFromText(contentWithoutFileLinks, msg.id, sessionId, 'artifact-system-path');
      for (const pa of pathArtifacts) {
        pushBarePathArtifact(pa, seenFilePaths);
      }

      detected.push(...parseRemoteImageArtifactsFromText(msg.content, msg.id, sessionId, 'artifact-remote-system'));
    }
  }

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.type === 'tool_use') {
      const toolUseId = msg.metadata?.toolUseId;
      const toolResult = toolUseId
        ? messages.find(m => m.type === 'tool_result' && m.metadata?.toolUseId === toolUseId)
        : messages[i + 1]?.type === 'tool_result' ? messages[i + 1] : undefined;
      const toolArtifact = parseToolArtifact(msg, toolResult, sessionId);
      if (toolArtifact && toolArtifact.filePath) {
        const resolved = absolutize(toolArtifact);
        if (
          resolved.filePath
          && !isIgnoredArtifactPath(resolved.filePath)
          && !isAgentInternalWorkspaceFile(resolved.filePath)
        ) {
          detected.push(resolved);
        }
      }
    }
  }

  return detected;
}

/**
 * Resolve a detected file artifact against disk: verify the file exists and
 * hydrate its content, returning the display-ready artifact or null when the
 * file is missing/unreadable. Videos are returned without reading (players
 * stream from the file path directly).
 */
export async function loadDetectedFileArtifact(
  artifact: Artifact,
  cwd?: string,
): Promise<Artifact | null> {
  if (!artifact.filePath) return null;
  const absPath = toAbsoluteArtifactPath(artifact.filePath, cwd);

  if (artifact.type === ArtifactTypeValue.Video) {
    return { ...artifact, content: '', filePath: absPath };
  }

  if (artifact.type === ArtifactTypeValue.Html) {
    let fileExists = false;
    try {
      const stat = await window.electron.dialog.statFile(absPath);
      fileExists = Boolean(stat?.success && stat.isFile);
    } catch {
      // File unreadable or missing — fall through to content fallback below.
    }
    if (fileExists) {
      // Retain inline content (captured from the write tool input) as a fallback
      // so preview/open still work if the file is removed or its path no longer
      // resolves on this machine between load and open.
      return { ...artifact, filePath: absPath, contentVersion: Date.now() };
    }
    // File missing/unreadable: fall back to inline content instead of dropping
    // the artifact entirely. Clear filePath so preview/open routes use content
    // rather than a path that does not resolve on this machine.
    if (artifact.content) {
      return { ...artifact, filePath: undefined, contentVersion: Date.now() };
    }
    return null;
  }

  const isTextType = artifact.type !== ArtifactTypeValue.Image && artifact.type !== ArtifactTypeValue.Document;

  // 文本产物走主进程直读：整文件 base64 过 IPC + renderer 逐字节解码那条老路，
  // 在大文件上单次就能占住主线程数秒；而切会话会把整个会话的产物批量重读一遍
  // （loadedFileIdsRef 在切会话时清空），于是「连续切换会话 → 整窗无响应」。
  // 文本的 utf8 解码交给 Node 的 Buffer，renderer 拿到的直接是字符串。
  if (isTextType && window.electron.dialog.readTextFileFull) {
    try {
      const textResult = await window.electron.dialog.readTextFileFull(absPath);
      if (textResult?.success && typeof textResult.content === 'string') {
        return { ...artifact, content: textResult.content, filePath: absPath };
      }
    } catch {
      // 落到下面的 data URL 兜底（读取间隙文件被删/被占用等）。
    }
  }

  try {
    const result = await window.electron.dialog.readFileAsDataUrl(absPath);
    if (result?.success && result.dataUrl) {
      let content = result.dataUrl;
      if (isTextType) {
        try {
          content = decodeDataUrlText(result.dataUrl);
        } catch {
          // 解码失败就保留 data URL 原文（与既有行为一致）。
          content = result.dataUrl;
        }
      }
      return { ...artifact, content, filePath: absPath };
    }
  } catch {
    // File unreadable or missing.
  }
  return null;
}
