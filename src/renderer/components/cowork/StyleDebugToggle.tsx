/**
 * 样式调试的开关状态与悬浮控制条（dev-only）。
 *
 * 一个开关管三件事：
 *   1. 假会话 —— 把对话区换成样式调试假会话（喂给 CoworkView / CoworkSessionDetail）；
 *   2. 假确认请求 —— 三类「需要用户确认」的交互都内联在会话的输入框槽位（提问卡片 /
 *      执行权限卡片 / 计划确认卡片），这里按形态喂假数据（见 CoworkSessionDetail 的
 *      「系统交互槽位」）；
 *   3. 计划确认 —— 它不走权限通道，单给一个开关。
 *
 * 状态放在模块级 store 里（useSyncExternalStore）：App 与 CoworkView 都要读同一份，
 * 各自 useState 会各说各话。关掉开关时全都一起收（都不留残影），生产构建下
 * STYLE_DEBUG_SUPPORTED 为 false —— 既不渲染 UI 也不产出任何假数据。
 */

import React, { useCallback, useMemo, useSyncExternalStore } from 'react';

import type { CoworkPermissionRequest } from '../../types/cowork';
import {
  buildStyleDebugPayload,
  buildStyleDebugPermissionRequest,
  STYLE_DEBUG_PERMISSION_ENTRIES,
  STYLE_DEBUG_STORAGE_KEY,
  STYLE_DEBUG_SUPPORTED,
  StyleDebugBottomState,
  type StyleDebugBottomState as StyleDebugBottomStateValue,
  type StyleDebugPayload,
  type StyleDebugPermissionKind as StyleDebugPermissionKindValue,
} from './styleDebugSession';

const BOTTOM_STATE_STORAGE_KEY = 'cowork.styleDebugBottomState';
const PERMISSION_KIND_STORAGE_KEY = 'cowork.styleDebugPermissionKind';
const PLAN_CONFIRMATION_STORAGE_KEY = 'cowork.styleDebugPlanConfirmation';

const BOTTOM_STATE_LABELS: Array<{ value: StyleDebugBottomStateValue; label: string }> = [
  { value: StyleDebugBottomState.Generating, label: '生成中' },
  { value: StyleDebugBottomState.Executing, label: '执行中' },
  { value: StyleDebugBottomState.EnginePreparing, label: '引擎准备中' },
  { value: StyleDebugBottomState.Completed, label: '已完成' },
  { value: StyleDebugBottomState.Interrupted, label: '中断' },
  { value: StyleDebugBottomState.Error, label: '对话报错' },
];

export interface StyleDebugState {
  enabled: boolean;
  bottomState: StyleDebugBottomStateValue;
  permissionKind: StyleDebugPermissionKindValue | null;
  /**
   * 计划确认卡片（「确认执行 / 调整计划」）。它不走 permission 通道 —— 由
   * draftCollaborationMode + planConfirmation 状态派生，假会话喂不出这套状态，
   * 所以单给一个开关（真链路的判据原样保留，只在开开关时短路成「最新计划」）。
   */
  planConfirmation: boolean;
  /** 开启时给出假会话载荷；关闭（或生产构建）时恒为 null。 */
  payload: StyleDebugPayload | null;
  /** 开启且选了形态时给出假确认请求；否则 null。 */
  permissionRequest: CoworkPermissionRequest | null;
  toggle: () => void;
  setBottomState: (state: StyleDebugBottomStateValue) => void;
  setPermissionKind: (kind: StyleDebugPermissionKindValue | null) => void;
  setPlanConfirmation: (enabled: boolean) => void;
}

// ── 模块级 store ────────────────────────────────────────────────────────────

interface StyleDebugSnapshot {
  enabled: boolean;
  bottomState: StyleDebugBottomStateValue;
  permissionKind: StyleDebugPermissionKindValue | null;
  planConfirmation: boolean;
}

const readStoredValue = (key: string): string | null => {
  if (!STYLE_DEBUG_SUPPORTED) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStoredValue = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 存储不可用时仅本次会话生效。
  }
};

