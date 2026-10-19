import React, { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { agentService } from '../../services/agent';
import type { RootState } from '../../store';
import { handleAvatarImgError, resolveAgentImageAvatarSrc } from '../../utils/agentAvatar';

interface RecoverableAgentImageAvatarProps {
  agentId: string;
  icon: string | undefined;
  alt: string;
  className: string;
  style?: React.CSSProperties;
}

const RecoverableAgentImageAvatar: React.FC<RecoverableAgentImageAvatarProps> = ({
  agentId,
  icon,
  alt,
  className,
  style,
}) => {
  const avatarSrc = resolveAgentImageAvatarSrc(icon);
  const [imageSrc, setImageSrc] = useState(avatarSrc);
  const [imageRetryKey, setImageRetryKey] = useState(0);
  const [pendingRefreshKey, setPendingRefreshKey] = useState<string | null>(null);
  const retriedAvatarRef = useRef<string | null>(null);
  const isAuthLoading = useSelector((state: RootState) => state.auth.isLoading);
  const isLoggedIn = useSelector((state: RootState) => (
    state.auth.isLoggedIn || state.login.isLoggedIn
  ));

  useEffect(() => {
    setImageSrc(avatarSrc);
    retriedAvatarRef.current = null;
  }, [avatarSrc]);

  useEffect(() => {
    if (!pendingRefreshKey || isAuthLoading) return;

    const currentAvatarKey = `${agentId}:${avatarSrc}`;
    if (pendingRefreshKey !== currentAvatarKey) {
      setPendingRefreshKey(null);
      return;
    }

    setPendingRefreshKey(null);
    if (!isLoggedIn) return;

    void agentService.refreshMarketAgentAvatar(agentId).then((refreshed) => {
      if (!refreshed) return;
      setImageSrc(avatarSrc);
      setImageRetryKey(value => value + 1);
    });
  }, [agentId, avatarSrc, isAuthLoading, isLoggedIn, pendingRefreshKey]);

  return (
    <img
      key={imageRetryKey}
      src={imageSrc}
      alt={alt}
      className={className}
      style={style}
      draggable={false}
      onError={(event) => {
        const fallbackSrc = handleAvatarImgError(event.currentTarget.src);
        if (imageSrc === fallbackSrc) return;

        setImageSrc(fallbackSrc);
        const avatarKey = `${agentId}:${avatarSrc}`;
        if (retriedAvatarRef.current === avatarKey) return;
        retriedAvatarRef.current = avatarKey;
        setPendingRefreshKey(avatarKey);
      }}
    />
  );
};

export default RecoverableAgentImageAvatar;
