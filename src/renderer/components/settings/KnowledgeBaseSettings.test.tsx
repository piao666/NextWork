import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { TianwenConfig } from '../../../shared/tianwen/constants';
import KnowledgeBaseSettings, {
  computePendingChanges,
  createKnowledgeBaseSettingsHandle,
} from './KnowledgeBaseSettings';

// i18n 返回 key 本身：断言就能直接盯住用了哪几个文案槽位。
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

/**
 * [回归锁] 设置 → 知识库：开关必须走「草稿 → 保存」，点「取消」不得落盘。
 *
 * 此前 onToggle 直接调 `window.electron.tianwen.configure`，导致点「取消」也把改动写盘。
 *
 * 说明：本仓库测试跑在 node 环境（无 jsdom / testing-library），`renderToStaticMarkup`
 * 不会挂载 ref、也不会执行 effect，无法用 DOM 点击驱动组件；因此这里直接覆盖组件导出的
 * 草稿逻辑（与 handle 同一份实现），并断言渲染期不产生任何 `tianwen.configure` 调用。
 */
describe('KnowledgeBaseSettings（设置 → 知识库：草稿/提交）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('computePendingChanges 只返回相对初始快照发生变化的字段', () => {
    expect(computePendingChanges({}, {})).toBeNull();
    expect(
      computePendingChanges(
        { autoUpload: true, autoConflictCheck: false },
        { autoUpload: true, autoConflictCheck: false },
      ),
    ).toBeNull();
    expect(
      computePendingChanges(
        { autoUpload: true, autoConflictCheck: false },
        { autoUpload: false, autoConflictCheck: false },
      ),
    ).toEqual({ autoUpload: false });
    expect(
      computePendingChanges(
        { autoUpload: true, autoConflictCheck: false },
        { autoUpload: false, autoConflictCheck: true },
      ),
    ).toEqual({ autoUpload: false, autoConflictCheck: true });
  });

  test('computePendingChanges 用两侧 key 并集：草稿缺字段（删除）也算变化', () => {
    // 初始有 autoConflictCheck、草稿没有：属于删除，必须被检测到。
    const removed = computePendingChanges(
      { autoUpload: true, autoConflictCheck: true },
      { autoUpload: true },
    );
    expect(removed).not.toBeNull();
    expect(Object.keys(removed ?? {})).toEqual(['autoConflictCheck']);
    expect(Object.prototype.hasOwnProperty.call(removed, 'autoConflictCheck')).toBe(true);
  });

  test('切换开关只改草稿，getPendingChanges 如实反映；resetDirty 后清空', () => {
    const configure = vi.fn();
    vi.stubGlobal('window', {
      electron: { tianwen: { getConfig: vi.fn(async () => ({})), configure } },
    });

    const state: { initial: Partial<TianwenConfig>; draft: Partial<TianwenConfig> } = {
      initial: {},
      draft: {},
    };
    const handle = createKnowledgeBaseSettingsHandle(
      () => state.initial,
      () => state.draft,
      (next) => {
        state.initial = next;
      },
      () => {},
    );

    expect(handle.getPendingChanges()).toBeNull();

    // 打开「自动冲突检查」：只更新草稿，绝不写盘。
    state.draft = { ...state.draft, autoConflictCheck: true };
    expect(handle.getPendingChanges()).toEqual({ autoConflictCheck: true });
    expect(configure).not.toHaveBeenCalled();

    // 关掉「自动收集」（默认开）。
    state.draft = { ...state.draft, autoUpload: false };
    expect(handle.getPendingChanges()).toEqual({ autoConflictCheck: true, autoUpload: false });
    expect(configure).not.toHaveBeenCalled();

    // 保存成功后 resetDirty：初始快照推进到草稿，pending 归零。
    handle.resetDirty();
    expect(handle.getPendingChanges()).toBeNull();
    expect(configure).not.toHaveBeenCalled();
  });

  test('guardLeave：无草稿放行；有草稿弹确认、拦截导航，放弃后执行待办', () => {
    const state: { initial: Partial<TianwenConfig>; draft: Partial<TianwenConfig> } = {
      initial: { autoUpload: true },
      draft: { autoUpload: true },
    };
    // showLeaveConfirm 只把待办动作暂存起来，模拟确认框；点「放弃更改」时才执行。
    let pendingAction: (() => void) | null = null;
    const handle = createKnowledgeBaseSettingsHandle(
      () => state.initial,
      () => state.draft,
      (next) => {
        state.initial = next;
      },
      (proceedAction) => {
        pendingAction = proceedAction;
      },
    );

    // 无草稿：不拦截、不弹框，调用方直接导航。
    let navigated = 0;
    expect(handle.guardLeave(() => { navigated += 1; })).toBe(false);
    expect(navigated).toBe(0);
    expect(pendingAction).toBeNull();

    // 有草稿：拦截导航并弹确认框，此时绝不执行待办。
    state.draft = { ...state.draft, autoConflictCheck: true };
    expect(handle.guardLeave(() => { navigated += 1; })).toBe(true);
    expect(pendingAction).not.toBeNull();
    expect(navigated).toBe(0);

    // 点「放弃更改」：执行暂存的待办导航。
    (pendingAction as unknown as () => void)();
    expect(navigated).toBe(1);
  });

  test('渲染期不写入 tianwen.configure（开关只改本地草稿）', () => {
    const configure = vi.fn();
    vi.stubGlobal('window', {
      electron: { tianwen: { getConfig: vi.fn(async () => ({ autoUpload: true })), configure } },
    });

    const html = renderToStaticMarkup(<KnowledgeBaseSettings />);

    expect(configure).not.toHaveBeenCalled();
    expect(html).toContain('knowledgeBaseAutoCollect');
    expect(html).toContain('knowledgeBaseAutoConflictCheck');
  });
});
