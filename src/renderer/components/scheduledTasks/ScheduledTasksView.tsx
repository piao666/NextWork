import { ArrowLeftIcon, PlusIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { ScheduledTaskDataStatus } from '../../../scheduledTask/constants';
import { authService } from '../../services/auth';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import { RootState } from '../../store';
import { selectTask, setViewMode } from '../../store/slices/scheduledTaskSlice';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import AllRunsHistory from './AllRunsHistory';
import DeleteConfirmModal from './DeleteConfirmModal';
import TaskDetail from './TaskDetail';
import TaskForm from './TaskForm';
import TaskList from './TaskList';
import type { ScheduledTaskTemplate } from './taskTemplates';

interface ScheduledTasksViewProps {
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  updateBadge?: React.ReactNode;
}

type TabType = 'tasks' | 'history';

const pageGutterClass = 'px-6';
const pageContentClass = 'mx-auto w-full max-w-[1120px]';

type DeleteTaskInfo = {
  id: string;
  name: string;
};

const ScheduledTasksView: React.FC<ScheduledTasksViewProps> = ({
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  updateBadge,
}) => {
  const dispatch = useDispatch();
  const platform = window.electron?.platform;
    const isWindows = platform === 'win32';
  const viewMode = useSelector((state: RootState) => state.scheduledTask.viewMode);
  const selectedTaskId = useSelector((state: RootState) => state.scheduledTask.selectedTaskId);
  const tasks = useSelector((state: RootState) => state.scheduledTask.tasks);
  const taskListStatus = useSelector((state: RootState) => state.scheduledTask.taskListStatus);
  // 换账号时根 reducer 会清空这份列表（见 store/index.ts）—— 已挂载的视图必须
  // 跟着重拉，否则换账号后停在空列表。
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const selectedTask = selectedTaskId ? (tasks.find(t => t.id === selectedTaskId) ?? null) : null;
  const [activeTab, setActiveTab] = useState<TabType>('tasks');
  const [createTemplate, setCreateTemplate] = useState<ScheduledTaskTemplate | null>(null);
  const [deleteTaskInfo, setDeleteTaskInfo] = useState<DeleteTaskInfo | null>(null);
  /** [2026-12-03] 删除请求进行中 / 失败原因。此前点确认后确认框立刻关闭、界面没有任何
   *  进行中的表示，引擎没回应时要干等 30 秒才弹英文报错（用户原话「点击删除半天
   *  没反应」）。现在确认框保持打开，按钮显示「正在删除…」；失败时留在框里显示原因。 */
  const [deletingTask, setDeletingTask] = useState(false);
  const [deleteTaskError, setDeleteTaskError] = useState<string | null>(null);
  const isFormDirtyRef = useRef(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const pendingBackActionRef = useRef<(() => void) | null>(null);

  const handleFormDirtyChange = useCallback((dirty: boolean) => {
    isFormDirtyRef.current = dirty;
  }, []);

  const handleRequestDelete = useCallback((taskId: string, taskName: string) => {
    setDeleteTaskError(null);
    setDeleteTaskInfo({ id: taskId, name: taskName });
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTaskInfo || deletingTask) return;
    const taskId = deleteTaskInfo.id;
    setDeletingTask(true);
    try {
      const reason = await scheduledTaskService.deleteTask(taskId);
      if (reason) {
        // 失败：确认框留着并显示原因，用户可以直接再试一次。
        setDeleteTaskError(reason);
        return;
      }
      setDeleteTaskInfo(null);
      // If we were viewing this task's detail, go back to list
      if (selectedTaskId === taskId) {
        dispatch(selectTask(null));
        dispatch(setViewMode('list'));
      }
    } finally {
      setDeletingTask(false);
    }
  }, [deleteTaskInfo, deletingTask, selectedTaskId, dispatch]);

  const handleCancelDelete = useCallback(() => {
    if (deletingTask) return;
    setDeleteTaskInfo(null);
  }, [deletingTask]);

  useEffect(() => {
    scheduledTaskService.loadTasks();
  }, [accountGeneration]);

  // 打开新建/编辑表单前刷新服务端模型目录：管理端禁用模型后，目录若停留在
  // 旧快照，表单会展示并允许保存一个后端已不可用的模型。
  useEffect(() => {
    if (viewMode === 'create' || viewMode === 'edit') {
      void authService.refreshServerModels();
    }
  }, [viewMode]);

  const requestLeave = useCallback((action: () => void) => {
    if (isFormDirtyRef.current) {
      pendingBackActionRef.current = () => {
        isFormDirtyRef.current = false;
        action();
      };
      setShowLeaveConfirm(true);
    } else {
      action();
    }
  }, []);

  const handleBackToList = () => {
    const action = () => {
      setCreateTemplate(null);
      dispatch(selectTask(null));
      dispatch(setViewMode('list'));
    };
    if (viewMode === 'create' || viewMode === 'edit') {
      requestLeave(action);
    } else {
      action();
    }
  };

  const handleCreateNew = useCallback(() => {
    setCreateTemplate(null);
    dispatch(setViewMode('create'));
  }, [dispatch]);

  const handleCreateFromTemplate = useCallback(
    (template: ScheduledTaskTemplate) => {
      setCreateTemplate(template);
      dispatch(setViewMode('create'));
    },
    [dispatch],
  );

  const handleEditCancel = useCallback(() => {
    requestLeave(() => dispatch(setViewMode('detail')));
  }, [requestLeave, dispatch]);

  const handleTabChange = (tab: TabType) => {
    setActiveTab(tab);
    if (tab === 'tasks') {
      dispatch(selectTask(null));
      dispatch(setViewMode('list'));
    }
  };

  // Show tabs only in list view (not in create/edit/detail sub-views)
  const showTabs = viewMode === 'list' && !selectedTaskId;

  return (
    <div
      data-skin-management-page="true"
      className="relative z-10 flex flex-col bg-background h-full"
    >
      {/* Header */}
      <div className="draggable flex h-16 items-center justify-between px-4 border-b border-border shrink-0">
        <div className="flex items-center space-x-3 h-8">
          {isSidebarCollapsed && !isWindows && (
            <div className="non-draggable pl-[68px] flex items-center gap-1">
              <button
                type="button"
                onClick={onToggleSidebar}
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
              >
                <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
              </button>
              <button
                type="button"
                onClick={onNewChat}
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
              >
                <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
              </button>
              {updateBadge}
            </div>
          )}
          {viewMode !== 'list' && (
            <button
              onClick={handleBackToList}
              className="non-draggable p-2 rounded-lg hover:bg-surface-raised text-secondary transition-colors"
              aria-label={i18nService.t('back')}
            >
              <ArrowLeftIcon className="h-5 w-5" />
            </button>
          )}
          <h1 className="text-lg font-semibold text-foreground">
            {i18nService.t('scheduledTasksTitle')}
          </h1>
        </div>
      </div>

      {/* Page header: description + New Task action + tabs */}
      {showTabs && (
        <div className="shrink-0">
          <div className={`${pageGutterClass} pt-5`}>
            <div className={pageContentClass}>
              <div className="flex items-center justify-between gap-4">
                <p className="min-w-0 truncate text-sm text-secondary">
                  {i18nService.t('scheduledTasksPageSubtitle')}
                </p>
                <button
                  type="button"
                  onClick={handleCreateNew}
                  disabled={taskListStatus !== ScheduledTaskDataStatus.Ready}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-[13px] font-medium leading-5 text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-primary"
                >
                  <PlusIcon className="h-4 w-4" />
                  {i18nService.t('scheduledTasksNewTask')}
                </button>
              </div>
              <div className="mt-4 flex items-center border-b border-border">
                {(['tasks', 'history'] as const).map(tab => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => handleTabChange(tab)}
                    className={`relative px-2.5 pb-2.5 pt-0.5 text-[13px] font-semibold transition-colors ${
                      activeTab === tab
                        ? 'text-foreground'
                        : 'text-secondary hover:text-foreground'
                    }`}
                  >
                    {i18nService.t(
                      tab === 'tasks' ? 'scheduledTasksTabTasks' : 'scheduledTasksTabHistory',
                    )}
                    {tab === 'tasks' && tasks.length > 0 && (
                      <span className="ml-1.5 rounded-full bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium text-secondary">
                        {tasks.length}
                      </span>
                    )}
                    <div
                      className={`absolute bottom-[-1px] left-0 right-0 h-0.5 rounded-full transition-colors ${
                        activeTab === tab ? 'bg-[var(--lobster-tab-indicator)]' : 'bg-transparent'
                      }`}
                    />
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Content */}
      <div
        className={`flex-1 min-h-0 ${viewMode === 'create' || viewMode === 'edit' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'}`}
      >
        {showTabs && activeTab === 'history' ? (
          <AllRunsHistory />
        ) : (
          <>
            {viewMode === 'list' && (
              <TaskList
                onRequestDelete={handleRequestDelete}
                onCreateNew={handleCreateNew}
                onCreateFromTemplate={handleCreateFromTemplate}
              />
            )}
            {viewMode === 'create' && (
              <TaskForm
                mode="create"
                initialTemplate={createTemplate}
                onCancel={handleBackToList}
                onSaved={newTaskId => {
                  setCreateTemplate(null);
                  if (newTaskId) {
                    dispatch(selectTask(newTaskId));
                    dispatch(setViewMode('detail'));
                  } else {
                    handleBackToList();
                  }
                }}
                onDirtyChange={handleFormDirtyChange}
              />
            )}
            {viewMode === 'edit' && selectedTask && (
              <TaskForm
                mode="edit"
                task={selectedTask}
                onCancel={handleEditCancel}
                onSaved={() => dispatch(setViewMode('detail'))}
                onDirtyChange={handleFormDirtyChange}
              />
            )}
            {viewMode === 'detail' && selectedTask && (
              <TaskDetail task={selectedTask} onRequestDelete={handleRequestDelete} />
            )}
          </>
        )}
      </div>

      {/* Delete confirmation modal */}
      {deleteTaskInfo && (
        <DeleteConfirmModal
          taskName={deleteTaskInfo.name}
          deleting={deletingTask}
          error={deleteTaskError}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={handleCancelDelete}
        />
      )}

      {/* Unsaved changes confirmation overlay (back arrow) */}
      {showLeaveConfirm &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35">
            <div
              role="dialog"
              aria-modal="true"
              onClick={e => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl bg-background border-border border shadow-modal p-5"
            >
              <h4 className="text-sm font-semibold text-foreground mb-2">
                {i18nService.t('taskFormUnsavedChanges')}
              </h4>
              <p className="text-sm text-secondary mb-4">{i18nService.t('taskFormLeaveConfirm')}</p>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowLeaveConfirm(false);
                  }}
                  className="px-4 py-2 text-sm rounded-lg text-secondary hover:bg-surface-raised transition-colors border border-border"
                >
                  {i18nService.t('taskFormStay')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowLeaveConfirm(false);
                    pendingBackActionRef.current?.();
                    pendingBackActionRef.current = null;
                  }}
                  className="px-4 py-2 text-sm font-medium bg-red-500 text-white rounded-lg hover:bg-red-600 transition-colors"
                >
                  {i18nService.t('taskFormLeave')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

export default ScheduledTasksView;
