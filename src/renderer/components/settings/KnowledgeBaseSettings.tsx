/**
 * 设置 → 知识库：天问知识库的「自动收集」与「自动冲突检查」开关。
 *
 * - 聊天文档自动加入知识库（`autoUpload`，默认开）：聊天中选择的文件、AI 产生/修改的
 *   文件自动提交入云前本地审计；关闭后这些文件不再自动收集，用户仍可在知识库页面
 *   手动「添加文档」。
 * - 自动冲突检查（`autoConflictCheck`，默认关）：入库前是否跑冲突检查（比较阶段）；
 *   关闭时直接放行入本地知识库。
 *
 * 配置按账号存 `tianwen_config`（与绑定信息同源），通过 `window.electron.tianwen` 读写。
 *
 * 草稿/提交（与插件页一致）：开关只改本地草稿，点「保存」由 Settings.tsx 统一 flush
 * 写盘；点「取消」直接卸载本组件、草稿随之丢弃。此前是切开关即写盘，导致「点了取消
 * 还是保存了」，故改为草稿语义。
 */

import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

import type { TianwenConfig } from '../../../shared/tianwen/constants';
import { i18nService } from '../../services/i18n';

const t = (key: string): string => i18nService.t(key);

export interface KnowledgeBaseSettingsHandle {
  /** 返回相对挂载初始快照发生变化的字段；无变化返回 null。 */
  getPendingChanges: () => Partial<TianwenConfig> | null;
  /** 保存成功后调用：把初始快照推进到当前草稿，清空 dirty。 */
  resetDirty: () => void;
  /** 返回 true 表示已拦截离开（已弹确认框），调用方应中止导航。 */
  guardLeave: (proceedAction: () => void) => boolean;
}

interface KnowledgeBaseSettingsProps {
  handleRef?: React.Ref<KnowledgeBaseSettingsHandle>;
}

/**
 * 比较「挂载初始快照」与「当前草稿」，返回发生变化的字段；两者相同返回 null。
 * 抽成纯函数，便于在 node 测试环境（无 DOM/testing-library）里直接覆盖草稿/提交语义。
 */
export function computePendingChanges(
  initial: Partial<TianwenConfig>,
  draft: Partial<TianwenConfig>,
): Partial<TianwenConfig> | null {
  const pending = {} as Partial<TianwenConfig>;
  let dirty = false;
  // 用两侧 key 的并集：只遍历 draft 会漏掉「被删除的字段」（初始有值、草稿没这个 key），
  // 那样清空一个字段就检测不到变化了。
  const keys = new Set([...Object.keys(initial), ...Object.keys(draft)]) as Set<keyof TianwenConfig>;
  for (const key of keys) {
    if (draft[key] !== initial[key]) {
      (pending as Record<string, unknown>)[key] = draft[key];
      dirty = true;
    }
  }
  return dirty ? pending : null;
}

/**
 * 构造草稿句柄：getPendingChanges 读「初始快照 vs 草稿」，resetDirty 把初始快照推进到
 * 当前草稿（保存成功后调用），guardLeave 在有草稿时经 showLeaveConfirm 弹确认框并拦截
 * 导航。组件只负责把 React state 的读写接进来。
 */
export function createKnowledgeBaseSettingsHandle(
  getInitial: () => Partial<TianwenConfig>,
  getDraft: () => Partial<TianwenConfig>,
  setInitial: (next: Partial<TianwenConfig>) => void,
  showLeaveConfirm: (proceedAction: () => void) => void,
): KnowledgeBaseSettingsHandle {
  return {
    getPendingChanges: () => computePendingChanges(getInitial(), getDraft()),
    resetDirty: () => setInitial(getDraft()),
    guardLeave: (proceedAction: () => void): boolean => {
      // 无草稿直接放行；有草稿才弹确认框并把待办动作交给「放弃更改」执行。
      if (!computePendingChanges(getInitial(), getDraft())) return false;
      showLeaveConfirm(proceedAction);
      return true;
    },
  };
}

