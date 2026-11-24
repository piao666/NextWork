import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { AgentId } from '@shared/agent';
import React, { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { agentService } from '../../services/agent';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { RootState } from '../../store';
import { setDraftCollaborationMode } from '../../store/slices/coworkSlice';
import { CoworkCollaborationMode } from '../../types/cowork';
import { isDefaultAgentId } from '../../utils/agentDisplay';
import AgentCreateModal from '../agent/AgentCreateModal';
import AgentSettingsPanel from '../agent/AgentSettingsPanel';
import {
  type CoworkOpenAgentTaskSlotEventDetail,
  type CoworkOpenShareOptionsEventDetail,
  CoworkShortcutDirection,
  type CoworkSwitchAgentEventDetail,
  CoworkUiEvent,
} from '../cowork/constants';
import SidebarExpandIcon from '../icons/SidebarExpandIcon';
import AgentTreeNode from './AgentTreeNode';
import {
  type AgentSidebarBatchItem,
  createSessionBatchItem,
} from './batchSelection';
import MyAgentSidebarHeader from './MyAgentSidebarHeader';
import type { AgentSidebarAgentNode, AgentSidebarTaskNode } from './types';
import { useAgentSidebarState } from './useAgentSidebarState';

const ENABLE_AGENT_CREATION_FROM_SIDEBAR = false;

interface MyAgentSidebarTreeProps {
  isBatchMode: boolean;
  batchAgentId: string | null;
  deletedSessionIds: string[];
  selectedKeys: Set<string>;
  onShowCowork: () => void;
  onToggleSelection: (selectionKey: string, agentId: string) => void;
  onEnterBatchMode: (sessionId: string, agentId: string) => void;
  onBatchSelectableItemsChange: (items: AgentSidebarBatchItem[]) => void;
}

const SortableAgentNode: React.FC<{
  agent: AgentSidebarAgentNode;
  disabled: boolean;
  children: React.ReactNode;
}> = ({ agent, disabled, children }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: agent.id, disabled });
  const verticalTransform = transform
    ? `translate3d(0, ${Math.round(transform.y)}px, 0)`
    : undefined;

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: verticalTransform,
        transition,
      }}
      className={`w-full min-w-0 ${disabled ? '' : 'cursor-grab active:cursor-grabbing'} ${isDragging ? 'relative z-50 opacity-80' : ''}`}
      {...attributes}
      {...listeners}
    >
      {children}
    </div>
  );
};

