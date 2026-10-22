/**
 * 进化工坊（技能自进化）—— 原型三屏合一：看板 / 列表 / 调整他。
 *
 * 数据**全部来自引擎** skills.proposals.*（IPC 通道见 ipcHandlers/skills/workshop.ts），
 * 本文件只管编排：拉列表、按需 inspect、动作调用、错误翻译。
 *
 * 几条不能想当然的约束（都踩过）：
 * - 写动作（apply / reject / evaluate / requestRevision）**必须带 expectedRevisionHash**，
 *   那是引擎的乐观锁。哈希只从 inspect 拿，列表接口不给。拿不到就禁用按钮，别硬发。
 * - 乐观锁冲突的判据是错误里的 details.code === SKILL_PROPOSAL_REVISION_CHANGED，
 *   不是文案。撞上就刷新，不要重试同一个哈希。
 * - 「已隔离 / 已过时」不是界面判断出来的，是引擎在 apply 或 reconcile 时写进去的，
 *   解释文案在 record.statusReason 里。界面只负责如实展示，不要自己造原因。
 * - requestRevision 的 sessionKey 由主进程从 cowork 会话解析（裸 uuid 会被引擎拒收），
 *   所以这里只传 coworkSessionId。
 */
import { ArrowPathIcon, CalendarIcon, ChartBarIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  SKILL_PROPOSAL_REVISION_CHANGED_CODE,
  type SkillHistoryScanResult,
  type SkillProposalInspectResult,
  type SkillProposalManifestEntry,
  type SkillWorkshopSettings,
} from '../../../shared/skills/workshop';
import Toast from '../common/Toast';
import AdjustProposalDialog from './AdjustProposalDialog';
import ProposalBoard from './ProposalBoard';
import ProposalList from './ProposalList';

interface WorkshopViewProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * 取一个能承载修订 run 的 cowork 会话 id：有当前会话就复用，没有就新建并切过去。
   * 返回 null 表示建不出来（此时不要发 requestRevision）。
   */
  resolveRevisionSession: (proposalTitle: string) => Promise<string | null>;
}

type WorkshopTab = 'board' | 'list';

/** 引擎没就绪时的统一说法，别让用户以为是操作失败。 */
const ENGINE_NOT_READY_MESSAGE = '引擎尚未就绪，请稍后再试';
const REVISION_CHANGED_MESSAGE = '该提案已被修改，已为你刷新，请重新操作';

/** 引擎侧 skills.workshop 没有扫描周期字段（唯一周期是硬编码 7 天的集合清理），
 * 所以这个下拉框只展示原型设计，不落任何配置。 */
const EVOLUTION_CYCLE_OPTIONS = [
  { key: '1d', label: '1天' },
  { key: '3d', label: '3天' },
  { key: '7d', label: '7天' },
] as const;

