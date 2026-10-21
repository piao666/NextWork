/**
 * 【Demo】进化工坊「列表」—— 原型「自进化-列表页」（图 9）。
 *
 * 需求 3.3.1：历史扫描过的会话与提案按状态归档；提案详情支持 应用 / 修改 / 拒绝。
 * 「已隔离」这个 tab 需求文档里没定义进入条件，demo 保留 tab 并做空态。
 */
import { ArrowDownIcon, ArrowUpIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import React, { useMemo, useState } from 'react';

import { type Proposal, PROPOSAL_STATUS_LABEL, type ProposalStatus } from './mockProposals';

interface ProposalListProps {
  proposals: Proposal[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onApply: (proposal: Proposal) => void;
  onAdjust: (proposal: Proposal) => void;
  onReject: (proposal: Proposal) => void;
}

type TabKey = 'all' | ProposalStatus;

const TABS: { key: TabKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待处理' },
  { key: 'applied', label: '已应用' },
  { key: 'rejected', label: '已拒绝' },
  { key: 'isolated', label: '已隔离' },
  { key: 'outdated', label: '已过时' },
];

/** 原型按「今天 / 更早」两段分组 */
const groupOf = (proposal: Proposal): string => (/[mh]/.test(proposal.age) ? '今天' : '本周较早时候');

const STATUS_STYLE: Record<ProposalStatus, { color: string; background: string }> = {
  pending: { color: '#FF9719', background: 'rgba(255,151,25,0.12)' },
  applied: { color: '#12B76A', background: 'rgba(18,183,106,0.12)' },
  rejected: { color: '#6B6B6B', background: 'rgba(107,107,107,0.12)' },
  isolated: { color: '#8B8FA4', background: 'rgba(139,143,164,0.12)' },
  outdated: { color: '#8B8FA4', background: 'rgba(139,143,164,0.12)' },
};

const ProposalList: React.FC<ProposalListProps> = ({
  proposals,
  selectedId,
  onSelect,
  onApply,
  onAdjust,
  onReject,
}) => {
  const [activeTab, setActiveTab] = useState<TabKey>('pending');
  const [search, setSearch] = useState('');

  const countOf = (key: TabKey): number =>
    key === 'all' ? proposals.length : proposals.filter((p) => p.status === key).length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proposals.filter((p) => {
      if (activeTab !== 'all' && p.status !== activeTab) return false;
      if (!q) return true;
      return p.title.toLowerCase().includes(q) || p.summary.toLowerCase().includes(q);
    });
  }, [proposals, activeTab, search]);

  const groups = useMemo(() => {
    const order = ['今天', '本周较早时候'];
    return order
      .map((name) => ({ name, items: filtered.filter((p) => groupOf(p) === name) }))
      .filter((g) => g.items.length > 0);
  }, [filtered]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const selected = flat.find((p) => p.id === selectedId) ?? flat[0] ?? null;
  const selectedIdx = selected ? flat.findIndex((p) => p.id === selected.id) : -1;

  const move = (delta: number) => {
    if (flat.length === 0) return;
    const next = (selectedIdx + delta + flat.length) % flat.length;
    onSelect(flat[next].id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col px-8 pb-6">
      {/* 状态 tab */}
      <div className="flex shrink-0 items-center gap-7 border-b border-border pb-2.5">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`relative pb-2 text-[14px] transition-colors ${
              activeTab === tab.key ? 'font-semibold text-foreground' : 'text-secondary hover:text-foreground'
            }`}
          >
            {tab.label} {countOf(tab.key)}
            {activeTab === tab.key && (
              <span
                className="absolute -bottom-[11px] left-0 right-0 h-0.5 rounded-full"
                style={{ backgroundColor: 'var(--lobster-primary-hover)' }}
              />
            )}
          </button>
        ))}
      </div>

      <div className="mt-4 flex min-h-0 flex-1 gap-5">
        {/* 左：提案列表 */}
        <div className="flex w-[280px] shrink-0 flex-col">
          <div className="relative mb-3 shrink-0">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索提案..."
              className="h-9 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-[13px] text-foreground placeholder-muted focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {flat.length === 0 ? (
              <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border px-4 text-center text-[13px] text-secondary">
                {activeTab === 'isolated' ? '暂无已隔离的提案（需求未定义进入条件）' : '没有符合条件的提案'}
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.name} className="mb-4">
                  <div className="mb-2 text-xs text-secondary">{group.name}</div>
                  <div className="space-y-1">
                    {group.items.map((item) => {
                      const isSelected = selected?.id === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onSelect(item.id)}
                          className={`flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                            isSelected ? 'bg-surface-raised' : 'hover:bg-surface-raised/60'
                          }`}
                        >
                          {item.status === 'pending' && (
                            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: '#FF9719' }} />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium text-foreground">{item.title}</span>
                            <span className="mt-0.5 block truncate text-xs text-secondary">{item.summary}</span>
                          </span>
                          <span className="shrink-0 text-xs text-muted">{item.age}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 右：提案详情 */}
        <div className="flex min-w-0 flex-1 flex-col rounded-xl border border-border bg-surface">
          {!selected ? (
            <div className="flex h-full items-center justify-center text-[13px] text-secondary">选择左侧提案查看详情</div>
          ) : (
            <>
              <div className="flex items-start gap-3 px-5 pt-5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-lg font-semibold text-foreground" title={selected.title}>
                      {selected.title}
                    </h3>
                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 text-[11px]"
                      style={STATUS_STYLE[selected.status]}
                    >
                      {PROPOSAL_STATUS_LABEL[selected.status]}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-[20px] text-secondary">{selected.summary}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    <span>{selected.editedAt}</span>
                    <span>· v{selected.version}</span>
                    <span>· {selected.supportFileCount} 个支持文件</span>
                    <span>· 来源会话：{selected.sourceSession}</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => move(-1)}
                    disabled={flat.length < 2}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-secondary transition-colors hover:bg-surface-raised disabled:opacity-40"
                    aria-label="上一个提案"
                  >
                    <ArrowUpIcon className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(1)}
                    disabled={flat.length < 2}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-secondary transition-colors hover:bg-surface-raised disabled:opacity-40"
                    aria-label="下一个提案"
                  >
                    <ArrowDownIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mx-5 mt-4 min-h-0 flex-1 overflow-y-auto rounded-xl bg-surface-raised px-4 py-3">
                <div className="mb-2 text-sm font-medium text-foreground">{selected.title}</div>
                <pre className="whitespace-pre-wrap text-xs leading-5 text-secondary">{selected.content}</pre>

                {selected.revisions.length > 0 && (
                  <div className="mt-4 border-t border-border pt-3">
                    <div className="text-xs font-medium text-foreground">修订记录</div>
                    <ul className="mt-1.5 space-y-1">
                      {selected.revisions.map((rev) => (
                        <li key={rev.version} className="text-xs text-secondary">
                          · v{rev.version}（{rev.at}）：{rev.note}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between px-5 py-4">
                <div className="min-w-0 text-xs text-secondary">
                  {selected.decisionNote ?? (selected.status === 'pending' ? '等待审核' : '')}
                </div>
                {selected.status === 'pending' ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onApply(selected)}
                      className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
                    >
                      应用
                    </button>
                    <button
                      type="button"
                      onClick={() => onAdjust(selected)}
                      className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised"
                    >
                      修改
                    </button>
                    <button
                      type="button"
                      onClick={() => onReject(selected)}
                      className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised"
                    >
                      拒绝
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => onAdjust(selected)}
                    className="shrink-0 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised"
                  >
                    修改
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default ProposalList;