const readInitialSnapshot = (): StyleDebugSnapshot => {
  if (!STYLE_DEBUG_SUPPORTED) {
    return {
      enabled: false,
      bottomState: StyleDebugBottomState.Generating,
      permissionKind: null,
      planConfirmation: false,
    };
  }
  const storedBottom = BOTTOM_STATE_LABELS.find(item => item.value === readStoredValue(BOTTOM_STATE_STORAGE_KEY));
  const storedPermission = STYLE_DEBUG_PERMISSION_ENTRIES.find(
    item => item.kind === readStoredValue(PERMISSION_KIND_STORAGE_KEY),
  );
  return {
    enabled: readStoredValue(STYLE_DEBUG_STORAGE_KEY) === '1',
    bottomState: storedBottom ? storedBottom.value : StyleDebugBottomState.Generating,
    permissionKind: storedPermission ? storedPermission.kind : null,
    planConfirmation: readStoredValue(PLAN_CONFIRMATION_STORAGE_KEY) === '1',
  };
};

let snapshot: StyleDebugSnapshot = readInitialSnapshot();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = (): StyleDebugSnapshot => snapshot;

const updateSnapshot = (patch: Partial<StyleDebugSnapshot>): void => {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach(listener => listener());
};

export function useStyleDebugState(): StyleDebugState {
  const current = useSyncExternalStore(subscribe, getSnapshot);

  const toggle = useCallback(() => {
    const next = !snapshot.enabled;
    // 关掉时把假卡片一并收回：否则调试结束后会留一个点不动的确认卡。
    const patch: Partial<StyleDebugSnapshot> = { enabled: next };
    if (!next) {
      patch.permissionKind = null;
      patch.planConfirmation = false;
    }
    updateSnapshot(patch);
    writeStoredValue(STYLE_DEBUG_STORAGE_KEY, next ? '1' : '0');
    if (!next) {
      writeStoredValue(PERMISSION_KIND_STORAGE_KEY, '');
      writeStoredValue(PLAN_CONFIRMATION_STORAGE_KEY, '0');
    }
  }, []);

  const setBottomState = useCallback((state: StyleDebugBottomStateValue) => {
    updateSnapshot({ bottomState: state });
    writeStoredValue(BOTTOM_STATE_STORAGE_KEY, state);
  }, []);

  const setPermissionKind = useCallback((kind: StyleDebugPermissionKindValue | null) => {
    updateSnapshot({ permissionKind: kind });
    writeStoredValue(PERMISSION_KIND_STORAGE_KEY, kind ?? '');
  }, []);

  const setPlanConfirmation = useCallback((enabled: boolean) => {
    updateSnapshot({ planConfirmation: enabled });
    writeStoredValue(PLAN_CONFIRMATION_STORAGE_KEY, enabled ? '1' : '0');
  }, []);

  const payload = useMemo(
    () => (current.enabled && STYLE_DEBUG_SUPPORTED ? buildStyleDebugPayload(current.bottomState) : null),
    [current.enabled, current.bottomState],
  );

  const permissionRequest = useMemo(
    () => (current.enabled && STYLE_DEBUG_SUPPORTED && current.permissionKind
      ? buildStyleDebugPermissionRequest(current.permissionKind)
      : null),
    [current.enabled, current.permissionKind],
  );

  return {
    enabled: current.enabled,
    bottomState: current.bottomState,
    permissionKind: current.permissionKind,
    planConfirmation: STYLE_DEBUG_SUPPORTED && current.enabled && current.planConfirmation,
    payload,
    permissionRequest,
    toggle,
    setBottomState,
    setPermissionKind,
    setPlanConfirmation,
  };
}

/**
 * 悬浮控制条：一个低调的胶囊开关 +（开启后）三组按钮 —— 假会话的底部状态、
 * 确认卡片的形态、计划确认。刻意做小做淡，避免干扰被调试的样式本身。
 *
 * 锚在右上角（top-24 right-3）：原先写的是 bottom-[612px]（离窗口底部 612px），
 * 窗口一旦矮于 612px 就被顶到视口外面、按钮直接消失；top-24 同时避开 Windows
 * 标题栏那 78px 的窗口按钮区。
 *
 * z-[60] 压过卡片与面板浮层，条本身始终能点。
 * 由 App 渲染（全局唯一一份）。
 */
