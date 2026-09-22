import React, { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';

/**
 * 引擎启动窗口期的等待占位。
 *
 * 引擎冷启动实测 20～40 秒，此前这段等待只有三个跳动的圆点 —— 用户容易当成卡死
 * （2026-09-15 反馈）。0915 领导要求：等待期间给出"环境准备中"页面，不要只转圈。
 *
 * 当前是按已备好的文案做的**占位实现**，UI 出图后替换视觉即可，内容结构不用动。
 * 挂在 showTypingIndicator 的位置，所以用户刚发出的那条消息仍然显示在上方。
 */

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

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTipIndex(current => (current + 1) % TIP_KEYS.length);
    }, TIP_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div
      data-cowork-engine-preparing="true"
      className="flex max-w-md flex-col gap-2.5 rounded-lg border border-border bg-surface-raised/50 px-4 py-3.5"
    >
      <div className="flex items-center gap-2.5">
        <svg
          className="h-4 w-4 shrink-0 animate-spin text-primary"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
        </svg>
        {/* 等待中的标题走扫光，和对话流里的「思考中／执行中」同一套语言。 */}
        <span className="shimmer-text text-sm font-medium">
          {i18nService.t('engineStartingTitle')}
        </span>
      </div>
      <p className="text-xs leading-relaxed text-secondary">
        {i18nService.t('engineStartingSlowHint')}
      </p>
      <div className="flex items-start gap-1.5 text-xs leading-relaxed text-secondary">
        <span className="shrink-0 opacity-70">{i18nService.t('engineStartingTipLabel')}</span>
        <span>{i18nService.t(TIP_KEYS[tipIndex])}</span>
      </div>
    </div>
  );
};

export default EnginePreparingPanel;