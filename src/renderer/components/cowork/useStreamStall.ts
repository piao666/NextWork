import { useEffect, useState } from 'react';

/**
 * 同一个流签名静默超过 quietMs 即判卡顿。runtime 会把一段思考/回复开着
 * 直到下一个工具开始，而工具调用的参数不流到 UI，所以流静默 = 模型已经
 * 走去调工具了。抄自上游 LobsterAI useStreamStall。
 */
export const useStreamStall = (streamSignature: string | null, quietMs: number): boolean => {
  const [stalledSignature, setStalledSignature] = useState<string | null>(null);
  useEffect(() => {
    if (!streamSignature) return undefined;
    const timeoutId = window.setTimeout(() => setStalledSignature(streamSignature), quietMs);
    return () => window.clearTimeout(timeoutId);
  }, [streamSignature, quietMs]);
  return streamSignature !== null && stalledSignature === streamSignature;
};