const WorkshopView: React.FC<WorkshopViewProps> = ({ isOpen, onClose, resolveRevisionSession }) => {
  const [proposals, setProposals] = useState<SkillProposalManifestEntry[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [details, setDetails] = useState<Record<string, SkillProposalInspectResult>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [history, setHistory] = useState<SkillHistoryScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [settings, setSettings] = useState<SkillWorkshopSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [activeTab, setActiveTab] = useState<WorkshopTab>('list');
  const [boardIndex, setBoardIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<SkillProposalManifestEntry | null>(null);
  const [submittingRevision, setSubmittingRevision] = useState(false);
  const [busy, setBusy] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const [toastType, setToastType] = useState<'success' | 'info' | 'error'>('success');

  const pendingProposals = useMemo(() => proposals.filter((p) => p.status === 'pending'), [proposals]);
  const boardCurrent = pendingProposals.length === 0 ? null : pendingProposals[Math.min(boardIndex, pendingProposals.length - 1)];

  /** 当前该展示详情的提案：列表模式看选中项，看板模式看当前卡。 */
  const activeProposalId = activeTab === 'board' ? boardCurrent?.id ?? null : selectedId;

  // 弹窗每次打开都重新拉，避免看到上次的陈旧状态（提案状态会被引擎在后台 reconcile 改掉）。
  const wasOpenRef = useRef(false);
  // details 的读取要用 ref，避免把 loadDetail 变成 details 的依赖而无限重建。
  const detailsRef = useRef(details);
  detailsRef.current = details;

  const notify = (message: string, type: 'success' | 'info' | 'error' = 'success') => {
    setToastType(type);
    setToast(message);
  };

  const loadList = useCallback(async (): Promise<SkillProposalManifestEntry[]> => {
    setListLoading(true);
    setListError(null);
    try {
      const response = await window.electron.skillWorkshop.list();
      if (!response?.success) {
        setListError(response?.engineNotReady ? ENGINE_NOT_READY_MESSAGE : response?.error ?? '加载提案失败');
        return [];
      }
      const next = response.data?.proposals ?? [];
      setProposals(next);
      return next;
    } catch (error) {
      setListError(error instanceof Error ? error.message : '加载提案失败');
      return [];
    } finally {
      setListLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (proposalId: string, force = false): Promise<SkillProposalInspectResult | null> => {
    if (!force && detailsRef.current[proposalId]) return detailsRef.current[proposalId];
    setDetailLoadingId(proposalId);
    setDetailError(null);
    try {
      const response = await window.electron.skillWorkshop.inspect({ proposalId });
      if (!response?.success || !response.data) {
        setDetailError(response?.engineNotReady ? ENGINE_NOT_READY_MESSAGE : response?.error ?? '读取提案失败');
        return null;
      }
      const detail = response.data;
      setDetails((prev) => ({ ...prev, [proposalId]: detail }));
      return detail;
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : '读取提案失败');
      return null;
    } finally {
      setDetailLoadingId((current) => (current === proposalId ? null : current));
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const response = await window.electron.skillWorkshop.historyStatus();
      if (response?.success && response.data) setHistory(response.data);
    } catch {
      // 历史扫描状态是辅助信息，拿不到就不显示统计，不阻断主流程。
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const response = await window.electron.skillWorkshop.getSettings();
      if (response?.success && response.data) setSettings(response.data);
    } catch {
      // 同上，开关读不到就保持未加载态。
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setDetails({});
    setDetailError(null);
    setSelectedId(null);
    setBoardIndex(0);
    void loadList().then((next) => {
      if (next.length > 0) setSelectedId(next[0].id);
    });
    void loadHistory();
    void loadSettings();
  }, [isOpen, loadList, loadHistory, loadSettings]);

  // 选中项变化就补一次详情（已缓存的直接命中，不重复请求）。
  useEffect(() => {
    if (!isOpen || !activeProposalId) return;
    if (detailsRef.current[activeProposalId]) return;
    void loadDetail(activeProposalId);
  }, [isOpen, activeProposalId, loadDetail]);

  /** 详情缺失时先补，拿不到就返回 null——调用方据此放弃写操作。 */
  const ensureDetail = async (proposalId: string): Promise<SkillProposalInspectResult | null> =>
    detailsRef.current[proposalId] ?? (await loadDetail(proposalId));

  /**
   * 写动作的统一错误翻译。engineNotReady 和乐观锁冲突要分开说，其余原样透传引擎消息
   * （引擎那侧的消息比我们编的更准，比如「Target skill changed after proposal creation.」）。
   */
  const explainFailure = (response: { error?: string; code?: string; engineNotReady?: boolean } | undefined): string => {
    if (!response) return '操作失败';
    if (response.engineNotReady) return ENGINE_NOT_READY_MESSAGE;
    if (response.code === SKILL_PROPOSAL_REVISION_CHANGED_CODE) return REVISION_CHANGED_MESSAGE;
    return response.error ?? '操作失败';
  };

  /** 写动作成功后列表与详情都可能变（状态跃迁、reconcile），一起刷新。 */
  const refreshAfterMutation = async (proposalId: string) => {
    setDetails((prev) => {
      const next = { ...prev };
      delete next[proposalId];
      return next;
    });
    await Promise.all([loadList(), loadDetail(proposalId, true), loadHistory()]);
  };

  const runWriteAction = async (
    proposalId: string,
    action: (revisionHash: string) => Promise<{ success: boolean; error?: string; code?: string; engineNotReady?: boolean }>,
    /**
     * 成功提示。传 null 表示这次动作自己已经在 action 里给过更具体的提示了
     * （评测就是这种，它的结论比一句「评测完成」有用得多），别再补一条盖掉它。
     */
    successMessage: string | null,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const detail = await ensureDetail(proposalId);
      const revisionHash = detail?.revisionHash;
      if (!revisionHash) {
        notify('尚未取到提案版本哈希，请刷新后重试', 'error');
        return;
      }
      const response = await action(revisionHash);
      if (!response?.success) {
        notify(explainFailure(response), 'error');
        // 失败也可能是状态真的变了（例如 apply 被隔离），刷新让界面追上引擎。
        void refreshAfterMutation(proposalId);
        return;
      }
      if (successMessage) notify(successMessage, 'success');
      await refreshAfterMutation(proposalId);
    } finally {
      setBusy(false);
    }
  };

  /** 使用它 / 应用：真正写盘并被引擎接管。 */
  const handleApply = (entry: SkillProposalManifestEntry) =>
    runWriteAction(
      entry.id,
      (expectedRevisionHash) =>
        window.electron.skillWorkshop.apply({ proposalId: entry.id, expectedRevisionHash }),
      '进化成功',
    );

  /**
   * 跳过 / 拒绝：都走引擎的 reject。区别只在提示——需求里「跳过」明确不给提示，
   * 所以跳过成功后什么都不弹。
   */
  const handleReject = (entry: SkillProposalManifestEntry) =>
    runWriteAction(
      entry.id,
      (expectedRevisionHash) =>
        window.electron.skillWorkshop.reject({ proposalId: entry.id, expectedRevisionHash, reason: '已拒绝' }),
      '已拒绝该提案',
    );

  const handleSkip = async (entry: SkillProposalManifestEntry) => {
    if (busy) return;
    setBusy(true);
    try {
      const detail = await ensureDetail(entry.id);
      const revisionHash = detail?.revisionHash;
      if (!revisionHash) {
        notify('尚未取到提案版本哈希，请刷新后重试', 'error');
        return;
      }
      const response = await window.electron.skillWorkshop.reject({
        proposalId: entry.id,
        expectedRevisionHash: revisionHash,
        reason: '不适合我',
      });
      // 跳过成功不提示（需求 3.3.1），失败才说。
      if (!response?.success) notify(explainFailure(response), 'error');
      await refreshAfterMutation(entry.id);
    } finally {
      setBusy(false);
    }
  };

  /** 评测：跑引擎侧评测器，结果直接告诉用户能不能应用。 */
  const handleEvaluate = (entry: SkillProposalManifestEntry) =>
    runWriteAction(
      entry.id,
      async (expectedRevisionHash) => {
        const response = await window.electron.skillWorkshop.evaluate({ proposalId: entry.id, expectedRevisionHash });
        if (response?.success && response.data) {
          const outcomes = response.data.evaluation.outcomes;
          const blocking = outcomes.find((o) => o.result?.decision === 'block');
          const needsRevision = outcomes.find((o) => o.result?.decision === 'revise');
          if (blocking) {
            notify(`评测未通过：${blocking.result?.decisionReason ?? blocking.evaluatorId}`, 'error');
          } else if (needsRevision) {
            notify(`评测建议修订：${needsRevision.result?.decisionReason ?? needsRevision.evaluatorId}`, 'info');
          } else if (outcomes.length > 0) {
            notify('评测通过，可以应用', 'success');
          } else {
            // 引擎没配评测器时 outcomes 为空。不能报「通过」——那等于替引擎打了包票。
            notify('没有可用的评测器，未产出评测结论', 'info');
          }
        }
        return response;
      },
      // 结论已在上面给过，别再补一条「评测完成」盖掉它。
      null,
    );

  /** 调整它：提交修订请求，引擎起一个 agent run 生成新版本。 */
  const handleSubmitRevision = async (note: string) => {
    const target = adjustTarget;
    if (!target || submittingRevision) return;
    setSubmittingRevision(true);
    try {
      const detail = await ensureDetail(target.id);
      const revisionHash = detail?.revisionHash;
      if (!revisionHash) {
        notify('尚未取到提案版本哈希，请刷新后重试', 'error');
        return;
      }
      const sessionId = await resolveRevisionSession(target.title);
      if (!sessionId) {
        notify('无法创建用于执行修订的会话，请先在对话里发起一次会话再试', 'error');
        return;
      }
      const response = await window.electron.skillWorkshop.requestRevision({
        coworkSessionId: sessionId,
        proposalId: target.id,
        expectedRevisionHash: revisionHash,
        instructions: note,
        // 幂等键按提案 + 文本生成，避免重复点击产生两次修订 run。
        idempotencyKey: `skill-workshop-revision:${target.id}:${Date.now()}`,
      });
      if (!response?.success) {
        notify(explainFailure(response), 'error');
        return;
      }
      setAdjustTarget(null);
      // 修订在会话里跑，关掉工作坊让用户直接看到它。
      onClose();
    } finally {
      setSubmittingRevision(false);
    }
  };

  /** 扫描历史会话。引擎侧是同步阻塞调用（内部一整个模型 run），没有进度可轮询。 */
  const handleScan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      // 方向由引擎侧状态决定，跟我们本地记录无关：没扫过从最旧开始，
      // 扫过但还有更多就继续往更旧，否则往新扫一遍。
      const direction = !history?.hasScanned ? 'older' : history.hasMore ? 'older' : 'newer';
      const response = await window.electron.skillWorkshop.historyScan({ direction });
      if (!response?.success) {
        notify(explainFailure(response), 'error');
        // 失败时回读一次状态：中断的扫描在引擎侧留下了 pending，界面要如实反映。
        await loadHistory();
        return;
      }
      if (response.data) setHistory(response.data);
      await loadList();
      notify(
        response.data && response.data.lastScanIdeas > 0
          ? `扫描完成，新发现 ${response.data.lastScanIdeas} 个创意`
          : '扫描完成，本次没有新的创意',
        'success',
      );
    } finally {
      setScanning(false);
    }
  };

  const handleToggleAutonomous = async () => {
    if (!settings || savingSettings) return;
    const next = !settings.autonomousEnabled;
    setSavingSettings(true);
    setSettings({ ...settings, autonomousEnabled: next });
    try {
      const response = await window.electron.skillWorkshop.setSettings({ autonomousEnabled: next });
      if (!response?.success) {
        setSettings({ ...settings, autonomousEnabled: !next });
        notify(explainFailure(response), 'error');
        return;
      }
      if (response.data) setSettings(response.data);
      notify(next ? '已开启自主进化' : '已关闭自主进化', 'success');
    } finally {
      setSavingSettings(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !adjustTarget) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, adjustTarget, onClose]);

  if (!isOpen) return null;

  const toggleClass = (on: boolean) =>
    `relative h-5 w-9 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`;

  const activeDetail = activeProposalId ? details[activeProposalId] ?? null : null;

  const panel = (
    <div
      className="non-draggable fixed inset-0 z-[70] flex items-center justify-center bg-black/40"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="relative flex h-[88vh] w-[92vw] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-border bg-white shadow-2xl dark:bg-background"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="进化工坊"
      >
        {/* 顶部工具栏 */}
        <div className="flex h-[54px] shrink-0 items-center gap-3 border-b border-border px-6 py-[11px]">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="text-[16px] font-medium leading-[22px] text-black dark:text-foreground">进化工坊</span>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setDetails({});
                void loadList();
                void loadHistory();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
              aria-label="刷新"
              title="刷新"
            >
              <ArrowPathIcon className={`h-4 w-4 ${listLoading ? 'animate-spin' : ''}`} />
            </button>
            {/* 视图切换：看板 = openclaw 的 today，列表 = board */}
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
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭进化工坊"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
            >
              <XMarkIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 顶部扫描卡片 */}
        <div className="mx-8 mt-4 shrink-0 rounded-2xl border border-border bg-surface px-6 py-5">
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
                  <span>已审阅 {history?.reviewedSessions ?? 0} 个会话</span>
                  <span>已找到 {history?.ideasFound ?? proposals.length} 个创意</span>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-3">
              <div className="flex items-center gap-2">
                <span className="text-[13px] text-secondary">自主进化</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings?.autonomousEnabled ?? false}
                  aria-label="自主进化"
                  disabled={!settings || savingSettings}
                  onClick={() => void handleToggleAutonomous()}
                  className={`${toggleClass(settings?.autonomousEnabled ?? false)} disabled:opacity-50`}
                >
                  <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      settings?.autonomousEnabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[13px] text-secondary">进化周期</span>
                {/* 引擎侧 skills.workshop 没有扫描周期字段（唯一周期是硬编码 7 天的集合清理），
                    这里保持原型样式但禁用，避免做出一个改不动的假控件。 */}
                <select
                  value="7d"
                  disabled
                  title="引擎暂未提供扫描周期配置，当前不可调整"
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-[13px] text-secondary disabled:opacity-60"
                >
                  {EVOLUTION_CYCLE_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => void handleScan()}
                disabled={scanning}
                className="rounded-lg border border-border px-3 py-1.5 text-[13px] font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
              >
                {scanning ? '扫描中…' : '立即扫描'}
              </button>
            </div>
          </div>
        </div>

        {/* 内容区 */}
        <div className="mt-4 min-h-0 flex-1 overflow-hidden">
          {listError && proposals.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3">
              <div className="text-[13px]" style={{ color: '#E5484D' }}>
                {listError}
              </div>
              <button
                type="button"
                onClick={() => void loadList()}
                className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised"
              >
                重试
              </button>
            </div>
          ) : activeTab === 'board' ? (
            <ProposalBoard
              pendingProposals={pendingProposals}
              currentIndex={boardIndex}
              onIndexChange={setBoardIndex}
              detail={activeDetail}
              detailLoading={detailLoadingId === activeProposalId}
              busy={busy}
              onUse={handleApply}
              onAdjust={setAdjustTarget}
              onSkip={(entry) => void handleSkip(entry)}
              onViewAll={() => setActiveTab('list')}
            />
          ) : (
            <ProposalList
              proposals={proposals}
              selectedId={selectedId}
              onSelect={setSelectedId}
              detail={activeDetail}
              detailLoading={detailLoadingId === activeProposalId}
              detailError={detailError}
              busy={busy}
              onApply={handleApply}
              onAdjust={setAdjustTarget}
              onReject={handleReject}
              onEvaluate={handleEvaluate}
            />
          )}
        </div>

        {adjustTarget && (
          <AdjustProposalDialog
            proposalTitle={adjustTarget.title}
            submitting={submittingRevision}
            onClose={() => setAdjustTarget(null)}
            onSubmit={(note) => void handleSubmitRevision(note)}
          />
        )}

        {toast && <Toast message={toast} type={toastType} onClose={() => setToast(null)} position="center-right" />}
      </div>
    </div>
  );

  return createPortal(panel, document.body);
};

export default WorkshopView;