/**
 * 【Demo】进化工坊「看板」—— 原型「自进化-看板」（图 10）。
 *
 * 需求 3.3.1：使用它 → 提示「进化成功」；调整它 → 弹可编辑框；跳过 → 无提示。
 * 场景一（提案未审时用户已手改 skill）：点「使用它」时先做一致性检测，一致则提示
 * 「当前技能已完成更新，无需重复进化」并把提案归档到「已过时」。
 */
import React from 'react';

import type { Proposal } from './mockProposals';

interface ProposalBoardProps {
  pendingProposals: Proposal[];
  currentIndex: number;
  onIndexChange: (index: number) => void;
  onUse: (proposal: Proposal) => void;
  onAdjust: (proposal: Proposal) => void;
  onSkip: (proposal: Proposal) => void;
  onViewAll: () => void;
}

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const formatToday = (): string => {
  const now = new Date();
  return `${WEEKDAYS[now.getDay()]} · ${now.getMonth() + 1}月${now.getDate()}日`;
};

const ProposalBoard: React.FC<ProposalBoardProps> = ({
  pendingProposals,
  currentIndex,
  onIndexChange,
  onUse,
  onAdjust,
  onSkip,
  onViewAll,
}) => {
  const total = pendingProposals.length;
  const safeIndex = total === 0 ? 0 : Math.min(currentIndex, total - 1);
  const current = total === 0 ? null : pendingProposals[safeIndex];
  const next = total > 1 ? pendingProposals[(safeIndex + 1) % total] : null;
  const remainingAfterCurrent = total - 1;

  return (
    <div className="flex h-full flex-col overflow-y-auto px-8 py-6">
      <div className="text-center text-[13px] text-secondary">{formatToday()}</div>

      {!current ? (
        <div className="mt-10 flex flex-col items-center justify-center">
          <div className="text-lg font-semibold text-foreground">暂无待处理提案</div>
          <div className="mt-2 text-[13px] text-secondary">
            开启自主进化后，系统会按进化周期扫描历史会话并生成提案。
          </div>
          <button
            type="button"
            onClick={onViewAll}
            className="mt-5 text-[13px] font-medium"
            style={{ color: 'var(--lobster-primary-hover)' }}
          >
            查看所有提案 →
          </button>
        </div>
      ) : (
        <>
          <h2 className="mt-2 text-center text-2xl font-bold text-foreground">{total} 个提案等待中</h2>

          <div className="mt-3 flex items-center justify-center gap-3">
            <span className="text-xs text-secondary">
              第 {safeIndex + 1} 个，共 {total} 个
            </span>
            <div className="flex items-center gap-1.5">
              {pendingProposals.map((p, idx) => (
                <button
                  key={p.id}
                  type="button"
                  aria-label={`第 ${idx + 1} 个提案`}
                  onClick={() => onIndexChange(idx)}
                  className="h-1.5 w-1.5 rounded-full transition-colors"
                  style={{ backgroundColor: idx === safeIndex ? 'var(--lobster-primary-hover)' : '#D9D9D9' }}
                />
              ))}
            </div>
          </div>

          {/* 当前提案大卡片 */}
          <div className="mx-auto mt-6 w-full max-w-3xl rounded-2xl border border-border bg-surface p-7 shadow-sm">
            <div className="flex items-center gap-2 text-xs font-medium" style={{ color: '#FF9719' }}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: '#FF9719' }} />
              等待中 · {current.age}
            </div>

            <h3 className="mt-2 break-words text-2xl font-semibold text-foreground">{current.title}</h3>
            <p className="mt-2 text-[13px] leading-[20px] text-secondary">{current.summary}</p>

            <div className="mt-4 flex items-center gap-2 text-xs text-secondary">
              <span
                className="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                style={{ backgroundColor: 'var(--lobster-primary-hover)' }}
              >
                {current.author.slice(0, 1)}
              </span>
              <span className="font-medium text-foreground">起草者 {current.author}</span>
              <span>· {current.age}</span>
              {current.version > 1 && <span>· v{current.version}</span>}
            </div>

            <div className="my-6 border-t border-border" />

            <div className="flex flex-wrap items-stretch justify-end gap-3">
              <button
                type="button"
                onClick={() => onUse(current)}
                className="flex min-w-[118px] flex-col items-center justify-center rounded-xl px-4 py-2.5 text-white transition-colors"
                style={{ backgroundColor: 'var(--lobster-primary-hover)' }}
              >
                <span className="text-sm font-semibold">使用它</span>
                <span className="mt-0.5 text-[11px] opacity-80">添加至我的 Skills</span>
              </button>
              <button
                type="button"
                onClick={() => onAdjust(current)}
                className="flex min-w-[140px] flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-2.5 text-foreground transition-colors hover:bg-surface-raised"
              >
                <span className="text-sm font-semibold">调整它</span>
                <span className="mt-0.5 text-[11px] text-secondary">请求 agent 更改内容</span>
              </button>
              <button
                type="button"
                onClick={() => onSkip(current)}
                className="flex min-w-[100px] flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-2.5 text-foreground transition-colors hover:bg-surface-raised"
              >
                <span className="text-sm font-semibold">跳过</span>
                <span className="mt-0.5 text-[11px] text-secondary">不适合我</span>
              </button>
            </div>
          </div>

          {/* 接下来 */}
          <div className="mx-auto mt-8 w-full max-w-3xl">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-secondary">
                {next ? `接下来 · 还有 ${remainingAfterCurrent} 个等待中` : '接下来 · 暂无其他等待中提案'}
              </span>
              <button
                type="button"
                onClick={onViewAll}
                className="text-[13px] font-medium"
                style={{ color: 'var(--lobster-primary-hover)' }}
              >
                查看所有提案 →
              </button>
            </div>

            {next && (
              <button
                type="button"
                onClick={() => onIndexChange((safeIndex + 1) % total)}
                className="mt-3 block w-[220px] rounded-xl border border-border bg-surface px-4 py-3 text-left transition-colors hover:bg-surface-raised"
              >
                <div className="truncate text-sm font-medium text-foreground">{next.title}</div>
                <div className="mt-1 line-clamp-2 text-xs text-secondary">{next.summary}</div>
                <div className="mt-2 text-xs text-muted">{next.age}</div>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default ProposalBoard;