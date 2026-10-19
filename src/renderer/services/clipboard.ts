const copyTextFallback = (text: string): boolean => {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);
  return copied;
};

export interface ClipboardCopyOutcome {
  ok: boolean;
  /** 逐级尝试的失败原文，用 ' | ' 拼接；成功时为空串 */
  detail: string;
}

const describeError = (error: unknown): string => (
  error instanceof Error ? error.message : String(error)
);

/**
 * 带失败原因的复制。诊断面板要靠这个把「复制按钮没用」变成一句能看的话 ——
 * 客户机器上点一下没反应、又拿不到任何线索，是没法远程排查的。
 */
export const copyTextToClipboardDetailed = async (text: string): Promise<ClipboardCopyOutcome> => {
  const failures: string[] = [];

  const electronClipboard = window.electron?.clipboard;
  if (electronClipboard?.writeText) {
    try {
      const result = await electronClipboard.writeText(text);
      if (result.success) return { ok: true, detail: '' };
      failures.push(`ipc: ${result.error ?? 'Unknown error'}`);
    } catch (error) {
      failures.push(`ipc: ${describeError(error)}`);
    }
  } else {
    failures.push('ipc: 通道不可用');
  }

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, detail: '' };
    } catch (error) {
      failures.push(`navigator: ${describeError(error)}`);
    }
  } else {
    failures.push('navigator: 不可用');
  }

  try {
    if (copyTextFallback(text)) return { ok: true, detail: '' };
    failures.push('execCommand: 返回 false');
  } catch (error) {
    failures.push(`execCommand: ${describeError(error)}`);
  }

  return { ok: false, detail: failures.join(' | ') };
};

export const copyTextToClipboard = async (text: string): Promise<boolean> => {
  const outcome = await copyTextToClipboardDetailed(text);
  if (!outcome.ok) {
    console.warn('[Clipboard] all copy strategies failed:', outcome.detail);
  }
  return outcome.ok;
};