const MyAgentSidebarTree: React.FC<MyAgentSidebarTreeProps> = ({
  isBatchMode,
  batchAgentId,
  deletedSessionIds,
  selectedKeys,
  onShowCowork,
  onToggleSelection,
  onEnterBatchMode,
  onBatchSelectableItemsChange,
}) => {
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const dispatch = useDispatch();
  // 数字员工在主进程按账号过滤，换账号时根 reducer 会清空列表（见 store/index.ts）——
  // 已挂载的侧边栏必须跟着重拉，否则换账号后自建员工整片消失。
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isPinnedSectionExpanded, setIsPinnedSectionExpanded] = useState(true);
  const [isMyTasksSectionExpanded, setIsMyTasksSectionExpanded] = useState(true);
  const [createAgentSource, setCreateAgentSource] = useState<'home_agent_sidebar' | 'home_agent_sidebar_empty'>(
    'home_agent_sidebar',
  );
  const [settingsAgentId, setSettingsAgentId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const {
    agentNodes,
    patchTaskPreview,
    removeTaskPreview,
    removeTaskPreviews,
    removeAgentTaskPreviews,
    retryLoadTasks,
    loadMoreTasks,
    expandAgent,
    expandTasks,
    collapseTasks,
    toggleAgentExpanded,
  } = useAgentSidebarState();

  useEffect(() => {
    void agentService.loadAgents();
  }, [accountGeneration]);

  const handleSelectTask = useCallback(async (task: AgentSidebarTaskNode) => {
    try {
      if (task.agentId !== currentAgentId) {
        agentService.switchAgent(task.agentId, { targetSessionId: task.id });
        await coworkService.loadSessions(task.agentId);
      }
      onShowCowork();
      // Clear subagent detail view so the main session detail is shown
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.SelectSubagent, { detail: null }));
      // 防抖入口：连点任务树时合并成最后一次切换，避免全量 getSession IPC
      // 风暴把主进程冻死（2026-11-24 案）。
      const session = await coworkService.loadSessionDebounced(task.id);
      return session;
    } finally {
      coworkService.finishSessionNavigation(task.id);
    }
  }, [currentAgentId, onShowCowork]);

  useEffect(() => {
    const handleSwitchAgent = (event: Event) => {
      const detail = (event as CustomEvent<CoworkSwitchAgentEventDetail>).detail;
      const direction = detail?.direction;
      if (!direction || agentNodes.length === 0) return;

      const currentIndex = agentNodes.findIndex((agent) => agent.id === currentAgentId);
      const fallbackIndex = direction === CoworkShortcutDirection.Next ? 0 : agentNodes.length - 1;
      const nextIndex = currentIndex < 0
        ? fallbackIndex
        : direction === CoworkShortcutDirection.Next
          ? (currentIndex + 1) % agentNodes.length
          : (currentIndex - 1 + agentNodes.length) % agentNodes.length;
      const targetAgent = agentNodes[nextIndex];
      if (!targetAgent) return;

      void (async () => {
        if (targetAgent.id !== currentAgentId) {
          agentService.switchAgent(targetAgent.id);
          await coworkService.loadSessions(targetAgent.id);
        }
        expandAgent(targetAgent.id);
        onShowCowork();
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.SelectSubagent, { detail: null }));
      })();
    };

    const handleShowCurrentAgentTasks = () => {
      expandAgent(currentAgentId);
      void expandTasks(currentAgentId);
      onShowCowork();
    };

    const handleOpenAgentTaskSlot = (event: Event) => {
      const slot = (event as CustomEvent<CoworkOpenAgentTaskSlotEventDetail>).detail?.slot;
      if (!Number.isInteger(slot) || slot < 1) return;

      void (async () => {
        expandAgent(currentAgentId);
        void expandTasks(currentAgentId);
        const result = await coworkService.listSessionsForAgentPreview(currentAgentId, slot, 0);
        const session = result.sessions?.[slot - 1];
        if (!result.success || !session) {
          window.dispatchEvent(new CustomEvent('app:showToast', {
            detail: i18nService.t('shortcutAgentTaskSlotUnavailable').replace('{slot}', String(slot)),
          }));
          return;
        }

        const agentId = session.agentId?.trim() || AgentId.Main;
        try {
          if (agentId !== currentAgentId) {
            agentService.switchAgent(agentId, { targetSessionId: session.id });
            await coworkService.loadSessions(agentId);
          }
          onShowCowork();
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.SelectSubagent, { detail: null }));
          await coworkService.loadSessionDebounced(session.id);
        } finally {
          coworkService.finishSessionNavigation(session.id);
        }
      })();
    };

    window.addEventListener(CoworkUiEvent.ShortcutSwitchAgent, handleSwitchAgent);
    window.addEventListener(CoworkUiEvent.ShortcutShowCurrentAgentTasks, handleShowCurrentAgentTasks);
    window.addEventListener(CoworkUiEvent.ShortcutOpenAgentTaskSlot, handleOpenAgentTaskSlot);
    return () => {
      window.removeEventListener(CoworkUiEvent.ShortcutSwitchAgent, handleSwitchAgent);
      window.removeEventListener(CoworkUiEvent.ShortcutShowCurrentAgentTasks, handleShowCurrentAgentTasks);
      window.removeEventListener(CoworkUiEvent.ShortcutOpenAgentTaskSlot, handleOpenAgentTaskSlot);
    };
  }, [agentNodes, currentAgentId, expandAgent, expandTasks, onShowCowork]);

  const handleDeleteTask = async (task: AgentSidebarTaskNode) => {
    const deleted = await coworkService.deleteSession(task.id);
    if (deleted) {
      removeTaskPreview(task.id);
    }
  };

  const handleToggleTaskPin = async (task: AgentSidebarTaskNode, pinned: boolean) => {
    const result = await coworkService.setSessionPinned(task.id, pinned);
    if (result.success) {
      patchTaskPreview(task.id, { pinned, pinOrder: result.pinOrder }, { preserveUpdatedAt: true });
    }
  };

  const handleRenameTask = async (task: AgentSidebarTaskNode, title: string) => {
    const renamed = await coworkService.renameSession(task.id, title);
    if (renamed) {
      patchTaskPreview(task.id, { title }, { preserveUpdatedAt: true });
    }
  };

  const handleShareTask = async (task: AgentSidebarTaskNode) => {
    const session = await handleSelectTask(task);
    if (!session) return;

    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent<CoworkOpenShareOptionsEventDetail>(
        CoworkUiEvent.OpenShareOptions,
        { detail: { sessionId: task.id } },
      ));
    }, 0);
  };

  const handleEnterBatchMode = (task: AgentSidebarTaskNode) => {
    if (task.agentId !== currentAgentId) {
      agentService.switchAgent(task.agentId);
      void coworkService.loadSessions(task.agentId);
    }
    onEnterBatchMode(task.id, task.agentId);
  };

  const handleCreateTask = async (agent: AgentSidebarAgentNode) => {
    if (agent.id !== currentAgentId) {
      agentService.switchAgent(agent.id);
      await coworkService.loadSessions(agent.id);
    }
    coworkService.clearSession({ restoreAgentSkills: true });
    dispatch(setDraftCollaborationMode({
      draftKey: '__home__',
      mode: CoworkCollaborationMode.Default,
    }));
    onShowCowork();
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        detail: { clear: false, resetCollaborationMode: true },
      }));
    }, 0);
  };

  const handleDeleteAgent = async (agent: AgentSidebarAgentNode) => {
    if (isDefaultAgentId(agent.id)) return;
    const deleted = await agentService.deleteAgent(agent.id);
    if (deleted) {
      removeAgentTaskPreviews(agent.id);
    }
    if (deleted && settingsAgentId === agent.id) {
      setSettingsAgentId(null);
    }
    if (!deleted) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('agentDeleteFailed') }));
    }
  };

  const handleToggleAgentPin = async (agent: AgentSidebarAgentNode, pinned: boolean) => {
    const updated = await agentService.updateAgent(agent.id, { pinned });
    if (!updated) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('agentPinFailed') }));
    }
  };

  const pinnedAgentNodes = agentNodes.filter((agent) => agent.pinned);
  const projectAgentNodes = agentNodes.filter((agent) => !agent.pinned);
  const hasPinnedAgents = pinnedAgentNodes.length > 0;

  const handleReorderAgents = useCallback(async (
    activeId: string,
    overId: string,
    groupAgents: AgentSidebarAgentNode[],
  ) => {
    if (!groupAgents[0]?.pinned || isDefaultAgentId(activeId) || isDefaultAgentId(overId)) return;
    const oldIndex = groupAgents.findIndex((agent) => agent.id === activeId);
    const newIndex = groupAgents.findIndex((agent) => agent.id === overId);
    if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;

    const reorderedGroupIds = arrayMove(groupAgents.map((agent) => agent.id), oldIndex, newIndex);
    const pinnedIds = groupAgents[0]?.pinned
      ? reorderedGroupIds
      : pinnedAgentNodes.map((agent) => agent.id);
    const projectIds = groupAgents[0]?.pinned
      ? projectAgentNodes.map((agent) => agent.id)
      : reorderedGroupIds;
    const updated = await agentService.reorderAgents([...pinnedIds, ...projectIds]);
    if (!updated) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('agentReorderFailed') }));
    }
  }, [pinnedAgentNodes, projectAgentNodes]);

  const renderAgentNode = (agent: AgentSidebarAgentNode) => (
    <SortableAgentNode
      key={agent.id}
      agent={agent}
      disabled={isDefaultAgentId(agent.id) || !agent.pinned || agent.isExpanded || isBatchMode}
    >
      <AgentTreeNode
        agent={agent}
        isSelected={agent.id === currentAgentId}
        isBatchMode={isBatchMode}
        batchAgentId={batchAgentId}
        selectedKeys={selectedKeys}
        showBatchOption
        onToggleExpanded={toggleAgentExpanded}
        onEditAgent={(agent) => {
          setSettingsAgentId(agent.id);
        }}
        onCreateTask={(agent) => void handleCreateTask(agent)}
        onDeleteAgent={handleDeleteAgent}
        onToggleAgentPin={handleToggleAgentPin}
        onRetryLoadTasks={(agentId) => {
          void retryLoadTasks(agentId);
        }}
        onLoadMoreTasks={(agentId) => {
          void loadMoreTasks(agentId);
        }}
        onCollapseTasks={(agentId) => {
          collapseTasks(agentId);
        }}
        onSelectTask={(task) => void handleSelectTask(task)}
        onDeleteTask={handleDeleteTask}
        onShareTask={handleShareTask}
        onToggleTaskPin={handleToggleTaskPin}
        onRenameTask={handleRenameTask}
        onToggleSelection={onToggleSelection}
        onEnterBatchMode={handleEnterBatchMode}
      />
    </SortableAgentNode>
  );

  const renderSortableAgentGroup = (agents: AgentSidebarAgentNode[]) => (
    <div className="w-full min-w-0 pt-[4px]">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={(event: DragEndEvent) => {
          const activeId = String(event.active.id);
          const overId = event.over?.id ? String(event.over.id) : '';
          if (!overId) return;
          void handleReorderAgents(activeId, overId, agents);
        }}
      >
        <SortableContext
          items={agents.map((agent) => agent.id)}
          strategy={verticalListSortingStrategy}
        >
          {agents.map(renderAgentNode)}
        </SortableContext>
      </DndContext>
    </div>
  );

  useEffect(() => {
    if (deletedSessionIds.length === 0) return;
    removeTaskPreviews(deletedSessionIds);
  }, [deletedSessionIds, removeTaskPreviews]);

  useEffect(() => {
    if (!batchAgentId) {
      onBatchSelectableItemsChange([]);
      return;
    }

    const batchAgent = agentNodes.find((agent) => agent.id === batchAgentId);
    if (!batchAgent) {
      onBatchSelectableItemsChange([]);
      return;
    }

    const items = batchAgent.tasks.map((task): AgentSidebarBatchItem => createSessionBatchItem(task.id));
    onBatchSelectableItemsChange(items);
  }, [agentNodes, batchAgentId, onBatchSelectableItemsChange]);

  return (
    <div className="agent-sidebar-tree w-full min-w-0 pb-3" data-has-pinned={hasPinnedAgents} role="tree" aria-label={i18nService.t('myAgentSidebarTitle')}>
      {hasPinnedAgents && (
        <div className="contents">
          <div data-skin-sidebar-section="pinned" className="agent-sidebar-row-box sidebar-section-heading sticky top-0 z-30 h-[26px] rounded-lg bg-[var(--sidebar-background)]">
            <button
              type="button"
              onClick={() => setIsPinnedSectionExpanded((isExpanded) => !isExpanded)}
              className="sidebar-section-toggle flex h-full w-full items-center gap-1 rounded-lg py-0 pl-2.5 text-left text-[12px] font-[400] leading-[18px] text-[#797979] transition-colors"
              aria-expanded={isPinnedSectionExpanded}
            >
              <span className="truncate">{i18nService.t('myAgentSidebarPinned')}</span>
              <SidebarExpandIcon isExpanded={isPinnedSectionExpanded} />
            </button>
          </div>
          <div className="mb-2">
            {isPinnedSectionExpanded && renderSortableAgentGroup(pinnedAgentNodes)}
          </div>
        </div>
      )}

      <MyAgentSidebarHeader
        isExpanded={isMyTasksSectionExpanded}
        showCreateAgentButton={ENABLE_AGENT_CREATION_FROM_SIDEBAR}
        onToggleExpanded={() => setIsMyTasksSectionExpanded((isExpanded) => !isExpanded)}
        onCreateAgent={() => {
          setCreateAgentSource('home_agent_sidebar');
          setIsCreateOpen(true);
        }}
      />

      {isMyTasksSectionExpanded && (agentNodes.length === 0 ? (
        <div className="px-3 py-6 text-center">
          <p className="text-xs text-secondary">
            {i18nService.t('myAgentSidebarNoAgents')}
          </p>
          {ENABLE_AGENT_CREATION_FROM_SIDEBAR && (
            <button
              type="button"
              onClick={() => {
                setCreateAgentSource('home_agent_sidebar_empty');
                setIsCreateOpen(true);
              }}
              className="mt-3 rounded-lg bg-primary px-3 py-1.5 text-xs text-white transition-colors hover:bg-primary-hover"
            >
              {i18nService.t('createNewAgent')}
            </button>
          )}
        </div>
      ) : projectAgentNodes.length > 0 ? (
        <div className="agent-sidebar-unpinned w-full min-w-0 px-0">
          {renderSortableAgentGroup(projectAgentNodes)}
        </div>
      ) : null)}

      <AgentCreateModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        source={createAgentSource}
      />
      <AgentSettingsPanel
        agentId={settingsAgentId}
        onClose={() => setSettingsAgentId(null)}
      />
    </div>
  );
};

export default MyAgentSidebarTree;
