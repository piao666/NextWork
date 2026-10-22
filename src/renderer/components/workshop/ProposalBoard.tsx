/**
 * 进化工坊「看板」—— 对应 openclaw 的 today 模式（原型「自进化-看板」）。
 *
 * 只看待处理提案，一次一张大卡片：使用它 / 调整它 / 跳过。
 * 「跳过」在需求里明确**不给提示**，所以这里只回调、不弹 toast。
 */
import React from 'react';

import type { SkillProposalInspectResult, SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import { formatAgeLabel } from './proposalView';

interface ProposalBoardProps {
  pendingProposals: SkillProposalManifestEntry[];
  currentIndex: number;
  onIndexChange: (index: number) => void;
  detail: SkillProposalInspectResult | null;
  detailLoading: boolean;
  busy: boolean;
  onUse: (entry: SkillProposalManifestEntry) => void;
  onAdjust: (entry: SkillProposalManifestEntry) => void;
  onSkip: (entry: SkillProposalManifestEntry) => void;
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
  detail,
  detailLoading,
  busy,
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

  // 起草者固定显示引擎来源。引擎没有「人」的概念，这里统一写产品名，别造一个假的作者。
  const author = 'NextWork';
  const canAct = Boolean(current) && !busy && Boolean(detail?.revisionHash);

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
              等待中 · {formatAgeLabel(current.updatedAt)}
            </div>

            <h3 className="mt-2 break-words text-2xl font-semibold text-foreground">{current.title}</h3>
            <p className="mt-2 text-[13px] leading-[20px] text-secondary">{current.description}</p>

            <div className="mt-4 flex items-center gap-2 text-xs text-secondary">
              <span
                className="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                style={{ backgroundColor: 'var(--lobster-primary-hover)' }}
              >
                {author.slice(0, 1)}
              </span>
              <span className="font-medium text-foreground">起草者 {author}</span>
              <span>· {formatAgeLabel(current.updatedAt)}</span>
              {detail?.record.proposedVersion && <span>· v{detail.record.proposedVersion}</span>}
            </div>

            {/* 提案正文预览：真实内容来自 inspect，加载中给占位而不是假装有内容 */}
            <div className="mt-5 max-h-[220px] overflow-y-auto rounded-xl bg-surface-raised px-4 py-3">
              {detailLoading && !detail ? (
                <div className="py-6 text-center text-xs text-secondary">正在读取提案内容…</div>
              ) : (
                <pre className="whitespace-pre-wrap text-xs leading-5 text-secondary">{detail?.content ?? '（无正文）'}</pre>
              )}
            </div>

            <div className="my-6 border-t border-border" />

            <div className="flex flex-wrap items-stretch justify-end gap-3">
              <button
                type="button"
                onClick={() => onUse(current)}
                disabled={!canAct}
                title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法使用'}
                className="flex min-w-[118px] flex-col items-center justify-center rounded-xl px-4 py-2.5 text-white transition-colors disabled:opacity-50"
                style={{ backgroundColor: 'var(--lobster-primary-hover)' }}
              >
                <span className="text-sm font-semibold">使用它</span>
                <span className="mt-0.5 text-[11px] opacity-80">添加至我的 Skills</span>
              </button>
              <button
                type="button"
                onClick={() => onAdjust(current)}
                disabled={busy}
                className="flex min-w-[140px] flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-2.5 text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
              >
                <span className="text-sm font-semibold">调整它</span>
                <span className="mt-0.5 text-[11px] text-secondary">请求 agent 更改内容</span>
              </button>
              <button
                type="button"
                onClick={() => onSkip(current)}
                disabled={busy || !detail?.revisionHash}
                title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法跳过'}
                className="flex min-w-[100px] flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-2.5 text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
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
                <div className="mt-1 line-clamp-2 text-xs text-secondary">{next.description}</div>
                <div className="mt-2 text-xs text-muted">{formatAgeLabel(next.updatedAt)}</div>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default ProposalBoard;