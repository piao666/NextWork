import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  isLibraryDirectPngThumbnailExtension,
  isLibraryRasterThumbnailExtension,
  LibraryThumbnailError,
  LibraryThumbnailFailureCode,
  LibraryThumbnailRequestPriority,
  type LibraryThumbnailRequestPriorityType,
  type LibraryThumbnailSize,
} from '../../shared/library/thumbnail';

interface ThumbnailFileStat {
  isFile: () => boolean;
  mtimeMs: number;
  size: number;
}

interface LibraryThumbnailServiceOptions {
  createThumbnail: (filePath: string, size: LibraryThumbnailSize) => Promise<Buffer>;
  getCacheDirectory?: () => string;
  statFile?: (filePath: string) => Promise<ThumbnailFileStat>;
  // Returns true when a rendered frame is a uniform fill (genuinely blank).
  // Defaults to a byte-size heuristic; the production wiring passes a
  // pixel-sampling detector so small-but-valid thumbnails (e.g. one-line
  // .txt files) aren't mistaken for blanks.
  isBlankBuffer?: (buffer: Buffer) => boolean;
  maxConcurrency?: number;
  maxMemoryEntries?: number;
  maxDiskEntries?: number;
  size?: LibraryThumbnailSize;
}

interface LibraryThumbnailGenerateOptions {
  requestId?: string;
  priority?: LibraryThumbnailRequestPriorityType;
  // 覆盖实例默认尺寸：不同尺寸按各自的缓存键渲染并缓存（见 generate）。
  size?: LibraryThumbnailSize;
}

interface QueuedThumbnailRequest {
  cacheKey: string;
  requestIds: Set<string>;
  hasAnonymousConsumer: boolean;
  priority: LibraryThumbnailRequestPriorityType;
  sequence: number;
  started: boolean;
  run: () => Promise<string>;
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
  promise: Promise<string>;
}

export const LibraryThumbnailCacheVersion = {
  RasterCanvas: 'raster-canvas-v1',
  DirectCanvas: 'direct-canvas-v1',
  // Bumped when the capture barrier stopped accepting a stale (pre-fit) frame:
  // v3 entries are pictures of the page before it was scaled and centred, and
  // they outlive every upgrade until the source file itself changes.
  // v5: docx thumbnails are fitted to the body box instead of the A4 page box.
  // v6: ...and docx is scaled to fill the thumbnail width, so neither the A4
  // page box nor a half-empty page can leave the container's grey showing down
  // both sides. v5 entries still carry that grey, and cached entries outlive
  // upgrades until the source file itself changes.
  // v7 (2026-10-21): the captured frame is cropped by its own reported size
  // instead of the requested one. On a Retina host the offscreen route hands
  // back a 2x bitmap that reports itself as 960x544, so cropping 480x270 took
  // the top-left quadrant: every thumbnail of every type this route served came
  // out magnified 2x and running off the right edge. Applies to html/pdf/xlsx
  // and the rest of the types this key covers, not just docx.
  PresentedFrame: 'presentation-stamp-v7',
  // v7: docx goes back to fitting the body box. v6's width fill cropped the page
  // to its first paragraphs — a portrait body box cannot both span 480px and
  // stay inside 270px — which turned out to be harder to recognise than the grey
  // it removed. Its own key rather than a PresentedFrame bump, so html
  // thumbnails (whose rendering did not change) keep their cache.
  // v2 (2026-10-21): two fixes landed together, both of which make v1 entries
  // unusable. (a) The presentation stamp now only lights up after the render has
  // finished positioning the page, so the capture barrier can tell the pre-fit
  // frame from the ready one -- v1 entries are pictures of the page at 1:1
  // anchored top-left with its right side cropped. (b) The captured frame is
  // cropped by its own reported size rather than the requested one, so a Retina
  // host no longer keeps the top-left quadrant of a 2x bitmap. Either one alone
  // leaves broken images that live forever until the source changes.
  DocxBodyBoxFit: 'docx-body-box-fit-v2',
  // v7 (2026-10-21): same two fixes as DocxBodyBoxFit v2 — the first slide is
  // fitted and captured the same way, so its cached pre-fit frames and its
  // 2x-cropped Retina frames have to go too.
  PptxFirstSlidePresentedFrame: 'pptx-source-aware-presentation-stamp-v7',
} as const;
// A rendered thumbnail that lands under this many bytes is a solid-background
// blank frame (a 480x270 fill is ~1.3 KB). Older builds cached those permanently;
// a version bump invalidates them on upgrade, and this floor keeps a blank from
// ever squatting in the cache again. Used only as the default blank detector;
// production wiring overrides it with pixel-sampling (see thumbnailBlankDetect).
const BLANK_THUMBNAIL_MAX_BYTES = 4 * 1024;
const DEFAULT_IS_BLANK = (buffer: Buffer): boolean => buffer.length < BLANK_THUMBNAIL_MAX_BYTES;
const DEFAULT_THUMBNAIL_SIZE = { width: 480, height: 270 };
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const LIBRARY_THUMBNAIL_PRIORITY_SET = new Set<number>(
  Object.values(LibraryThumbnailRequestPriority),
);

