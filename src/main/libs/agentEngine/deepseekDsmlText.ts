/**
 * DeepSeek DSML 文本过滤（app 侧直连通道专用）。
 *
 * DeepSeek v4 系模型在工具语境下会用 DSML 文本表达工具调用，而不是走标准
 * tool_calls 字段，形如 `<标记+tool_calls>` / `<标记+invoke name="Bash">`，
 * 其中的标记是三种竖线形态之一（|DSML|、｜DSML｜、｜｜DSML｜｜，见下方常量）。
 *
 * 引擎侧有一份孪生实现（openclaw/packages/ai/src/transports/deepseek-text-filter.ts），
 * 由 `compat.thinkingFormat === "deepseek"` 打开（openai-completions-stream.ts:107）。
 * 但直连通道是主进程自己发的裸 /v1/chat/completions 请求，根本不经过引擎的
 * transport，所以那边修好了也管不到这里 —— 2026-09-15 实测：引擎启动窗口期的
 * assistant 气泡里直接显示出整段 DSML 标记。
 *
 * 这里逐字对齐引擎版的行为：跨 chunk 缓冲可能被切断的标记前缀，块内文本一律
 * 不显示，流结束时未闭合的块整体丢弃。
 */

/** 与引擎版 deepseek-dsml-grammar.ts 保持一致的三种竖线形态。 */
const DSML_MARKERS = ['|DSML|', '｜DSML｜', '｜｜DSML｜｜'];

const DSML_KINDS = ['tool_use_error', 'tool_calls', 'tool_call', 'function_calls'] as const;

const DSML_OPEN_TOKENS = DSML_MARKERS.flatMap((marker) =>
  DSML_KINDS.map((kind) => `<${marker}${kind}>`),
);
const MAX_OPEN_TOKEN_LEN = Math.max(...DSML_OPEN_TOKENS.map((token) => token.length));

export interface DsmlTextFilter {
  /** 送入一个流式增量，返回可以安全显示的文本（可能为空串）。 */
  push(chunk: string): string;
  /** 流结束：吐出剩余正常文本，丢弃未闭合的 DSML 块。 */
  flush(): string;
}

const findEarliestToken = (text: string): { index: number; token: string } | null => {
  let best: { index: number; token: string } | null = null;
  for (const token of DSML_OPEN_TOKENS) {
    const index = text.indexOf(token);
    if (index !== -1 && (!best || index < best.index)) {
      best = { index, token };
    }
  }
  return best;
};

/**
 * 保留最长的、可能是某个开标记前缀的后缀，让普通正文不必等缓冲。
 * 例：buffer 以 "<｜DS" 结尾时保留它 —— 下一个 chunk 可能补成 "<｜DSML｜tool_calls>"。
 */
const longestOpenPrefixSuffixLength = (text: string): number => {
  const maxLength = Math.min(text.length, MAX_OPEN_TOKEN_LEN - 1);
  for (let length = maxLength; length > 0; length--) {
    const suffix = text.slice(text.length - length);
    if (DSML_OPEN_TOKENS.some((token) => token.startsWith(suffix))) {
      return length;
    }
  }
  return 0;
};

export function createDsmlTextFilter(): DsmlTextFilter {
  let buffer = '';
  // 只有与开标记配对的闭标记才能结束当前被吞掉的块。
  let closeToken: string | undefined;

  const consume = (final: boolean): string => {
    let output = '';

    while (buffer) {
      if (closeToken) {
        const closeIndex = buffer.indexOf(closeToken);
        if (closeIndex !== -1) {
          buffer = buffer.slice(closeIndex + closeToken.length);
          closeToken = undefined;
          continue;
        }
        // 保留可能是闭标记前缀的尾巴；final 时整块丢弃（未闭合 = 模型没说完整）。
        const keep = final ? 0 : Math.min(buffer.length, closeToken.length - 1);
        buffer = buffer.slice(buffer.length - keep);
        if (final) {
          closeToken = undefined;
        }
        return output;
      }

      const open = findEarliestToken(buffer);
      if (open) {
        output += buffer.slice(0, open.index);
        buffer = buffer.slice(open.index + open.token.length);
        closeToken = open.token.replace('<', '</');
        continue;
      }

      if (final) {
        output += buffer;
        buffer = '';
        return output;
      }

      const keep = longestOpenPrefixSuffixLength(buffer);
      const emitLength = buffer.length - keep;
      if (emitLength <= 0) {
        return output;
      }
      output += buffer.slice(0, emitLength);
      buffer = buffer.slice(emitLength);
      return output;
    }
    return output;
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      return consume(false);
    },
    flush() {
      return consume(true);
    },
  };
}