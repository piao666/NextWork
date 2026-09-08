import React, { useEffect, useRef, useState } from 'react';

import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import type { OpenClawEngineStatus } from '../../types/cowork';

const TIP_KEYS = [
  'engineStartingTip1',
  'engineStartingTip2',
  'engineStartingTip3',
  'engineStartingTip4',
  'engineStartingTip5',
  'engineStartingTip6',
] as const;

const TIP_ROTATE_MS = 5000;
const SLOW_HINT_AFTER_MS = 15000;
const SPLASH_TIP_INDEX_STORAGE_KEY = 'lobster-splash-tip-index';

const readInitialTipIndex = (): number => {
  try {
    const raw = sessionStorage.getItem(SPLASH_TIP_INDEX_STORAGE_KEY);
    const parsed = raw === null ? Number.NaN : Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed < TIP_KEYS.length) {
      return parsed;
    }
  } catch {}
  return 0;
};

let persistedTipIndex: number | null = null;
// 跨挂载持久（模块级，与 overlayWasVisible 同策略）…
// 跨挂载持久（模块级，与 overlayWasVisible 同策略）：浮层在 100% → 关屏 → 热重启/
// 重挂载时若用组件级 useRef，peak / hasSeenRunning 会被清零，100% → 12% → 10% 的倒退
// 就会复现。模块级只在整页刷新（重新冷启动）时重置。
let overlayPeakProgress = 0;
let overlayHasSeenRunning = false;

const resolveEngineStatusText = (status: OpenClawEngineStatus): string => {
  switch (status.phase) {
    case 'not_installed':
      return i18nService.t('coworkOpenClawNotInstalledNotice');
    case 'installing':
      return i18nService.t('coworkOpenClawInstalling');
    case 'ready':
      return i18nService.t('coworkOpenClawReadyNotice');
    case 'starting':
      return i18nService.t('coworkOpenClawStarting');
    case 'error':
      return i18nService.t('coworkOpenClawError');
    case 'running':
    default:
      return i18nService.t('coworkOpenClawRunning');
  }
};

interface EngineStartupOverlayProps {
  bootstrapping?: boolean;
}

// Startup load timing (diagnostic): report the full splash→engine-running window
// against the anchor set in index.html, plus the per-phase marks recorded by
// App.initializeApp(). KEEP — cheap one-line console log; useful to catch load
// regressions on later startup changes.
const reportStartupTiming = (): void => {
  try {
    const tStart = (window as { __startupStartTs?: number }).__startupStartTs ?? 0;
    const tRunning = Date.now();
    const tShell = (window as { __shellReadyTs?: number }).__shellReadyTs ?? 0;
    console.log(
      `[StartupTiming] total(splash→running)=${tRunning - tStart}ms` +
      `${tShell > 0 ? `, splash→shell=${tShell - tStart}ms` : ''}` +
      `${tShell > 0 ? `, shell→running=${tRunning - tShell}ms` : ', shell→running=(shell-ready mark not yet set)'}`,
    );
  } catch {
    /* log best-effort only */
  }
};