const Switch: React.FC<{
  checked: boolean;
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}> = ({ checked, label, disabled, onToggle }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={onToggle}
    className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors ${
      disabled ? 'cursor-not-allowed opacity-50' : ''
    } ${checked ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`}
  >
    <span
      className={`inline-block h-4 w-4 transform rounded-full bg-surface transition-transform ${
        checked ? 'translate-x-6' : 'translate-x-1'
      }`}
    />
  </button>
);

const SettingRow: React.FC<{
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}> = ({ title, description, checked, disabled, onToggle }) => (
  <div className="px-4 py-3.5">
    <div className="flex items-center justify-between gap-4">
      <h4 className="min-w-0 flex-1 text-sm font-medium text-foreground">{title}</h4>
      <Switch checked={checked} label={title} disabled={disabled} onToggle={onToggle} />
    </div>
    <p className="mt-1 text-sm text-secondary">{description}</p>
  </div>
);

const KnowledgeBaseSettings: React.FC<KnowledgeBaseSettingsProps> = ({ handleRef }) => {
  // 未绑定时 getConfig 返回 null：用空对象兜底，两个开关仍可预置（绑定后沿用）。
  const [config, setConfig] = useState<Partial<TianwenConfig>>({});
  const [loaded, setLoaded] = useState(false);
  // 挂载时读到的初始快照：取消时随组件卸载丢弃；保存成功后由 resetDirty 推进到草稿。
  const initialConfigRef = useRef<Partial<TianwenConfig>>({});
  // --- 未保存确认框（与插件页一致）---
  const [showUnsavedConfirm, setShowUnsavedConfirm] = useState(false);
  const pendingLeaveActionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const stored = await window.electron?.tianwen?.getConfig();
      if (!alive) return;
      const snapshot = (stored ?? {}) as Partial<TianwenConfig>;
      initialConfigRef.current = snapshot;
      setConfig(snapshot);
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 只改本地草稿：真正的写盘交给 Settings.tsx 的「保存」统一 flush。
  const handleToggle = useCallback((field: 'autoUpload' | 'autoConflictCheck', next: boolean) => {
    setConfig((prev) => ({ ...(prev ?? {}), [field]: next }));
  }, []);

  useImperativeHandle(handleRef, () => createKnowledgeBaseSettingsHandle(
    () => initialConfigRef.current,
    () => config ?? {},
    (next) => {
      initialConfigRef.current = next;
    },
    (proceedAction) => {
      pendingLeaveActionRef.current = proceedAction;
      setShowUnsavedConfirm(true);
    },
  ), [config]);

  // 默认：自动收集开、自动冲突检查关。
  const autoCollect = config?.autoUpload !== false;
  const autoConflictCheck = config?.autoConflictCheck === true;
  // 仅首次加载未完成时禁用；草稿期间开关保持可点（写盘已推迟到「保存」）。
  const disabled = !loaded;

  return (
    <>
      <section className="space-y-2.5">
        <h4 className="px-1 text-xs font-semibold uppercase tracking-wider text-secondary">
          {t('knowledgeBaseGroupTitle')}
        </h4>
        <div className="divide-y divide-border rounded-xl border border-border bg-surface">
          <SettingRow
            title={t('knowledgeBaseAutoCollect')}
            description={t('knowledgeBaseAutoCollectDescription')}
            checked={autoCollect}
            disabled={disabled}
            onToggle={() => handleToggle('autoUpload', !autoCollect)}
          />
          <SettingRow
            title={t('knowledgeBaseAutoConflictCheck')}
            description={t('knowledgeBaseAutoConflictCheckDescription')}
            checked={autoConflictCheck}
            disabled={disabled}
            onToggle={() => handleToggle('autoConflictCheck', !autoConflictCheck)}
          />
        </div>
      </section>

      {/* 未保存确认框：切换标签/关闭设置时会丢掉草稿，先让用户确认。 */}
      {showUnsavedConfirm && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/35 px-4">
          <div className="w-full max-w-sm rounded-2xl bg-background border border-border shadow-modal p-5">
            <h4 className="text-sm font-semibold text-foreground mb-2">
              {t('knowledgeBaseUnsavedTitle')}
            </h4>
            <p className="text-sm text-secondary mb-4">
              {t('knowledgeBaseUnsavedMessage')}
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => {
                  setShowUnsavedConfirm(false);
                  pendingLeaveActionRef.current = null;
                }}
                className="px-4 py-2 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
              >
                {t('knowledgeBaseUnsavedStay')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUnsavedConfirm(false);
                  // 放弃更改：把草稿清回挂载时的初始快照（相当于重新加载），再执行待办导航。
                  setConfig(initialConfigRef.current);
                  const action = pendingLeaveActionRef.current;
                  pendingLeaveActionRef.current = null;
                  action?.();
                }}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-destructive text-destructive-foreground hover:opacity-90 transition-opacity"
              >
                {t('knowledgeBaseUnsavedDiscard')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default KnowledgeBaseSettings;
