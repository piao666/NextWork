export const ArtifactPreviewIpc = {
  CreateSession: 'artifact:createPreviewSession',
  CreateOfficeSession: 'artifact:createOfficePreviewSession',
  DestroySession: 'artifact:destroyPreviewSession',
  ClearBrowserCookies: 'artifact:browser:clearCookies',
  ClearBrowserCache: 'artifact:browser:clearCache',
  SaveBrowserAnnotationAsset: 'artifact:browserAnnotation:asset:save',
  ReadBrowserAnnotationAsset: 'artifact:browserAnnotation:asset:read',
  DeleteBrowserAnnotationAsset: 'artifact:browserAnnotation:asset:delete',
  DeleteBrowserAnnotationBatchAssets: 'artifact:browserAnnotation:asset:deleteBatch',
} as const;

export type ArtifactPreviewIpc = typeof ArtifactPreviewIpc[keyof typeof ArtifactPreviewIpc];

export const ArtifactPreviewProtocol = {
  LocalFile: 'localfile',
} as const;

/**
 * `localfile` 注册成了 standard scheme（见 main.ts 的 registerSchemesAsPrivileged），
 * 而 standard scheme 的 URL **必须有 host**：`localfile:///C:/x`（三个斜杠、空 host）
 * 在渲染进程里 new URL()/fetch()/<video src> 全部报 `Invalid URL`，请求根本到不了
 * 协议 handler；Node 侧（单测、主进程解析）却照常放行，于是单测全绿、真机黑屏。
 * 所有 URL 一律拼成 `localfile://local/<encoded path>`，主进程解析时剥掉这个 host。
 */
export const ArtifactLocalFileHost = {
  Placeholder: 'local',
  Aliases: ['local', 'localhost'],
} as const;

export type ArtifactPreviewProtocol = typeof ArtifactPreviewProtocol[keyof typeof ArtifactPreviewProtocol];

export const ArtifactBrowserPartition = {
  Default: 'persist:lobster-artifact-browser',
} as const;

export type ArtifactBrowserPartition = typeof ArtifactBrowserPartition[keyof typeof ArtifactBrowserPartition];
