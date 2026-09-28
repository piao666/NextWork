/**
 * 直连通道的客户端打字机。
 *
 * 引擎路径的逐字观感来自引擎把 token 逐个推回来；直连是主进程直接吃上游
 * SSE，首轮回复几乎整段同时抵达渲染层 —— 用户看到的是"等半天，然后一下子
 * 蹦出来一整个"（2026-09-15 反馈，要求恢复逐字效果）。
 *
 * 这里把"已到达"与"已显示"解耦：到达多少都先入队，再按帧节奏放出。
 * 放出速率刻意略高于模型吐字速度 —— 既能保证逐字观感，又不会让显示永远追
 * 在模型后面（积压越多放得越快，最终一定收敛到完整文本）。
 */

/** 每个节拍放出的字数（约 60 拍/秒）。 */
const BASE_CHARS_PER_TICK = 2;
/** 单拍放出上限：积压极多时也不至于整段瞬移。 */
const MAX_CHARS_PER_TICK = 6;
/** 积压超过这个字数开始加速。 */
const BACKLOG_ACCELERATION_THRESHOLD = 24;
/** 节拍间隔（ms）。用定时器而非 rAF：后台标签页里 rAF 会停摆，定时器不会。 */
const TICK_INTERVAL_MS = 16;

export type TypewriterSink = (visibleText: string) => void;

export interface DirectTypewriter {
  /** 告知当前完整目标文本（已到达的全部内容）。 */
  push(fullText: string): void;
  /** 立即放出全部剩余文本（流结束/出错时收敛，避免留下半截显示）。 */
  flush(): void;
  /** 停止调度，释放定时器。 */
  stop(): void;
  /** 当前已放出的文本（测试用）。 */
  getVisibleText(): string;
}

export function createDirectTypewriter(sink: TypewriterSink, initialText = ''): DirectTypewriter {
  let targetChars = Array.from(initialText);
  let visibleLength = targetChars.length;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const charsForThisTick = (backlog: number): number => {
    if (backlog <= BACKLOG_ACCELERATION_THRESHOLD) {
      return BASE_CHARS_PER_TICK;
    }
    // 积压越多放得越快：/4 让显示速度随积压线性拉开，但受上限约束。
    return Math.min(MAX_CHARS_PER_TICK, Math.ceil(backlog / 4));
  };

  // tick 与 schedule 相互引用，都用函数声明以便提升。
  function tick(): void {
    timer = null;
    const backlog = targetChars.length - visibleLength;
    if (backlog <= 0) {
      return;
    }
    visibleLength += charsForThisTick(backlog);
    sink(targetChars.slice(0, visibleLength).join(''));
    if (visibleLength < targetChars.length) {
      schedule();
    }
  }

  function schedule(): void {
    if (timer !== null) return;
    timer = setTimeout(tick, TICK_INTERVAL_MS);
  }

  return {
    push(fullText: string) {
      // 目标文本可能比上一次短（上游重发/纠偏），回退显示位置避免越界。
      targetChars = Array.from(fullText);
      if (visibleLength > targetChars.length) {
        visibleLength = targetChars.length;
        sink(targetChars.slice(0, visibleLength).join(''));
      }
      schedule();
    },
    flush() {
      clearTimer();
      if (visibleLength !== targetChars.length) {
        visibleLength = targetChars.length;
        sink(targetChars.slice(0, visibleLength).join(''));
      }
    },
    stop() {
      clearTimer();
    },
    getVisibleText() {
      return targetChars.slice(0, visibleLength).join('');
    },
  };
}
