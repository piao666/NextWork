/**
 * 媒体生成任务「模型请求的文件名」的登记与取用。
 *
 * ## 为什么需要这张表（2026-11-28 现场 da8db5be）
 *
 * `nextclaw_video_generate` 的 schema 声明了 `filename`，模型也照着传了
 * `filename: "blue-kitten-meow.mp4"`。但视频是**异步任务**：generate 只拿回
 * taskId，真正下载落盘发生在几十秒到几分钟后的终态轮询。那条路径上
 * asset 是从任务结果重新构造的，`filename` 早就没了，于是落盘成
 * `generated-video-<时间戳>-1.mp4`。模型看到名字不对，就自己 `cp` 了一份
 * 友好名的副本，会话里出现两张内容相同的视频卡。
 *
 * ## 为什么不记在 `MediaTaskTracker` 上
 *
 * tracker 活在 `pendingMediaTasks` 里，而工具自己的 status 轮询**第一次**
 * 进来 `markMediaTaskHandledByStatusPolling` 就把它删了（为了不让后台轮询
 * 重复处理）。落盘在第 11 次轮询才发生，那时 tracker 早没了。所以按
 * `sessionId:taskId` 单独记一张表，生命周期跟 `mediaStatusPollCounts` 对齐
 * （删会话 / 退出时清）。
 */

export type MediaTaskFileNameRegistry = Map<string, string>;

export const getMediaTaskFileNameKey = (sessionId: string, taskId: string): string =>
  `${sessionId}:${taskId}`;

const normalizeSessionId = (sessionId: string | null | undefined): string => (
  typeof sessionId === 'string' ? sessionId.trim() : ''
);

const normalizeTaskId = (taskId: unknown): string => (
  typeof taskId === 'string' ? taskId.trim() : ''
);

const normalizeFileName = (fileName: unknown): string => (
  typeof fileName === 'string' ? fileName.trim() : ''
);

/**
 * 记下某个任务的模型请求文件名。空值一律不记——没传 `filename` 的任务
 * 必须继续走 `generated-video-<时间戳>-<序号>` 兜底名。
 */
export function rememberMediaTaskFileName(
  registry: MediaTaskFileNameRegistry,
  sessionId: string | null | undefined,
  taskId: unknown,
  fileName: unknown,
): void {
  const sessionKey = normalizeSessionId(sessionId);
  const taskKey = normalizeTaskId(taskId);
  const name = normalizeFileName(fileName);
  if (!sessionKey || !taskKey || !name) return;
  registry.set(getMediaTaskFileNameKey(sessionKey, taskKey), name);
}

export function readMediaTaskFileName(
  registry: MediaTaskFileNameRegistry,
  sessionId: string | null | undefined,
  taskId: unknown,
): string | undefined {
  const sessionKey = normalizeSessionId(sessionId);
  const taskKey = normalizeTaskId(taskId);
  if (!sessionKey || !taskKey) return undefined;
  return registry.get(getMediaTaskFileNameKey(sessionKey, taskKey));
}

const assetHasFileName = (asset: object): boolean => {
  const value = (asset as { filename?: unknown }).filename;
  return typeof value === 'string' && value.trim().length > 0;
};

/**
 * 给落盘前的 assets 套上模型请求的文件名。
 *
 * asset 自带非空 `filename` 的优先（图片分支、server 分支的同步返回已经带了），
 * 只给没有的补——不覆盖调用方已经决定的名字。查不到请求名时原数组原样返回，
 * 行为与引入这张表之前完全一致。
 *
 * 泛型约束是 `T extends object` 而不是 `T extends { filename?: string }`：
 * 调用方的 asset 字面量里没有 `filename` 这个键时，弱类型检测会让 `T` 推不出
 * 原始形状，返回值丢掉 `type/url`，下游 `persistGeneratedVideos` 直接类型不匹配。
 */
export function withMediaTaskRequestedFileName<T extends object>(
  registry: MediaTaskFileNameRegistry,
  assets: T[],
  sessionId: string | null | undefined,
  taskId: unknown,
): T[] {
  const requestedFileName = readMediaTaskFileName(registry, sessionId, taskId);
  if (!requestedFileName) return assets;
  if (assets.every(assetHasFileName)) return assets;
  return assets.map(asset => (
    assetHasFileName(asset)
      ? asset
      : { ...asset, filename: requestedFileName }
  ));
}

export function clearMediaTaskFileNamesForSession(
  registry: MediaTaskFileNameRegistry,
  sessionId: string,
): void {
  const sessionKey = normalizeSessionId(sessionId);
  if (!sessionKey) return;
  const prefix = `${sessionKey}:`;
  for (const key of registry.keys()) {
    if (key.startsWith(prefix)) registry.delete(key);
  }
}

export type MediaTaskDurationRegistry = Map<string, number>;

/**
 * 记下某个视频任务「用户要求的时长（秒）」。
 *
 * 2026-12-03 现场 902972c1：用户要 4 秒，上游实际出了约 5 秒，而模型的最终回复
 * 照着用户要求写「时长4秒」——因为工具结果里只有文件链接，没有任何时长信息。
 * 视频是异步任务，真正落盘发生在几十秒到几分钟后的终态轮询，那时 generate
 * 的入参早已不在手上，所以和文件名一样按 `sessionId:taskId` 单独记一张表。
 *
 * 只有用户/模型明确要求了时长才记；没要求的任务不记，汇报时只报实际时长。
 */
export function rememberMediaTaskRequestedDurationSeconds(
  registry: MediaTaskDurationRegistry,
  sessionId: string | null | undefined,
  taskId: unknown,
  durationSeconds: number | undefined,
): void {
  const sessionKey = normalizeSessionId(sessionId);
  const taskKey = normalizeTaskId(taskId);
  if (!sessionKey || !taskKey || durationSeconds === undefined) return;
  registry.set(getMediaTaskFileNameKey(sessionId, taskKey), durationSeconds);
}

export function readMediaTaskRequestedDurationSeconds(
  registry: MediaTaskDurationRegistry,
  sessionId: string | null | undefined,
  taskId: unknown,
): number | undefined {
  const sessionKey = normalizeSessionId(sessionId);
  const taskKey = normalizeTaskId(taskId);
  if (!sessionKey || !taskKey) return undefined;
  return registry.get(getMediaTaskFileNameKey(sessionId, taskKey));
}

export function clearMediaTaskDurationsForSession(
  registry: MediaTaskDurationRegistry,
  sessionId: string,
): void {
  const sessionKey = normalizeSessionId(sessionId);
  if (!sessionKey) return;
  const prefix = `${sessionKey}:`;
  for (const key of registry.keys()) {
    if (key.startsWith(prefix)) registry.delete(key);
  }
}
