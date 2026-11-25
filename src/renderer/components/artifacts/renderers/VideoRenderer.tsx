import React, { useEffect, useMemo, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';
import { openLocalPathWithToast, revealLocalPathWithToast } from '@/utils/localFileActions';

import { buildVideoSources } from './videoSources';

export { buildLocalFileSrc } from './videoSources';

interface VideoRendererProps {
  artifact: Artifact;
}

const t = (key: string) => i18nService.t(key);

const VideoRenderer: React.FC<VideoRendererProps> = ({ artifact }) => {
  const sources = useMemo(
    () => buildVideoSources(
      artifact.filePath,
      artifact.remoteUrl,
      artifact.content,
      artifact.createdAt,
    ),
    [artifact.content, artifact.createdAt, artifact.filePath, artifact.remoteUrl],
  );
  const [activeSourceIndex, setActiveSourceIndex] = useState(0);
  const [error, setError] = useState(false);
  const [videoAspectRatio, setVideoAspectRatio] = useState<string | undefined>();
  const src = sources[activeSourceIndex] || '';

  useEffect(() => {
    setActiveSourceIndex(0);
    setError(false);
    setVideoAspectRatio(undefined);
  }, [sources]);

  if (!src) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        {t('artifactVideoLoading')}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <div className="text-sm text-muted">
            {t('artifactVideoPreviewUnsupported')}
          </div>
          {artifact.filePath ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition hover:bg-muted"
                onClick={() => void openLocalPathWithToast(artifact.filePath!)}
              >
                {t('artifactOpenLocalVideo')}
              </button>
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition hover:bg-muted"
                onClick={() => void revealLocalPathWithToast(artifact.filePath!)}
              >
                {t('showInFolder')}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center w-full h-full overflow-hidden p-4">
      <video
        key={src}
        src={src}
        controls
        // 预览面板里的视频只用于播放，全屏入口去掉（2026-11-23 用户拍板）。
        // controlsList 在桌面 Chromium 上不生效，真正的隐藏靠 index.css 里的
        // `.artifact-video-preview::-webkit-media-controls-fullscreen-button`。
        controlsList="nofullscreen"
        playsInline
        preload="metadata"
        className="artifact-video-preview block max-w-full max-h-full rounded bg-black object-contain"
        style={videoAspectRatio ? { aspectRatio: videoAspectRatio } : undefined}
        onLoadedMetadata={(event) => {
          const { videoHeight, videoWidth } = event.currentTarget;
          if (videoWidth > 0 && videoHeight > 0) {
            setVideoAspectRatio(`${videoWidth} / ${videoHeight}`);
          }
        }}
        onError={() => {
          if (activeSourceIndex < sources.length - 1) {
            setActiveSourceIndex(index => index + 1);
            return;
          }
          setError(true);
        }}
      />
    </div>
  );
};

export default VideoRenderer;
