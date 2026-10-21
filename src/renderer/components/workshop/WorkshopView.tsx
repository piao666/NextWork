/**
 * 【Demo】进化工坊 —— 原型三屏合一（自进化-列表页 / 看板 / 调整他）。
 *
 * 需求 docs/1030需求文档.md 3.3.1 技能自进化：
 * - 自进化开关 + 进化周期（1天/3天/7天）
 * - 已审阅会话 / 已找到创意 两个统计
 * - 使用它 → 「进化成功」；调整它 → 弹框创建修订版本；跳过 → 无提示
 * - 已过时场景一：提案未审时用户已手改 skill → 点应用时一致性检测通过 → 提示并归档
 *
 * 全模拟：提案来自 mockProposals.ts，不调引擎、不落盘。
 * 需求里「对话中明确指令改技能不走提案」「场景二：扫描发现与已改 skill 冲突则放弃提案」
 * 分别属于对话侧和扫描侧，本页不体现。
 */
import { CalendarIcon, ChartBarIcon } from '@heroicons/react/24/outline';
import React, { useMemo, useState } from 'react';

import Toast from '../common/Toast';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import AdjustProposalDialog from './AdjustProposalDialog';
import {
  EVOLUTION_CYCLE_OPTIONS,
  type EvolutionCycleKey,
  INITIAL_PROPOSALS,
  type Proposal,
  SCANNED_SESSION_COUNT,
} from './mockProposals';
import ProposalBoard from './ProposalBoard';
import ProposalList from './ProposalList';

interface WorkshopViewProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  updateBadge?: React.ReactNode;
}

type WorkshopTab = 'board' | 'list';

