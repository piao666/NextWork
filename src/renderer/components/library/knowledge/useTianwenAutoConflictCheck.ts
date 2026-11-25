import { useEffect, useState } from 'react';

import type { TianwenConfig } from '../../../../shared/tianwen/constants';

/**
 * 「设置 → 知识库」的「自动冲突检查」开关（`TianwenConfig.autoConflictCheck`）。
 *
 * 关闭时主进程跳过整条入库前流水线（解析 + 事实提取 + 比较），文档直接入库 —— 渲染层
 * 据此收敛文案与进度卡。开关可能在设置页被改动：挂载时读一次、窗口重新获得焦点时再读一次；
 * 读取失败保持上一次已知值，不因一次 IPC 失败误判开关状态。返回值是归一化后的
 * 布尔值：首次读取完成前为 `undefined`，之后 `autoConflictCheck === true` 才为开。
 */
export function useTianwenAutoConflictCheck(): boolean | undefined {
  const [autoConflictCheck, setAutoConflictCheck] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    const readSwitch = (): void => {
      void (async () => {
        try {
          const config = await window.electron?.tianwen?.getConfig() as Partial<TianwenConfig> | null | undefined;
          if (alive) setAutoConflictCheck(config?.autoConflictCheck === true);
        } catch {
          // 读取失败保持上一次已知值。
        }
      })();
    };
    readSwitch();
    window.addEventListener('focus', readSwitch);
    return () => {
      alive = false;
      window.removeEventListener('focus', readSwitch);
    };
  }, []);

  return autoConflictCheck;
}