const isValidPngBuffer = (buffer: Buffer): boolean => (
  buffer.length > PNG_SIGNATURE.length
  && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
);

// 单边像素上限：挡住 renderer 传来的异常尺寸把隐藏窗口和 canvas 撑爆。
const MAX_THUMBNAIL_DIMENSION = 4096;

/**
 * 解析调用方显式指定的渲染尺寸。
 *
 * size 经 IPC 从 renderer 传进来，属外部输入，只接受正有限整数并设上限。
 * 任何不合规的值一律静默回退到实例默认尺寸，不抛错——渲成卡片尺寸总好过让
 * 整条附件链路失败。回退时 explicit 为 false，缓存键也与「没传尺寸」一致。
 */
const resolveThumbnailSize = (
  requested: LibraryThumbnailSize | undefined,
  fallback: LibraryThumbnailSize,
): { size: LibraryThumbnailSize; explicit: boolean } => {
  if (!requested) return { size: fallback, explicit: false };
  const width = Math.floor(requested.width);
  const height = Math.floor(requested.height);
  const valid = Number.isFinite(width) && Number.isFinite(height)
    && width > 0 && height > 0
    && width <= MAX_THUMBNAIL_DIMENSION && height <= MAX_THUMBNAIL_DIMENSION;
  return valid
    ? { size: { width, height }, explicit: true }
    : { size: fallback, explicit: false };
};

export const getLibraryThumbnailCacheVersion = (filePath: string): string => {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.pptx') {
    return LibraryThumbnailCacheVersion.PptxFirstSlidePresentedFrame;
  }
  if (extension === '.docx') {
    return LibraryThumbnailCacheVersion.DocxBodyBoxFit;
  }
  if (isLibraryRasterThumbnailExtension(extension)) {
    return LibraryThumbnailCacheVersion.RasterCanvas;
  }
  if (isLibraryDirectPngThumbnailExtension(extension)) {
    return LibraryThumbnailCacheVersion.DirectCanvas;
  }
  return LibraryThumbnailCacheVersion.PresentedFrame;
};

export class LibraryThumbnailService {
  private readonly createThumbnail: LibraryThumbnailServiceOptions['createThumbnail'];
  private readonly getCacheDirectory?: () => string;
  private readonly statFile: NonNullable<LibraryThumbnailServiceOptions['statFile']>;
  private readonly isBlankBuffer: NonNullable<LibraryThumbnailServiceOptions['isBlankBuffer']>;
  private readonly maxConcurrency: number;
  private readonly maxMemoryEntries: number;
  private readonly maxDiskEntries: number;
  private readonly size: LibraryThumbnailSize;
  private readonly memoryCache = new Map<string, string>();
  private readonly inFlight = new Map<string, QueuedThumbnailRequest>();
  private readonly requestsById = new Map<string, QueuedThumbnailRequest>();
  private readonly preparingRequestIds = new Set<string>();
  private readonly canceledPreparingRequestIds = new Set<string>();
  private readonly pendingRequests: QueuedThumbnailRequest[] = [];
  private activeCount = 0;
  private nextSequence = 0;
  private nextTemporaryFileId = 0;
  private diskPrunePromise?: Promise<void>;

