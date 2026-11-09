import { useEffect, useRef, useState } from 'react';

/**
 * 语义状态行最短存活（2026-11-09）：真机埋点实测轻任务里「正在读取文件」
 * 类 label 只存活 10-20ms——工具毫秒级返回、尾部立刻跳回 thinking，语义
 * 文案被瞬间顶掉，人眼根本捕获不到。上游 LobsterAI 靠长任务形态天然给足
 * 窗口，抄过来必须补这道防抖：新 label 出现后至少挂 holdMs，期间数据侧
 * 跳变（label 变 null 或换档）不生效，到点后跟踪当前值。
 *
 * 释放路径不受 hold 拦截：流式结束（isStreaming=false）立即清空——turn
 * 收尾时状态行由终态档接管，不残留过期文案；同值刷新不重置计时。
 * turn 内换 label（如「正在读取文件」→「正在写入文件」）：新 label 立即
 * 上屏并重新计时——切换本身就是信息，压着旧文案 2 秒反而骗人。
 */
export const useMinHoldLabel = (
  label: string | null,
  isStreaming: boolean,
  holdMs: number,
): { label: string | null } => {
  const [heldLabel, setHeldLabel] = useState<string | null>(null);
  const holdUntilRef = useRef<number>(0);

  useEffect(() => {
    // 流式结束立即释放：终态档（失败/完成）不该被 hold 拖住。
    if (!isStreaming) {
      holdUntilRef.current = 0;
      setHeldLabel(null);
      return;
    }

    // 空值且不在 hold 窗口内：直接跟 null。
    const now = Date.now();
    if (label === null) {
      if (now >= holdUntilRef.current) {
        setHeldLabel(null);
      }
      return;
    }

    // 新值（含同值刷新）：立即上屏。hold 只在「从有值变空」时拦截——
    // 数据侧的 label 消失（尾部跳回 thinking）不代表这事没在做。
    if (label !== heldLabel) {
      holdUntilRef.current = now + holdMs;
    }
    setHeldLabel(label);
    return;
  }, [label, isStreaming, holdMs, heldLabel]);

  // null 期需要到点回 null：挂一个到期的定时器。
  useEffect(() => {
    if (heldLabel === null || isStreaming === false) return undefined;
    const remaining = holdUntilRef.current - Date.now();
    if (label === null && remaining > 0) {
      const timeoutId = window.setTimeout(() => setHeldLabel(null), remaining);
      return () => window.clearTimeout(timeoutId);
    }
    return undefined;
  }, [label, heldLabel, isStreaming]);

  return { label: heldLabel };
};