export const StyleDebugToggle: React.FC<Pick<
  StyleDebugState,
  | 'enabled'
  | 'bottomState'
  | 'permissionKind'
  | 'planConfirmation'
  | 'toggle'
  | 'setBottomState'
  | 'setPermissionKind'
  | 'setPlanConfirmation'
>> = ({
  enabled,
  bottomState,
  permissionKind,
  planConfirmation,
  toggle,
  setBottomState,
  setPermissionKind,
  setPlanConfirmation,
}) => {
  if (!STYLE_DEBUG_SUPPORTED) return null;

  const activePermissionLabel = STYLE_DEBUG_PERMISSION_ENTRIES
    .find(item => item.kind === permissionKind)?.label;

  return (
    <div className="fixed top-24 right-3 z-[60] flex flex-col items-end select-none">
      <button
        type="button"
        onClick={toggle}
        title="仅开发环境可见：把对话区换成样式调试假会话，并可把各类确认卡片按形态铺在输入框位置（切换会话会自动退出调试）"
        className={`rounded-full border px-2.5 py-1 text-[11px] leading-4 shadow-sm backdrop-blur-sm transition-colors ${
          enabled
            ? 'border-primary/40 bg-primary/10 text-primary'
            : 'border-border bg-surface/90 text-muted hover:text-secondary'
        }`}
      >
        样式调试{enabled ? ' · 开' : ''}
        {enabled && activePermissionLabel ? ` · ${activePermissionLabel}` : ''}
      </button>
      {/* 状态面板绝对定位挂在按钮下方：它是 fixed 容器的定位子元素，不进容器高度 ——
          否则面板一撑高，容器的锚边就被撑偏（按钮也跟着看不见）。 */}
      {enabled && (
        <div className="absolute right-0 top-full mt-1.5 flex flex-col items-end gap-1 rounded-lg border border-border bg-surface/95 px-1.5 py-1.5 shadow-sm backdrop-blur-sm">
          <span className="px-1 text-[10px] leading-none text-muted">底部状态</span>
          {BOTTOM_STATE_LABELS.map(item => (
            <button
              key={item.value}
              type="button"
              onClick={() => setBottomState(item.value)}
              className={`w-24 rounded px-1.5 py-0.5 text-[11px] leading-4 transition-colors ${
                bottomState === item.value
                  ? 'bg-primary/10 text-primary'
                  : 'text-secondary hover:bg-surface-raised'
              }`}
            >
              {item.label}
            </button>
          ))}
          <span className="mt-1 px-1 text-[10px] leading-none text-muted">确认卡片</span>
          {STYLE_DEBUG_PERMISSION_ENTRIES.map(item => (
            <button
              key={item.kind}
              type="button"
              onClick={() => setPermissionKind(permissionKind === item.kind ? null : item.kind)}
              title={item.hint}
              className={`w-24 rounded px-1.5 py-0.5 text-left text-[11px] leading-4 transition-colors ${
                permissionKind === item.kind
                  ? 'bg-primary/10 text-primary'
                  : 'text-secondary hover:bg-surface-raised'
              }`}
            >
              {item.label}
            </button>
          ))}
          {/* 计划确认不走权限通道（由协作模式 + 确认状态派生），单独一个开关。 */}
          <button
            type="button"
            onClick={() => setPlanConfirmation(!planConfirmation)}
            title="把假会话里那份计划标成「待确认」，输入框位置换成确认执行 / 调整计划"
            className={`mt-1 w-24 rounded px-1.5 py-0.5 text-left text-[11px] leading-4 transition-colors ${
              planConfirmation
                ? 'bg-primary/10 text-primary'
                : 'text-secondary hover:bg-surface-raised'
            }`}
          >
            计划确认
          </button>
        </div>
      )}
    </div>
  );
};

export default StyleDebugToggle;