/**
 * 天问知识库自动入库组件（能力二）。
 *
 * Agent 产出文档落盘后自动调 uploadFile 入库。
 * 成功静默（显示小 toast），失败才提示。
 */

import { CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

interface TianwenUploadPromptProps {
  /** 刚落盘的文件路径。 */
  filePath: string;
  /** 是否已绑定天问。 */
  configured: boolean;
}

type UploadState = 'idle' | 'uploading' | 'done' | 'error' | 'duplicate' | 'skipped';

const TianwenUploadPrompt: React.FC<TianwenUploadPromptProps> = ({ filePath, configured }) => {
  const [state, setState] = useState<UploadState>('idle');
  const [message, setMessage] = useState('');
  const tianwen = window.electron?.tianwen;

  useEffect(() => {
    if (!filePath || !configured) {
      setState('skipped');
      return;
    }

    let cancelled = false;
    const upload = async () => {
      setState('uploading');
      try {
        const result = await tianwen?.uploadFile(filePath);
        if (cancelled) return;
        if (result?.success) {
          setState(result.duplicate ? 'duplicate' : 'done');
          setMessage(result.message || '');
        } else {
          setState('error');
          setMessage(result?.message || '入库失败');
        }
      } catch (e: any) {
        if (cancelled) return;
        setState('error');
        setMessage(e.message || '入库失败');
      }
    };
    upload();
    return () => { cancelled = true; };
  }, [configured, filePath, tianwen]);

  if (state === 'skipped' || state === 'idle') return null;

  return (
    <div className="flex items-center gap-2 rounded-md bg-neutral-50 px-3 py-1.5 text-xs">
      {state === 'uploading' && (
        <>
          <div className="h-3 w-3 animate-spin rounded-full border border-neutral-300 border-t-blue-500" />
          <span className="text-neutral-500">正在加入知识库...</span>
        </>
      )}
      {state === 'done' && (
        <>
          <CheckCircleIcon className="h-4 w-4 text-green-500" />
          <span className="text-neutral-600">已加入知识库</span>
        </>
      )}
      {state === 'duplicate' && (
        <>
          <CheckCircleIcon className="h-4 w-4 text-neutral-400" />
          <span className="text-neutral-500">文件已存在于知识库（复用）</span>
        </>
      )}
      {state === 'error' && (
        <>
          <ExclamationCircleIcon className="h-4 w-4 text-amber-500" />
          <span className="text-neutral-500">加入知识库失败: {message}</span>
        </>
      )}
    </div>
  );
};

export default TianwenUploadPrompt;