  constructor(options: LibraryThumbnailServiceOptions) {
    this.createThumbnail = options.createThumbnail;
    this.getCacheDirectory = options.getCacheDirectory;
    this.statFile = options.statFile ?? (filePath => fs.promises.stat(filePath));
    this.isBlankBuffer = options.isBlankBuffer ?? DEFAULT_IS_BLANK;
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 3));
    this.maxMemoryEntries = Math.max(1, Math.floor(options.maxMemoryEntries ?? 128));
    this.maxDiskEntries = Math.max(1, Math.floor(options.maxDiskEntries ?? 256));
    this.size = options.size ?? DEFAULT_THUMBNAIL_SIZE;
  }

  async generate(
    filePath: string,
    options: LibraryThumbnailGenerateOptions = {},
  ): Promise<string> {
    if (!filePath.trim()) throw new Error('Missing file path');

    const resolvedPath = path.resolve(filePath.trim());
    if (options.requestId) this.preparingRequestIds.add(options.requestId);
    let stat: ThumbnailFileStat;
    try {
      try {
        stat = await this.statFile(resolvedPath);
      } catch (error) {
        throw new LibraryThumbnailError(
          LibraryThumbnailFailureCode.SourceReadFailed,
          error instanceof Error ? error.message : 'Thumbnail source could not be read',
        );
      }
      if (options.requestId && this.canceledPreparingRequestIds.delete(options.requestId)) {
        throw new LibraryThumbnailError(
          LibraryThumbnailFailureCode.RequestCanceled,
          'Thumbnail request was canceled',
        );
      }
    } finally {
      if (options.requestId) {
        this.preparingRequestIds.delete(options.requestId);
        this.canceledPreparingRequestIds.delete(options.requestId);
      }
    }
    if (!stat.isFile()) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.SourceReadFailed,
        'Thumbnail source is not a file',
      );
    }

    const { size: effectiveSize, explicit: hasExplicitSize } = resolveThumbnailSize(
      options.size,
      this.size,
    );
    const cacheKeyParts = [
      getLibraryThumbnailCacheVersion(resolvedPath),
      resolvedPath,
      stat.mtimeMs,
      stat.size,
    ];
    // 渲染尺寸必须并进缓存键：getDiskPath 是 sha256(cacheKey)，尺寸不入键的话，
    // 图库先缓存的 480x270 卡片缩略图会被 cowork 的高分辨率请求直接命中，
    // 修了等于没修。只在显式传尺寸时追加这一段，默认路径的键形状保持不变，
    // 图库既有的磁盘缓存不会因此失效。
    if (hasExplicitSize) {
      cacheKeyParts.push(`${effectiveSize.width}x${effectiveSize.height}`);
    }
    const cacheKey = cacheKeyParts.join('\0');
    const memoryValue = this.getMemoryValue(cacheKey);
    if (memoryValue) return memoryValue;

    const priority = options.priority !== undefined
      && LIBRARY_THUMBNAIL_PRIORITY_SET.has(options.priority)
      ? options.priority
      : LibraryThumbnailRequestPriority.Background;
    const existingRequest = this.inFlight.get(cacheKey);
    if (existingRequest) {
      if (options.requestId) {
        existingRequest.requestIds.add(options.requestId);
        this.requestsById.set(options.requestId, existingRequest);
      } else {
        existingRequest.hasAnonymousConsumer = true;
      }
      if (!existingRequest.started && priority < existingRequest.priority) {
        existingRequest.priority = priority;
        this.pumpQueue();
      }
      return existingRequest.promise;
    }

