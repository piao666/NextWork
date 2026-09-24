import React, { createContext, useCallback, useContext, useMemo } from 'react';

import {
  beginPreviewDiagnostics,
  reportPreviewDiag,
  type PreviewDiagLevel,
} from './previewDiagnostics';

export interface PreviewDiagnosticsApi {
  /** 当前诊断桶的 key；没有诊断上下文时为空串 */
  key: string;
  report: (stage: string, level: PreviewDiagLevel, detail?: Record<string, unknown>) => void;
}

/** 没有 Provider 时的空实现：渲染器可以在任何入口复用，不必关心是否开了诊断 */
const NOOP_API: PreviewDiagnosticsApi = { key: '', report: () => {} };

const PreviewDiagnosticsContext = createContext<PreviewDiagnosticsApi | null>(null);

interface PreviewDiagnosticsProviderProps {
  diagKey: string;
  label: string;
  children: React.ReactNode;
}

export const PreviewDiagnosticsProvider: React.FC<PreviewDiagnosticsProviderProps> = ({
  diagKey,
  label,
  children,
}) => {
  // 在渲染期就把桶建起来：子渲染器（ArtifactRenderer 等）的埋点有的发生在渲染阶段、
  // 有的在 effect 里，而 React 的 effect 是子先父后 —— 放进 useEffect 会丢掉子组件
  // 渲染阶段的那批记录。
  const key = useMemo(() => beginPreviewDiagnostics(diagKey, label), [diagKey, label]);

  const report = useCallback<PreviewDiagnosticsApi['report']>(
    (stage, level, detail) => reportPreviewDiag(key, stage, level, detail),
    [key],
  );

  const value = useMemo<PreviewDiagnosticsApi>(() => ({ key, report }), [key, report]);

  return (
    <PreviewDiagnosticsContext.Provider value={value}>
      {children}
    </PreviewDiagnosticsContext.Provider>
  );
};

export function usePreviewDiagnostics(): PreviewDiagnosticsApi {
  return useContext(PreviewDiagnosticsContext) ?? NOOP_API;
}