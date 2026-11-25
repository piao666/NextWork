import type { Artifact } from '../../types/artifact';

export const ArtifactPreviewActionSource = {
  ConversationArtifactCard: 'conversation_artifact_card',
} as const;
export type ArtifactPreviewActionSource = typeof ArtifactPreviewActionSource[keyof typeof ArtifactPreviewActionSource];

export function reportArtifactPreviewAction(options: {
  actionType: string;
  source: ArtifactPreviewActionSource;
  artifact?: Artifact | null;
  params?: Record<string, string | number | boolean | null | undefined>;
}): void {
  console.debug('[ArtifactAnalytics] preview action', options.actionType, options.source, options.artifact?.type);
}