let resolveRequest: (value: string) => void = () => undefined;
    let rejectRequest: (error: unknown) => void = () => undefined;
    const promise = new Promise<string>((resolve, reject) => {
      resolveRequest = resolve;
      rejectRequest = reject;
    });
    const request: QueuedThumbnailRequest = {
      cacheKey,
      requestIds: new Set(options.requestId ? [options.requestId] : []),
      hasAnonymousConsumer: !options.requestId,
      priority,
      sequence: this.nextSequence++,
      started: false,
      run: async () => {
        const diskValue = await this.readDiskValue(cacheKey);
        if (diskValue) return diskValue;

        const buffer = await this.createThumbnail(resolvedPath, effectiveSize);
        if (!isValidPngBuffer(buffer)) {
          throw new LibraryThumbnailError(
            LibraryThumbnailFailureCode.DirectPngInvalid,
            'Thumbnail output is not a valid PNG',
          );
        }
        await this.writeDiskValue(cacheKey, buffer);
        return `data:image/png;base64,${buffer.toString('base64')}`;
      },
      resolve: resolveRequest,
      reject: rejectRequest,
      promise,
    };
    this.inFlight.set(cacheKey, request);
    if (options.requestId) this.requestsById.set(options.requestId, request);
    this.pendingRequests.push(request);
    this.pumpQueue();
    return promise;
  }

  cancel(requestId: string): boolean {
    const request = this.requestsById.get(requestId);
    if (!request) {
      if (!this.preparingRequestIds.has(requestId)) return false;
      this.canceledPreparingRequestIds.add(requestId);
      return true;
    }
    this.requestsById.delete(requestId);
    request.requestIds.delete(requestId);
    if (request.started || request.hasAnonymousConsumer || request.requestIds.size > 0) {
      return false;
    }

    const pendingIndex = this.pendingRequests.indexOf(request);
    if (pendingIndex >= 0) this.pendingRequests.splice(pendingIndex, 1);
    this.inFlight.delete(request.cacheKey);
    request.reject(new LibraryThumbnailError(
      LibraryThumbnailFailureCode.RequestCanceled,
      'Thumbnail request was canceled',
    ));
    return true;
  }

  private getMemoryValue(cacheKey: string): string | undefined {
    const value = this.memoryCache.get(cacheKey);
    if (!value) return undefined;
    this.memoryCache.delete(cacheKey);
    this.memoryCache.set(cacheKey, value);
    return value;
  }

  private setMemoryValue(cacheKey: string, value: string): void {
    this.memoryCache.delete(cacheKey);
    this.memoryCache.set(cacheKey, value);
    while (this.memoryCache.size > this.maxMemoryEntries) {
      const oldestKey = this.memoryCache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      this.memoryCache.delete(oldestKey);
    }
  }

  private getDiskPath(cacheKey: string): string | undefined {
    if (!this.getCacheDirectory) return undefined;
    const digest = crypto.createHash('sha256').update(cacheKey).digest('hex');
    return path.join(this.getCacheDirectory(), `${digest}.png`);
  }

  private async readDiskValue(cacheKey: string): Promise<string | undefined> {
    const cachePath = this.getDiskPath(cacheKey);
    if (!cachePath) return undefined;
    try {
      const buffer = await fs.promises.readFile(cachePath);
if (!isValidPngBuffer(buffer) || this.isBlankBuffer(buffer)) {
        // A concurrently removed invalid entry (or a blank fill cached by an
        // older build) needs no further handling beyond triggering a regen.
        await fs.promises.unlink(cachePath).catch((): void => {
        });
        return undefined;
      }
      void fs.promises.utimes(cachePath, new Date(), new Date()).catch((): void => {
        // Cache recency is best-effort.
      });
      return `data:image/png;base64,${buffer.toString('base64')}`;
    } catch {
      return undefined;
    }
  }

  private async writeDiskValue(cacheKey: string, buffer: Buffer): Promise<void> {
    const cachePath = this.getDiskPath(cacheKey);
    if (!cachePath) return;
    const temporaryPath = `${cachePath}.${process.pid}.${this.nextTemporaryFileId++}.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.promises.writeFile(temporaryPath, buffer, { flag: 'wx' });
      await fs.promises.rename(temporaryPath, cachePath);
      this.scheduleDiskPrune();
    } catch {
      void fs.promises.unlink(temporaryPath).catch((): void => {
        // Temporary files are best-effort cache state.
      });
      // A cache write failure must not prevent the thumbnail from being displayed.
    }
  }

  private scheduleDiskPrune(): void {
    if (this.diskPrunePromise || !this.getCacheDirectory) return;
    this.diskPrunePromise = this.pruneDiskCache()
      .catch((): void => {
        // Cache cleanup is best-effort.
      })
      .finally((): void => {
        this.diskPrunePromise = undefined;
      });
  }

  private async pruneDiskCache(): Promise<void> {
    const cacheDirectory = this.getCacheDirectory?.();
    if (!cacheDirectory) return;
    const entries = await fs.promises.readdir(cacheDirectory, { withFileTypes: true });
    const cacheFiles = entries.filter(entry => entry.isFile() && entry.name.endsWith('.png'));
    if (cacheFiles.length <= this.maxDiskEntries) return;

    const filesWithStats = await Promise.all(cacheFiles.map(async entry => {
      const filePath = path.join(cacheDirectory, entry.name);
      const stat = await fs.promises.stat(filePath);
      return { filePath, lastUsedAt: stat.mtimeMs };
    }));
    filesWithStats.sort((left, right) => left.lastUsedAt - right.lastUsedAt);
    const deleteCount = filesWithStats.length - this.maxDiskEntries;
    await Promise.all(filesWithStats.slice(0, deleteCount).map(({ filePath }) => (
      fs.promises.unlink(filePath).catch((): void => {
        // A concurrently removed cache entry needs no further handling.
      })
    )));
  }

  private pumpQueue(): void {
    while (this.activeCount < this.maxConcurrency && this.pendingRequests.length > 0) {
      this.pendingRequests.sort((left, right) => (
        left.priority - right.priority || left.sequence - right.sequence
      ));
      const request = this.pendingRequests.shift();
      if (!request) return;
      request.started = true;
      this.activeCount += 1;
      void request.run().then(dataUrl => {
        this.setMemoryValue(request.cacheKey, dataUrl);
        request.resolve(dataUrl);
      }).catch(error => {
        request.reject(error);
      }).finally(() => {
        this.activeCount -= 1;
        this.inFlight.delete(request.cacheKey);
        for (const requestId of request.requestIds) this.requestsById.delete(requestId);
        this.pumpQueue();
      });
    }
  }
}
