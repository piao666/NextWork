/**
 * 进化工坊的**调试条**（2026-10-31 需求方要求，一次性功能，将来整块删除）。
 *
 * 需求方原话：
 *   「我们要添加一个功能，测试查看用的时间，上次关闭的时间，扫描的时间。……3，5，10 分钟的
 *    测试扫描时间，用来测长时间技能开启关闭的功能。这些调试功能都是测试里面的，
 *    要能直接看到这块的参数数据懂么？」
 *   「普通用户要能看到，这个反正是调试测试功能，回头咱还会删除的懂么？」
 *   「转成时分秒，懂么？毫秒不太好看」
 *
 * ⇒ 三条硬口径，改这个文件前先读一遍：
 *   ① **不加任何环境 / testMode / 开发者开关的门槛**，普通用户直接可见。
 *      （先前的「跟随 testMode」被明确推翻，别再加回来。）
 *   ② **必须直接看到参数值**，不能藏进折叠区、不能只显示「已扫描」这种加工结论。
 *   ③ **时间一律时分秒**：不出现毫秒、不出现 ISO 串里的 `T`/`Z`。
 *      「1 分钟」这种**周期**照旧按分钟/天说话，只有**时刻**和**距今时长**走时分秒。
 *
 * 删除方式：删掉本文件 + `WorkshopView.tsx` 里那一处 `<WorkshopDebugPanel … />` 与 import，
 * 另外把 `src/shared/skills/workshop.ts` 的 `SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS`
 * 从周期下拉里摘掉即可（引擎侧的「允许小数天」是独立改动，删调试条时**不需要**回滚）。
 *
 * ⚠️ 自己持有 1s tick：距今时长要实时走，但又不能每秒重渲染整个 WorkshopView
 *    （那个组件很大）。所以计时器只在这个小壳里。
 */
import React, { useEffect, useState } from 'react';

import { formatScanIntervalDays } from '../../../shared/skills/workshop';

interface WorkshopDebugPanelProps {
  /** 当前扫描周期（天）。分钟档是 1/1440 这种小数。 */
  scanIntervalDays: number;
  /** 自主进化开关的当前值（界面的乐观值，可能比引擎早一步）。 */
  autonomousEnabled: boolean;
  /** 上一次把开关拨到「关」的时刻（ISO，从未关过 = 空串）。 */
  lastDisabledAt: string;
  /** 引擎回报的上一次扫描时刻（ISO，可能为空）。 */
  lastScanAt?: string;
  /** 引擎侧的累计「扫过至少一次」标记。`lastScanAt` 缺失时用它区分「没扫过」和「没取到」。 */
  hasScanned: boolean;
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * ISO 时刻 → `2026-10-31 14:23:05`。
 *
 * **不出现毫秒**（需求方：「毫秒不太好看」）。日期一并给出：扫描周期最大 30 天，
 * 只写 `14:23:05` 的话「昨天扫的」和「十天前扫的」看起来一样。
 * 解析失败统一回 `—`，别把 `Invalid Date` 摊到界面上。
 */
const formatClockTime = (iso: string | undefined): string => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return '—';
  const at = new Date(ms);
  return (
    `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ` +
    `${pad2(at.getHours())}:${pad2(at.getMinutes())}:${pad2(at.getSeconds())}`
  );
};

/**
 * 距今时长 → `1时02分03秒` / `2分03秒` / `3秒`。
 *
 * 同样避开毫秒，且**不显示「刚刚」这种人话**：调试面板要的是能对账的数值，
 * 「刚刚」在跨过 1 秒的时候会让人怀疑计时没走。
 */
const formatElapsed = (iso: string | undefined, nowMs: number): string => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return '';
  const totalSeconds = Math.max(0, Math.floor((nowMs - ms) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}时${pad2(minutes)}分${pad2(seconds)}秒`;
  if (minutes > 0) return `${minutes}分${pad2(seconds)}秒`;
  return `${seconds}秒`;
};

/**
 * 扫描周期 → 界面文案。**离谱值也要显示出来**（调试条的意义就在这里）：
 * 引擎 schema 是 0-30，界面档位只有 1/3/7 天 + 1/5/10 分钟，
 * 若库里出现别的值也如实打印，不做「就近匹配档位」的粉饰。
 * 换算口径与顶栏那个下拉按钮同源（`formatScanIntervalDays`），别各写一份。
 */
const formatScanInterval = formatScanIntervalDays;

/** 值的原始形态（天）。分钟档要给到 4 位有效小数，否则 0.0020833 会被截成 0.0021。 */
const formatRawDays = (days: number): string => {
  if (!Number.isFinite(days)) return '—';
  if (days === 0) return '0';
  if (Number.isInteger(days)) return String(days);
  return days.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
};

const LABEL_CLASS = 'text-[11px] leading-[18px] text-[#868686]';
const VALUE_CLASS = 'text-[11px] font-medium leading-[18px] text-foreground';
const ITEM_CLASS = 'flex shrink-0 items-baseline gap-1.5';

const WorkshopDebugPanel: React.FC<WorkshopDebugPanelProps> = ({
  scanIntervalDays,
  autonomousEnabled,
  lastDisabledAt,
  lastScanAt,
  hasScanned,
}) => {
  // 距今时长每秒走一格。只驱动这个组件，不动 WorkshopView。
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const disabledElapsed = formatElapsed(lastDisabledAt, nowMs);
  const scanElapsed = formatElapsed(lastScanAt, nowMs);
  // 「没扫过」和「这次没取到」要说清楚，否则「上次扫描 —」看着像坏掉了。
  const lastScanText = lastScanAt
    ? `${formatClockTime(lastScanAt)}（${scanElapsed}前）`
    : hasScanned
      ? '时间未取到'
      : '尚未扫描';

  return (
    <div
      // 不挂任何权限/环境判断：普通用户可见（需求方明确口径，见文件头 ①）。
      // `data-*` 给真机验证留个抓手，用 CDP 取参数比截图抠像素准。
      data-workshop-debug-bar="true"
      className="mx-6 mb-2 mt-0 flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 rounded-lg bg-surface-raised px-3 py-1.5"
    >
      <span className="text-[11px] font-medium leading-[18px] text-[#868686]">调试</span>
      <span className={ITEM_CLASS} data-debug-key="interval">
        <span className={LABEL_CLASS}>扫描周期</span>
        <span className={VALUE_CLASS}>{formatScanInterval(scanIntervalDays)}</span>
        {/* 原始参数值：分钟档存的是小数天，界面上只写「1分钟」看不出写进库的是什么，
            排查「分钟档到底下发没下发」时这串才是证据。 */}
        <span className={LABEL_CLASS}>({formatRawDays(scanIntervalDays)} 天)</span>
      </span>
      <span className={ITEM_CLASS} data-debug-key="autonomous">
        <span className={LABEL_CLASS}>自主进化</span>
        <span className={VALUE_CLASS}>{autonomousEnabled ? '开' : '关'}</span>
      </span>
      <span className={ITEM_CLASS} data-debug-key="last-disabled">
        <span className={LABEL_CLASS}>上次关闭</span>
        <span className={VALUE_CLASS}>
          {lastDisabledAt
            ? `${formatClockTime(lastDisabledAt)}（${disabledElapsed}前）`
            : '从未关闭'}
        </span>
      </span>
      <span className={ITEM_CLASS} data-debug-key="last-scan">
        <span className={LABEL_CLASS}>上次扫描</span>
        <span className={VALUE_CLASS}>{lastScanText}</span>
      </span>
    </div>
  );
};

export default WorkshopDebugPanel;