const WorkshopView: React.FC<WorkshopViewProps> = ({
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  updateBadge,
}) => {
  const isWindows = window.electron?.platform === 'win32';

  const [proposals, setProposals] = useState<Proposal[]>(INITIAL_PROPOSALS);
  const [activeTab, setActiveTab] = useState<WorkshopTab>('list');
  const [boardIndex, setBoardIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(INITIAL_PROPOSALS[0]?.id ?? null);
  const [adjustTarget, setAdjustTarget] = useState<Proposal | null>(null);
  const [autoEvolveEnabled, setAutoEvolveEnabled] = useState(true);
  const [cycle, setCycle] = useState<EvolutionCycleKey>('1d');
  const [toast, setToast] = useState<string | null>(null);
  const [toastType, setToastType] = useState<'success' | 'info'>('success');

  const pendingProposals = useMemo(() => proposals.filter((p) => p.status === 'pending'), [proposals]);

  /** 需求：使用它 → 提示「进化成功」；场景一 → 提示「当前技能已完成更新，无需重复进化」并归档到已过时 */
  const handleUse = (proposal: Proposal) => {
    if (proposal.skillChangedByUser) {
      setProposals((prev) =>
        prev.map((p) =>
          p.id === proposal.id
            ? { ...p, status: 'outdated', decisionNote: '技能已被手动更新且内容一致，无需重复进化' }
            : p,
        ),
      );
      setToastType('info');
      setToast('当前技能已完成更新，无需重复进化');
      return;
    }
    setProposals((prev) =>
      prev.map((p) => (p.id === proposal.id ? { ...p, status: 'applied', decisionNote: `已应用到 ${p.title}` } : p)),
    );
    setToastType('success');
    setToast('进化成功');
  };

  /** 需求：跳过 → 无提示 */
  const handleSkip = (proposal: Proposal) => {
    setProposals((prev) =>
      prev.map((p) => (p.id === proposal.id ? { ...p, status: 'rejected', decisionNote: '已跳过，不适合当前场景' } : p)),
    );
  };

  const handleReject = (proposal: Proposal) => {
    setProposals((prev) =>
      prev.map((p) => (p.id === proposal.id ? { ...p, status: 'rejected', decisionNote: '已拒绝' } : p)),
    );
  };

  /** 需求：调整它 → 提案保持待处理状态，工作坊创建一个修订版本 */
  const handleSubmitRevision = (note: string) => {
    const target = adjustTarget;
    if (!target) return;
    const nextVersion = target.version + 1;
    setProposals((prev) =>
      prev.map((p) =>
        p.id === target.id
          ? {
              ...p,
              version: nextVersion,
              editedAt: '刚刚编辑',
              revisions: [...p.revisions, { version: nextVersion, note, at: '刚刚' }],
            }
          : p,
      ),
    );
    setAdjustTarget(null);
    setToastType('success');
    setToast(`已创建修订版本 v${nextVersion}`);
  };

  const toggleClass = (on: boolean) =>
    `relative h-5 w-9 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`;

  return (
    <div className="relative z-10 flex h-full min-w-0 flex-1 flex-col bg-white dark:bg-background">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* 顶部工具栏 */}
        <div className="draggable flex h-[54px] shrink-0 items-center gap-3 bg-white px-6 py-[11px] dark:bg-background">
          {isSidebarCollapsed && !isWindows && (
            <div className="non-draggable flex shrink-0 items-center gap-1 pl-[68px]">
              <button
                type="button"
                onClick={onToggleSidebar}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
              >
                <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
              </button>
              <button
                type="button"
                onClick={onNewChat}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
              >
                <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
              </button>
              {updateBadge}
            </div>
          )}

          <div className="non-draggable flex min-w-0 flex-1 items-center gap-2">
            <span className="text-[16px] font-medium leading-[22px] text-black dark:text-foreground">进化工坊</span>
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-4"
              style={{ backgroundColor: 'rgba(41,74,251,0.1)', color: '#294AFB' }}
            >
              Demo
            </span>
          </div>

          <div className="non-draggable ml-auto flex shrink-0 items-center gap-3">
            {/* 视图切换：原型右上角的「看板」入口 */}
            <div className="flex items-center rounded-lg bg-surface-raised" style={{ padding: '3px', gap: '4px' }}>
              {([
                { key: 'board' as const, label: '看板' },
                { key: 'list' as const, label: '列表' },
              ]).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveTab(item.key)}
                  className={`flex h-8 items-center justify-center rounded-md px-4 text-[14px] leading-[22px] transition-colors ${
                    activeTab === item.key ? 'bg-surface font-semibold text-foreground' : 'text-secondary'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-[13px] text-secondary">
              <CalendarIcon className="h-4 w-4" />
              今天
            </span>
          </div>
        </div>

        {/* 顶部扫描卡片 */}
        <div className="mx-8 mt-1 shrink-0 rounded-2xl border border-border bg-surface px-6 py-5">
          <div className="flex items-start justify-between gap-6">
            <div className="flex min-w-0 gap-4">
              <div
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                style={{ backgroundColor: 'rgba(41,74,251,0.08)' }}
              >
                <ChartBarIcon className="h-5 w-5" style={{ color: '#294AFB' }} />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium" style={{ color: '#FF9719' }}>
                  过往工作
                </div>
                <h2 className="mt-1 text-lg font-semibold text-foreground">查找可复用的工作流</h2>
                <p className="mt-1 text-[13px] leading-[20px] text-secondary">
                  从最新到最旧查看重要会话。只有强恢复模式或能节省重复工具调用的工作流才会成为待处理提案。
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-6 text-[13px] text-secondary">
                  <span>已审阅 {SCANNED_SESSION_COUNT} 个会话</span>
                  <span>已找到 {proposals.length} 个创意</span>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-3">
              <div className="flex items-center gap-2">
                <span className="text-[13px] text-secondary">自主进化</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoEvolveEnabled}
                  aria-label="自主进化"
                  onClick={() => setAutoEvolveEnabled((v) => !v)}
                  className={toggleClass(autoEvolveEnabled)}
                >
                  <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      autoEvolveEnabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[13px] text-secondary">进化周期</span>
                <select
                  value={cycle}
                  onChange={(e) => setCycle(e.target.value as EvolutionCycleKey)}
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-[13px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  {EVOLUTION_CYCLE_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* 内容区 */}
        <div className="mt-4 min-h-0 flex-1 overflow-hidden">
          {activeTab === 'board' ? (
            <ProposalBoard
              pendingProposals={pendingProposals}
              currentIndex={boardIndex}
              onIndexChange={setBoardIndex}
              onUse={handleUse}
              onAdjust={setAdjustTarget}
              onSkip={handleSkip}
              onViewAll={() => setActiveTab('list')}
            />
          ) : (
            <ProposalList
              proposals={proposals}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onApply={handleUse}
              onAdjust={setAdjustTarget}
              onReject={handleReject}
            />
          )}
        </div>
      </div>

      {adjustTarget && (
        <AdjustProposalDialog
          proposal={adjustTarget}
          onClose={() => setAdjustTarget(null)}
          onSubmit={handleSubmitRevision}
        />
      )}

      {toast && <Toast message={toast} type={toastType} onClose={() => setToast(null)} position="center-right" />}
    </div>
  );
};

export default WorkshopView;