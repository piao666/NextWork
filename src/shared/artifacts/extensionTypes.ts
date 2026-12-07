/**
 * 产物扩展名 → 产物类型的唯一权威表。
 *
 * 渲染层的对话产物检测（artifactParser）和主进程的本地产物入库
 * （libraryIndexService）必须查同一张表：只要两处各留一份扩展名清单，
 * 就会出现「对话里有产物卡片、本地产物里查无此人」的静默缺失
 * （2026-09-23：`.json`、`.yml`、`.yaml` 正是这么漏掉的）。
 *
 * 新增可识别类型时只改这里，两侧同时生效。
 */
export const ARTIFACT_TYPE_BY_EXTENSION = {
  '.html': 'html',
  '.htm': 'html',
  '.svg': 'svg',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.avif': 'image',
  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  // 音频（2026-12-07 会话 2a237ed5）：edge-tts 等技能生成的 mp3 之前不属于任何
  // 产物类型，模型给出的正确路径（`MEDIA:<path>` 行）在 artifactParser 里被整条
  // 丢弃，用户手里只剩模型手写编码写坏的正文链接，点开只得到「文件不存在」。
  '.mp3': 'audio',
  '.wav': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.ogg': 'audio',
  '.flac': 'audio',
  '.mermaid': 'mermaid',
  '.mmd': 'mermaid',
  '.jsx': 'code',
  '.tsx': 'code',
  '.css': 'code',
  '.md': 'markdown',
  '.txt': 'text',
  '.log': 'text',
  '.yaml': 'text',
  '.yml': 'text',
  '.json': 'text',
  '.csv': 'document',
  '.tsv': 'document',
  '.xls': 'document',
  '.xlsm': 'document',
  '.xlsb': 'document',
  '.doc': 'document',
  '.docx': 'document',
  '.docm': 'document',
  '.dot': 'document',
  '.xlsx': 'document',
  '.ppt': 'document',
  '.pptx': 'document',
  '.pptm': 'document',
  '.ppsx': 'document',
  '.pdf': 'document',
} as const;

export type SharedArtifactType = typeof ARTIFACT_TYPE_BY_EXTENSION[keyof typeof ARTIFACT_TYPE_BY_EXTENSION];

export const SHARED_ARTIFACT_EXTENSIONS: ReadonlySet<string> = new Set(
  Object.keys(ARTIFACT_TYPE_BY_EXTENSION),
);

export const getArtifactTypeByExtension = (extension: string): SharedArtifactType | null => {
  const normalized = extension.trim().toLowerCase();
  return ARTIFACT_TYPE_BY_EXTENSION[normalized as keyof typeof ARTIFACT_TYPE_BY_EXTENSION] ?? null;
};