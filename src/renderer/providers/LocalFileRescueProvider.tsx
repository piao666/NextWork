import React, { createContext, useContext, useMemo } from 'react';

import {
  createLocalFileRescueResolver,
  type LocalFileRescueResolver,
} from '../services/artifactPathRescue';

/**
 * 「点开链接失败后，按同名文件救回真实路径」的兜底通道。
 *
 * 为什么走 context 而不是逐层传 prop：会渲染本地文件链接的地方不止会话正文 ——
 * 过程评论、系统消息、产物面板里的 Markdown、定时任务运行详情、题外话浮层都各自
 * 调 `<MarkdownContent>`，逐层加参数等于每加一个渲染入口就漏一处。默认 null =
 * 不兜底，行为与改动前完全一致。
 *
 * 现场与判据见 `artifactPathRescue.ts` 顶部注释（2026-11-04 会话 0969db78）。
 */
const LocalFileRescueContext = createContext<LocalFileRescueResolver | null>(null);

export const LocalFileRescueProvider: React.FC<{
  resolver: LocalFileRescueResolver | null;
  children: React.ReactNode;
}> = ({ resolver, children }) => (
  <LocalFileRescueContext.Provider value={resolver}>{children}</LocalFileRescueContext.Provider>
);

/** 没有 Provider 时返回 null —— 调用方据此完全跳过兜底。 */
export function useLocalFileRescue(): LocalFileRescueResolver | null {
  return useContext(LocalFileRescueContext);
}

/**
 * 建 resolver 的便捷 hook：源路径数组不变时复用同一个索引（每次渲染重建索引会在
 * 会话滚动时白跑一遍全量路径归一化）。
 *
 * 依赖刻意用 `paths` 本身：调用方必须用 useMemo/常量持有这个数组，否则每次渲染都是
 * 新引用、索引每帧重建。这对一个几十条路径的会话不算贵，但没必要。
 */
export function useLocalFileRescueResolver(
  paths: string[] | null | undefined,
): LocalFileRescueResolver | null {
  return useMemo(
    () => (paths && paths.length > 0 ? createLocalFileRescueResolver(paths) : null),
    [paths],
  );
}