const EngineStartupOverlay: React.FC<EngineStartupOverlayProps> = ({
  bootstrapping = false,
}) => {
  const [status, setStatus] = useState<OpenClawEngineStatus | null>(
    () => coworkService.getOpenClawEngineStatusSnapshot(),
  );
  const [tipIndex, setTipIndex] = useState(() => {
    if (persistedTipIndex === null) {
      persistedTipIndex = readInitialTipIndex();
    }
    return persistedTipIndex;
  });
  const [showSlowHint, setShowSlowHint] = useState(false); // 15s fallback hint for slow/flaky boots
  const [closing, setClosing] = useState(false); // keep the 100% bar visible for ~2 frames before unmount (rAF, non-blocking)
  const hasRotatedTipRef = useRef(false);
  const doneRafRef = useRef<number[]>([]);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 已见 running / 历史峰值：模块级持久（见文件顶部声明），冷启动照常弹 splash，
  // 热重启/重挂载不弹、进度条不倒退。
  // Mirror of `status` for the Direction-A poll closure (which must not capture a
  // stale value across re-renders).
  const statusRef = useRef<typeof status>(null);
  statusRef.current = status;

  // 统一收口所有状态来源（初始快照 / Direction-A 轮询 / live 事件）。只有 live 事件
  // 处理 running 会导致：滑屏/重挂载时快照给出 running 却不会触发关闭，随后热重启的
  // starting 又被当成冷启动重新弹 splash（100% → 12% → 10% → 关闭的根因）。
  const handleEngineStatus = (s: OpenClawEngineStatus | null) => {
    if (!s) return;
    if (s.phase === 'running') {
      // 标记已见过 running：后续热重启不再弹全屏 splash。
      overlayHasSeenRunning = true;
      overlayPeakProgress = 100;
      // Engine ready → force the bar to 100% (strong render) and close in the
      // same commit.
      reportStartupTiming();
      setStatus({ ...s, progressPercent: 100 });
      setClosing(true);
      // two rAF ticks ≈ one paint → let the 100% frame land, then drop it.
      for (let i = 0; i < 2; i++) {
        doneRafRef.current.push(requestAnimationFrame(() => {
          doneRafRef.current.length = 0;
          setClosing(false);
        }));
      }
      // rAF 在窗口被遮挡/后台时会被浏览器冻结 —— 用户刚好在这期间瞥见 splash 会永远
      // 卡在 100%。timeout 兜底保证 closing 一定被清除；visibilitychange 兜底让用户
      // 点回窗口的瞬间就关闭（见下方监听）。
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        setClosing(false);
      }, 250);
      return;
    }
    if (typeof s.progressPercent === 'number' && s.progressPercent > overlayPeakProgress) {
      overlayPeakProgress = s.progressPercent;
    }
    setStatus(s);
  };

  useEffect(() => {
    coworkService
      .getOpenClawEngineStatus()
      .then(handleEngineStatus)
      .catch(() => {});

    // Direction-A: while we still have NO engine status (the CoworkView listener
    // only attaches after coworkService.init() → authService init, ~1.4s of
    // network wait), actively re-pull the snapshot so the splash stops sitting on
    // "加载中..." / 50% the moment the engine has any phase. The onProgress event
    // may be dropped if it fired before our listener attached, so polling the
    // snapshot is the reliable catch-up. Stop as soon as a status lands.
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const stopPoll = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
    pollTimer = setInterval(() => {
      if (statusRef.current) {
        stopPoll();
        return;
      }
      coworkService
        .getOpenClawEngineStatus()
        .then(s => {
          if (s) {
            handleEngineStatus(s);
            stopPoll();
          }
        })
        .catch(() => {});
    }, 400);

    // 引擎已 running、但 closing 卡住（rAF 被冻结）时，用户点回窗口的瞬间强制关闭。
    // 否则 100% splash 会一直遮住 app，直到 timeout 兜底（最多 250ms）才消失。
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && overlayHasSeenRunning) {
        if (closeTimerRef.current) {
          clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        doneRafRef.current.forEach(handle => cancelAnimationFrame(handle));
        doneRafRef.current.length = 0;
        setClosing(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const unsubscribe = coworkService.onOpenClawEngineStatus(s => {
      stopPoll();
      handleEngineStatus(s);
    });

    return () => {
      stopPoll();
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
      doneRafRef.current.forEach(handle => cancelAnimationFrame(handle));
      doneRafRef.current.length = 0;
    };
  }, []);

// Full-screen overlay only from the first frame (bootstrapping = main shell
  // not yet mounted, index.html static splash shows the same page). Once the
  // main UI has mounted we never cover it full-screen — engine startup progress
  // is surfaced as a non-blocking banner in the view instead.
  const visible = bootstrapping;

  // Slow-boot fallback: only surface the "1-2 minutes" hint after 15s, so fast
  // boots never flash it. Network fluctuation / first-run env prep is exactly
  // the case it's meant to reassure — so it stays hidden during normal boots.
  useEffect(() => {
    if (!visible) {
      setShowSlowHint(false);
      return;
    }

    const slowHintTimer = setTimeout(() => {
      setShowSlowHint(true);
    }, SLOW_HINT_AFTER_MS);

    return () => {
      clearTimeout(slowHintTimer);
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;

    const tipTimer = setInterval(() => {
      hasRotatedTipRef.current = true;
      setTipIndex(prev => {
        const next = (prev + 1) % TIP_KEYS.length;
        persistedTipIndex = next;
        return next;
      });
    }, TIP_ROTATE_MS);

    return () => {
      clearInterval(tipTimer);
    };
  }, [visible, tipIndex]);

  // displayPercent is ALWAYS deterministic once a real engine progress exists:
  // clamped to never go below the peak seen so far (module-level, survives
  // remounts). Before the first real value arrives we render the indeterminate
  // shimmer (index.html-style) instead of a fake baseline — a 50% placeholder
  // that later drops to the real 10% was exactly the "进度回退" artifact.
  const progressPercent =
    typeof status?.progressPercent === 'number'
      ? Math.max(0, Math.min(100, Math.round(status.progressPercent)))
      : null;
  const displayPercent = closing
    ? 100
    : progressPercent === null
      ? null
      : Math.max(progressPercent, overlayPeakProgress);

  // CRITICAL: when nothing is active, return null so the fixed inset-0
  // full-screen layer is NOT mounted at all. Historically this overlay kept
  // rendering its `fixed inset-0 z-[100]` container even when hidden, silently
  // blocking the whole app behind it. `visible` alone only toggled the
  // entrance animation, never unmounting the layer.
  if (!visible) {
    return null;
  }

  // Bootstrapping (app shell still initializing) is surfaced as a THIN
  // NON-BLOCKING strip at the very top instead of a full-screen curtain: the
  // conversation UI is already mounted beneath and stays visible+interactive
  // (pointer-events-none keeps the drag strip/title bar clickable). The static
  // pre-React splash in index.html still covers the very first paint until
  // React mounts — after that this strip is the only bootstrapping chrome.
  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex items-center gap-2 border-b border-border/60 bg-surface/90 px-4 py-1.5 backdrop-blur"
      role="status"
      style={{ height: 28 }}
    >
      <span className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden="true" />
      <span className="text-xs leading-none text-muted-foreground" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {status ? resolveEngineStatusText(status) : i18nService.t('loading')}
        {displayPercent !== null ? ` · ${displayPercent}%` : ''}
        {showSlowHint ? ` ${i18nService.t('engineStartingSlowHint')}` : ''}
      </span>
    </div>
  );
};

export default EngineStartupOverlay;
