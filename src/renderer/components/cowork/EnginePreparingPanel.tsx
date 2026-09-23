import React, { useEffect, useMemo, useState } from 'react';

import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import type { OpenClawEngineStatus } from '../../types/cowork';

/**
 * 引擎启动窗口期的等待面板 —— 挂在对话流里，用户刚发出的那条消息仍然显示在上方。
 *
 * 2026-09-23 调整：整屏等待页（EnginePreparingSplash）退场，首启首页在引擎 starting 的
 * 20～40 秒里完全静默，等待只在用户真正发出消息、这一轮排在 ensureOpenClawRunningForCowork
 * 上时才出现。视觉直接沿用原来那版设计稿的首页等待页（插图 + 标题 + 副标题 + 进度条），
 * 所以这里保留 .engine-preparing-copy 的字体栈；小贴士轮播是对话流这一侧独有的补充。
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

const TIP_KEYS = [
  'engineStartingTip1',
  'engineStartingTip2',
  'engineStartingTip3',
  'engineStartingTip4',
  'engineStartingTip5',
  'engineStartingTip6',
];

/** 小贴士轮播间隔：够读完一条，又不会让人等下一轮。 */
const TIP_ROTATE_MS = 6000;

const EnginePreparingPanel: React.FC = () => {
  const [tipIndex, setTipIndex] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  // 面板自带引擎状态订阅，不必从 CoworkView 一层层透传下来（与 EngineFailureOverlay 同款）。
  const [status, setStatus] = useState<OpenClawEngineStatus | null>(
    () => coworkService.getOpenClawEngineStatusSnapshot()
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTipIndex(current => (current + 1) % TIP_KEYS.length);
    }, TIP_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, PROGRESS_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    coworkService.getOpenClawEngineStatus()
      .then((nextStatus) => {
        if (nextStatus) setStatus(nextStatus);
      })
      .catch(() => { /* keep last known status */ });

    return coworkService.onOpenClawEngineStatus((nextStatus) => {
      setStatus(nextStatus);
    });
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
      data-cowork-engine-preparing="true"
      className="engine-preparing-copy flex w-full max-w-md flex-col items-center gap-4 rounded-lg border border-border bg-surface-raised/50 px-4 py-4 animate-fade-in motion-reduce:animate-none"
    >
      <img
        src="welcome/people.webp"
        alt=""
        aria-hidden="true"
        draggable={false}
        className="h-[166.25px] w-[140px] shrink-0 select-none object-contain"
      />
      <div className="flex flex-col items-center gap-4">
        <h2 className="text-[24px] font-medium leading-8 text-[#181818] dark:text-foreground">
          {i18nService.t('enginePreparingSplashTitle')}
        </h2>
        <p className="text-center text-[16px] font-normal leading-[18px] text-[#6B6B6B] dark:text-secondary">
          {i18nService.t('enginePreparingSplashSubtitle')}
        </p>
      </div>
      <div
        className="flex w-[320px] max-w-full flex-col gap-4"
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
      <div className="flex items-start gap-1.5 text-xs leading-relaxed text-secondary">
        <span className="shrink-0 opacity-70">{i18nService.t('engineStartingTipLabel')}</span>
        <span>{i18nService.t(TIP_KEYS[tipIndex])}</span>
      </div>
    </div>
  );
};

export default EnginePreparingPanel;