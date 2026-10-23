/**
 * 进化工坊「列表」—— 对应 openclaw 的 board 模式（原型「自进化-列表页」）。
 *
 * 数据全部来自引擎：列表来自 skills.proposals.list，右侧详情来自 skills.proposals.inspect。
 * 本组件不发请求，只呈现 + 回调；请求编排在 WorkshopView。
 *
 * 动作文案沿用原型列表详情的一套（应用 / 修改 / 拒绝），看板那套是另一套
 * （使用它 / 调整它 / 跳过）——openclaw 英文侧同样两套，不是设计疏漏。
 */
import {
  ArrowDownIcon,
  ArrowUpIcon,
  MagnifyingGlassIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import React, { useMemo, useState } from 'react';

import type {
  SkillProposalInspectResult,
  SkillProposalManifestEntry,
  SkillProposalStatus,
} from '../../../shared/skills/workshop';
import {
  displayProposalTitle,
  formatAgeLabel,
  formatEditedAt,
  PROPOSAL_TABS,
  proposalStatusBadgeClass,
  type ProposalTabKey,
  RECENCY_GROUP_ORDER,
  recencyGroupOf,
  SCAN_STATE_LABEL,
  SKILL_PROPOSAL_STATUS_LABEL,
  sourceSessionLabel,
} from './proposalView';

interface ProposalListProps {
  proposals: SkillProposalManifestEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** 当前选中提案的 inspect 结果；未加载完为 null */
  detail: SkillProposalInspectResult | null;
  detailLoading: boolean;
  detailError: string | null;
  /** 有请求在飞时禁用动作按钮，避免乐观锁连撞 */
  busy: boolean;
  onApply: (entry: SkillProposalManifestEntry) => void;
  onAdjust: (entry: SkillProposalManifestEntry) => void;
  onReject: (entry: SkillProposalManifestEntry) => void;
  onEvaluate: (entry: SkillProposalManifestEntry) => void;
}

const ProposalList: React.FC<ProposalListProps> = ({
  proposals,
  selectedId,
  onSelect,
  detail,
  detailLoading,
  detailError,
  busy,
  onApply,
  onAdjust,
  onReject,
  onEvaluate,
}) => {
  const [activeTab, setActiveTab] = useState<ProposalTabKey>('pending');
  const [search, setSearch] = useState('');

  const countOf = (key: ProposalTabKey): number =>
    key === 'all' ? proposals.length : proposals.filter((p) => p.status === key).length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proposals.filter((p) => {
      if (activeTab !== 'all' && p.status !== activeTab) return false;
      if (!q) return true;
      // 搜索要匹配**用户看到的标题**：引擎的 title 是 `Create X` / `Update X` 机器串，
      // 界面上剥了前缀，拿原文匹配的话搜「办公文档」能中、搜「创建办公文档」反而中不了。
      return (
        displayProposalTitle(p.title).toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.skillKey.toLowerCase().includes(q)
      );
    });
  }, [proposals, activeTab, search]);

  const groups = useMemo(
    () =>
      RECENCY_GROUP_ORDER.map((name) => ({
        name,
        items: filtered.filter((p) => recencyGroupOf(p.updatedAt) === name),
      })).filter((g) => g.items.length > 0),
    [filtered],
  );

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  // 选中项可能因为切 tab 掉出当前列表，此时回落到第一条，避免右侧空着。
  const selected = flat.find((p) => p.id === selectedId) ?? flat[0] ?? null;
  const selectedIdx = selected ? flat.findIndex((p) => p.id === selected.id) : -1;

  const move = (delta: number) => {
    if (flat.length === 0) return;
    const next = (selectedIdx + delta + flat.length) % flat.length;
    onSelect(flat[next].id);
  };

  const record = detail?.record ?? null;
  const supportFileCount = record?.supportFiles?.length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col px-8 pb-6">
      {/* 状态 tab */}
      <div className="flex shrink-0 items-center gap-7 border-b border-border pb-2.5">
        {PROPOSAL_TABS.map((tab) => (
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
              <span className="absolute -bottom-[11px] left-0 right-0 h-0.5 rounded-full bg-primary" />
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
                {activeTab === 'quarantined'
                  ? '没有已隔离的提案。提案在应用前重跑安全扫描未通过时才会被隔离。'
                  : activeTab === 'stale'
                    ? '没有已过时的提案。目标技能或支持文件在提案生成后被改动过，才会标记为已过时。'
                    : '没有符合条件的提案'}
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
                            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium text-foreground">
                              {displayProposalTitle(item.title)}
                            </span>
                            <span className="mt-0.5 block truncate text-xs text-secondary">{item.description}</span>
                          </span>
                          <span className="shrink-0 text-xs text-muted">{formatAgeLabel(item.updatedAt)}</span>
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
                    <h3
                      className="truncate text-lg font-semibold text-foreground"
                      title={displayProposalTitle(selected.title)}
                    >
                      {displayProposalTitle(selected.title)}
                    </h3>
                    <span className={proposalStatusBadgeClass(selected.status)}>
                      {SKILL_PROPOSAL_STATUS_LABEL[selected.status]}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-[20px] text-secondary">{selected.description}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    <span>{formatEditedAt(record?.updatedAt ?? selected.updatedAt)}</span>
                    {/* 引擎的 proposedVersion 本身就带 v 前缀（`v1`/`v2`，见 service-propose.ts:143、
                        service.ts:123），这里**不要再拼一个 v**，否则会显示成 `vv2`。 */}
                    <span>· {record?.proposedVersion ?? '—'}</span>
                    {record && <span>· {supportFileCount} 个支持文件</span>}
                    {record?.origin?.sessionKey && (
                      <span>· 来源会话：{sourceSessionLabel(record.origin.sessionKey)}</span>
                    )}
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
                {detailLoading && !detail ? (
                  <div className="py-8 text-center text-xs text-secondary">正在读取提案内容…</div>
                ) : detailError ? (
                  <div className="py-8 text-center text-xs text-destructive">{detailError}</div>
                ) : (
                  <>
                    <pre className="whitespace-pre-wrap text-xs leading-5 text-secondary">{detail?.content ?? ''}</pre>

                    {/* 扫描结果与状态原因：已隔离/已过时的解释都在这里，不能省——
                        否则用户只看到「已过时」三个字，不知道目标技能被谁改了。 */}
                    {record && (
                      <div className="mt-4 space-y-1 border-t border-border pt-3">
                        <div className="flex items-center gap-1.5 text-xs text-secondary">
                          <ShieldCheckIcon className="h-3.5 w-3.5" />
                          <span>{SCAN_STATE_LABEL[record.scan.state]}</span>
                          {record.scan.state !== 'pending' && (
                            <span className="text-muted">
                              · {record.scan.critical} 严重 / {record.scan.warn} 警告 / {record.scan.info} 提示
                            </span>
                          )}
                        </div>
                        {record.statusReason && (
                          <div className="text-xs text-secondary">状态原因：{record.statusReason}</div>
                        )}
                        {record.evaluation && (
                          <div className="text-xs text-secondary">
                            评测：
                            {record.evaluation.outcomes
                              .map((o) => `${o.evaluatorId}=${o.result?.decision ?? o.status}`)
                              .join('、') || '无评测器'}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="flex items-center justify-between px-5 py-4">
                <div className="min-w-0 text-xs text-secondary">
                  {record?.statusReason ?? (selected.status === 'pending' ? '等待审核' : '')}
                </div>
                {selected.status === 'pending' ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onEvaluate(selected)}
                      disabled={busy}
                      className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                    >
                      评测
                    </button>
                    <button
                      type="button"
                      onClick={() => onApply(selected)}
                      disabled={busy || !detail?.revisionHash}
                      title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法应用'}
                      className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                    >
                      应用
                    </button>
                    <button
                      type="button"
                      onClick={() => onAdjust(selected)}
                      disabled={busy}
                      className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                    >
                      修改
                    </button>
                    <button
                      type="button"
                      onClick={() => onReject(selected)}
                      disabled={busy || !detail?.revisionHash}
                      title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法拒绝'}
                      className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                    >
                      拒绝
                    </button>
                  </div>
                ) : (
                  <div className="shrink-0 text-xs text-muted">该提案已是终态</div>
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

export type { SkillProposalStatus };