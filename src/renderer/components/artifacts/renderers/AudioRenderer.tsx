import React, { useCallback } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';

const t = (key: string) => i18nService.t(key);

interface AudioRendererProps {
  artifact: Artifact;
}

/**
 * 音频产物的面板内容。不做内置播放器：面板里只给一句说明 + 「用系统播放器打开」
 * 入口，真正的播放交给系统默认应用（与视频「内置预览不支持时」的回退一致）。
 */
const AudioRenderer: React.FC<AudioRendererProps> = ({ artifact }) => {
  const handleOpen = useCallback(() => {
    const filePath = artifact.filePath;
    if (!filePath) return;
    void window.electron.shell.openPath(filePath).then(result => {
      if (!result?.success) {
        console.error('Failed to open audio file:', filePath, result?.error);
      }
    });
  }, [artifact.filePath]);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-sm text-muted">{t('artifactAudioOpenWithSystem')}</p>
      <button
        type="button"
        onClick={handleOpen}
        className="cursor-pointer rounded-md border border-border bg-surface px-4 py-1.5 text-sm text-foreground transition-colors hover:bg-surface-hover"
      >
        {t('artifactOpenWithApp')}
      </button>
    </div>
  );
};

export default AudioRenderer;
