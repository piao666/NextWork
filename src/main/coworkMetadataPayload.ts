/**
 * 会话消息 metadata 落库前的体积闸（2026-11-23）。
 *
 * 背景：`toolResultDetails` 会原样落进 cowork_messages.metadata。exec / browser
 * 这类工具的结果里带着超长聚合输出（实测单条 `aggregated` 20 万字符、browser
 * `result.content` 26 万字符），一个 3.3 万条消息的会话库能做到 84MB metadata，
 * 启动加载时直接把主进程推到 2.6GB+。
 *
 * 这里只做一件事：把 `toolResultDetails` 里的超长字符串截断到可读长度，保留
 * 字段结构、保留前 N 个字符。**不碰**：
 *   - `content`（对话正文）
 *   - `imageAttachmentPreviews`（base64，截断会直接坏图；图片体积由生成侧压缩）
 *   - `toolResult`（正文副本，长度与 content 同量级）
 *   - 其它任何 metadata 键
 *
 * 只影响“落库副本”；流式期间发给渲染进程的对象仍是完整内容，UI 不受影响。
 */

/** 单个字符串字段的落库上限。正常工具输出远小于这个值，超过的多是重复的聚合日志。 */
export const COWORK_TOOL_DETAILS_MAX_STRING_CHARS = 32_000;

const MAX_DEPTH = 12;
const TRUNCATION_SUFFIX = '\n…(truncated for storage)';

function limitToolDetailsValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    if (value.length <= COWORK_TOOL_DETAILS_MAX_STRING_CHARS) return value;
    return `${value.slice(0, COWORK_TOOL_DETAILS_MAX_STRING_CHARS)}${TRUNCATION_SUFFIX}`;
  }
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    return value.map(entry => limitToolDetailsValue(entry, depth + 1));
  }
  if (value && typeof value === 'object') {
    const limited: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      limited[key] = limitToolDetailsValue(entry, depth + 1);
    }
    return limited;
  }
  return value;
}

/**
 * 返回用于落库的 metadata。没有 `toolResultDetails` 时原样返回（引用不变）。
 * 有的话返回一个浅拷贝，避免改动调用方仍在使用的原对象。
 */
export function limitCoworkMetadataForStorage<T>(metadata: T): T {
  if (!metadata || typeof metadata !== 'object') return metadata;
  const record = metadata as Record<string, unknown>;
  if (!('toolResultDetails' in record)) return metadata;
  const details = record.toolResultDetails;
  if (details === undefined) return metadata;
  return { ...record, toolResultDetails: limitToolDetailsValue(details, 0) } as T;
}

/** 序列化 metadata 供 SQLite 落库；null/undefined 返回 null。 */
export function stringifyCoworkMetadataForStorage(metadata: unknown): string | null {
  if (metadata === null || metadata === undefined) return null;
  return JSON.stringify(limitCoworkMetadataForStorage(metadata));
}