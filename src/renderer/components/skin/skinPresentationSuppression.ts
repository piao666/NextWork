export interface SkinPresentationSuppression {
  activeSkinId: string | null;
  suppressedSkinId: string | null;
}

export const suppressActiveSkinPresentation = (
  state: SkinPresentationSuppression,
): SkinPresentationSuppression => ({
  ...state,
  suppressedSkinId: state.activeSkinId,
});

export const synchronizeSkinPresentationSuppression = (
  state: SkinPresentationSuppression,
  activeSkinId: string | null,
): SkinPresentationSuppression => ({
  activeSkinId,
  suppressedSkinId: state.suppressedSkinId === activeSkinId
    ? state.suppressedSkinId
    : null,
});

export const isSkinPresentationSuppressed = (
  state: SkinPresentationSuppression,
): boolean => Boolean(
  state.activeSkinId
  && state.suppressedSkinId === state.activeSkinId,
);
