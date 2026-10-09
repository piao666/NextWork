import './skinPresentation.css';

import React, { type CSSProperties,useEffect, useRef, useState } from 'react';

import type { SkinPresentation } from '../../../shared/skin/presentation';
import { useSkin } from '../../providers/SkinProvider';
import { ThemeServiceEvent } from '../../services/theme';
import {
  isSkinPresentationSuppressed,
  type SkinPresentationSuppression,
  suppressActiveSkinPresentation,
  synchronizeSkinPresentationSuppression,
} from './skinPresentationSuppression';

type SkinPresentationStyle = CSSProperties & Record<`--lobster-skin-${string}`, string>;

export const buildSkinPresentationStyle = (
  presentation: SkinPresentation,
): SkinPresentationStyle => ({
  '--lobster-skin-canvas': presentation.palette.canvas,
  '--lobster-skin-panel': presentation.palette.panel,
  '--lobster-skin-panel-raised': presentation.palette.panelRaised,
  '--lobster-skin-accent': presentation.palette.accent,
  '--lobster-skin-accent-foreground': presentation.palette.accentForeground,
  '--lobster-skin-accent-alt': presentation.palette.accentAlt,
  '--lobster-skin-foreground': presentation.palette.foreground,
  '--lobster-skin-muted': presentation.palette.muted,
  '--lobster-skin-border': presentation.palette.border,
  '--lobster-skin-focus-x': `${(presentation.art?.focusX ?? 0.5) * 100}%`,
  '--lobster-skin-focus-y': `${(presentation.art?.focusY ?? 0.5) * 100}%`,
});

interface SkinPresentationScopeProps extends React.HTMLAttributes<HTMLDivElement> {
  enabled: boolean;
}

const SkinPresentationScope: React.FC<SkinPresentationScopeProps> = ({
  children,
  enabled,
  style,
  ...props
}) => {
  const { activeSkin } = useSkin();
  const activeSkinId = activeSkin?.id ?? null;
  const [suppression, setSuppression] = useState<SkinPresentationSuppression>({
    activeSkinId,
    suppressedSkinId: null,
  });
  const activeSkinIdRef = useRef(activeSkinId);
  activeSkinIdRef.current = activeSkinId;

  // A default-theme selection can finish before the skin IPC refresh reaches
  // this provider. Suppress the old presentation immediately so stale skin
  // colors cannot remain on the shell during that handoff.
  useEffect(() => {
    const handleDefaultThemeChanged = () => {
      if (!activeSkinIdRef.current) return;
      setSuppression(state => suppressActiveSkinPresentation({
        ...state,
        activeSkinId: activeSkinIdRef.current,
      }));
    };

    window.addEventListener(ThemeServiceEvent.DefaultChanged, handleDefaultThemeChanged);
    return () => window.removeEventListener(ThemeServiceEvent.DefaultChanged, handleDefaultThemeChanged);
  }, []);

  useEffect(() => {
    setSuppression(state => synchronizeSkinPresentationSuppression(state, activeSkinId));
  }, [activeSkinId]);

  const isSkinActive = enabled && Boolean(activeSkin) && !isSkinPresentationSuppressed(suppression);
  const presentation = isSkinActive
    ? activeSkin?.presentation
    : undefined;

  return (
    <div
      {...props}
      data-skin-active={isSkinActive ? 'true' : undefined}
      data-skin-presentation={presentation?.mode}
      style={presentation ? { ...style, ...buildSkinPresentationStyle(presentation) } : style}
    >
      {children}
    </div>
  );
};

export default SkinPresentationScope;
