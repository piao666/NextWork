export interface FileListPreviewTabRestoreState {
  isPanelOpen: boolean;
  storedOpen: boolean | undefined;
  hasArtifactPreviewTabs: boolean;
}

/**
 * Component-local special tabs are lost when CoworkSessionDetail remounts,
 * while the per-session panel and artifact tabs remain in Redux. Restore the
 * file-list tab only when no stored preference or artifact tab can explain the
 * still-open panel.
 */
export const resolveFileListPreviewTabOpen = ({
  isPanelOpen,
  storedOpen,
  hasArtifactPreviewTabs,
}: FileListPreviewTabRestoreState): boolean => (
  storedOpen ?? (isPanelOpen && !hasArtifactPreviewTabs)
);
