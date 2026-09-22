import React, { useEffect, useMemo, useState } from 'react';

import { i18nService } from '../../services/i18n';
import type { OpenClawEngineStatus } from '../../types/cowork';

/**
 * 引擎冷启动期间的整屏等待页（首页形态）。
 *
 * 与对话流里的 EnginePreparingPanel 分工不同：那个是用户已经发出消息、这一轮正排在
 * ensureOpenClawRunningForCowork 上等引擎时的小卡片；这里是**还没有会话**的首页在
 * phase=starting 时的整屏形态 —— 冷启动实测 20～40 秒，此前右侧是一块能打字却发不出去
 * 的空首页，用户容易当成卡死。引擎跑起来后本组件随 phase 一起消失，不需要额外的收尾。
 *
 * 进度取值：主进程只在解压/下载运行时有真实 progressPercent，其余启动阶段给的是固定
 * 的 10/100。所以真实值优先、缺失时用时间曲线兜底，两者取大 —— 保证数字单调不回退，
 * 又不会在真实进度追上之前抢先冲到 100 让人以为"明明说好了却没进去"。
 */

/** 模拟曲线的时间常数：约 11 秒走完 63%、20 秒到 ~84%，之后一直往天花板上蹭。 */
const SIMULATED_TAU_MS = 11000;
/** 模拟曲线的天花板：留最后一截给真实进度，避免卡在 100% 而引擎还没起来。 */
const SIMULATED_CEILING = 95;
/** 进度重算间隔：250ms 够顺，又不必每帧 re-render。 */
const PROGRESS_TICK_MS = 250;

interface EnginePreparingSplashProps {
  status: OpenClawEngineStatus | null;
}

const EnginePreparingSplash: React.FC<EnginePreparingSplashProps> = ({ status }) => {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, PROGRESS_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const reportedPercent = status?.progressPercent;

  const progress = useMemo(() => {
    const simulated = SIMULATED_CEILING * (1 - Math.exp(-elapsedMs / SIMULATED_TAU_MS));
    const reported =
      typeof reportedPercent === 'number' && Number.isFinite(reportedPercent)
        ? Math.min(100, Math.max(0, reportedPercent))
        : 0;
    return Math.round(Math.min(100, Math.max(simulated, reported)));
  }, [elapsedMs, reportedPercent]);

  return (
    <div
      data-cowork-engine-preparing-splash="true"
      className="engine-preparing-splash-copy relative -top-12 z-10 flex flex-1 min-h-0 flex-col items-center justify-center px-4 animate-fade-in motion-reduce:animate-none"
    >
      {/* -top-12：整组内容按设计稿在居中基础上再往上偏 48px。用 relative 偏移而非 margin ——
          flex-1 的占位不动，只挪视觉位置。
          文案整组走 gap-4（16px），进度条块自己 mt-6（24px）；分两层是为了不让父级 gap
          和 margin 叠加到一块儿 —— 两段间距由设计稿分别指定。 */}
      <div className="flex flex-col items-center gap-4">
        <img
          src="welcome/people.webp"
          alt=""
          aria-hidden="true"
          draggable={false}
          className="h-[166.25px] w-[140px] shrink-0 select-none object-contain"
        />
        <h2 className="text-[24px] font-medium leading-8 text-[#181818] dark:text-foreground">
          {i18nService.t('enginePreparingSplashTitle')}
        </h2>
        <p className="text-[16px] font-normal leading-[18px] text-[#6B6B6B] dark:text-secondary">
          {i18nService.t('enginePreparingSplashSubtitle')}
        </p>
      </div>
      <div
        className="mt-6 flex w-[320px] max-w-full flex-col gap-4"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
        aria-label={i18nService.t('enginePreparingSplashTitle')}
      >
        <div className="h-[5px] w-full overflow-hidden rounded-[20px] bg-[#D8D8D8] dark:bg-white/15">
          <div
            className="h-full rounded-[20px] bg-gradient-to-l from-[#5e29fb] to-[#294afb] transition-[width] duration-300 ease-out"
            style={{ width: `${progress}%` }}
          />
        </div>
        <div className="text-center text-[16px] font-medium leading-[18px] text-[#181818] dark:text-foreground">
          {progress}%
        </div>
      </div>
    </div>
  );
};

export default EnginePreparingSplash;