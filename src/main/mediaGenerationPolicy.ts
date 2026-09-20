export const MediaGenerationTool = {
  Image: 'lobsterai_image_generate',
  Video: 'lobsterai_video_generate',
} as const;
export type MediaGenerationTool = typeof MediaGenerationTool[keyof typeof MediaGenerationTool];

export const NextclawMediaGenerationTool = {
  Image: 'nextclaw_image_generate',
  Video: 'nextclaw_video_generate',
} as const;

export const MediaGenerationRequestHeader = {
  ContentType: 'Content-Type',
  IdempotencyKey: 'Idempotency-Key',
} as const;

export const buildMediaGenerationRequestHeaders = (
  idempotencyKey: string,
): Record<string, string> => ({
  [MediaGenerationRequestHeader.ContentType]: 'application/json',
  [MediaGenerationRequestHeader.IdempotencyKey]: idempotencyKey,
});

export const MediaGenerationSkillId = {
  QwenImage: 'qwen-image',
  Seedance: 'seedance',
  Seedream: 'seedream',
} as const;
export type MediaGenerationSkillId = typeof MediaGenerationSkillId[keyof typeof MediaGenerationSkillId];

const MEDIA_GENERATION_SKILL_IDS = new Set<string>(Object.values(MediaGenerationSkillId));
const EXPLICIT_SKILL_NEGATION_PATTERN = /(?:不要|别|禁止|避免|无需|不必|不使用|不用|不调用|do not|don't|without)(?:\s*(?:使用|用|调用|选择|use|call|select))?\s*$/i;

const normalizeMediaToolName = (value: string): string => value.trim().toLowerCase();

export const isImageMediaGenerationTool = (tool: string): boolean => {
  const normalized = normalizeMediaToolName(tool);
  return normalized === MediaGenerationTool.Image || normalized === NextclawMediaGenerationTool.Image;
};

export const isVideoMediaGenerationTool = (tool: string): boolean => {
  const normalized = normalizeMediaToolName(tool);
  return normalized === MediaGenerationTool.Video || normalized === NextclawMediaGenerationTool.Video;
};

export const getMediaGenerationToolKind = (tool: string): 'image' | 'video' | null => {
  if (isImageMediaGenerationTool(tool)) return 'image';
  if (isVideoMediaGenerationTool(tool)) return 'video';
  return null;
};

export const MediaGenerationAction = {
  Generate: 'generate',
} as const;
export type MediaGenerationAction = typeof MediaGenerationAction[keyof typeof MediaGenerationAction];

export const MediaSelectionMode = {
  Auto: 'auto',
  Image: 'image',
  Video: 'video',
  None: 'none',
} as const;
export type MediaSelectionMode = typeof MediaSelectionMode[keyof typeof MediaSelectionMode];

export const MediaGenerationGateReason = {
  MediaNotEnabled: 'MEDIA_NOT_ENABLED',
  WrongMediaType: 'WRONG_MEDIA_TYPE',
} as const;
export type MediaGenerationGateReason = typeof MediaGenerationGateReason[keyof typeof MediaGenerationGateReason];

export type MediaSelectionState = {
  mode: MediaSelectionMode;
  modelId?: string;
  modelName?: string;
  imageModelId?: string;
  videoModelId?: string;
};

export const isMediaGenerationSkillId = (skillId: string): boolean =>
  MEDIA_GENERATION_SKILL_IDS.has(skillId.trim().toLowerCase());

export const resolveExplicitMediaGenerationSkillIds = (input: {
  prompt?: string;
  skillFilter?: readonly string[];
}): MediaGenerationSkillId[] => {
  const explicitSkillIds = new Set<MediaGenerationSkillId>();

  for (const skillId of input.skillFilter ?? []) {
    const normalized = skillId.trim().toLowerCase();
    if (isMediaGenerationSkillId(normalized)) {
      explicitSkillIds.add(normalized as MediaGenerationSkillId);
    }
  }

  const normalizedPrompt = input.prompt?.toLowerCase() ?? '';
  for (const skillId of Object.values(MediaGenerationSkillId)) {
    let matchIndex = normalizedPrompt.indexOf(skillId);
    while (matchIndex >= 0) {
      const prefix = normalizedPrompt.slice(Math.max(0, matchIndex - 24), matchIndex);
      if (!EXPLICIT_SKILL_NEGATION_PATTERN.test(prefix)) {
        explicitSkillIds.add(skillId);
        break;
      }
      matchIndex = normalizedPrompt.indexOf(skillId, matchIndex + skillId.length);
    }
  }

  return [...explicitSkillIds];
};

export const hasActiveMediaGenerationSelection = (
  selection?: MediaSelectionState,
): boolean => Boolean(selection && selection.mode !== MediaSelectionMode.None);

export const resolveMediaExclusiveSkillFilter = (input: {
  skillFilter?: string[];
  agentSkillIds?: string[];
  selection?: MediaSelectionState;
}): string[] | undefined => {
  if (!hasActiveMediaGenerationSelection(input.selection)) {
    return input.skillFilter;
  }

  const effectiveSkillIds = input.skillFilter ?? input.agentSkillIds ?? [];
  if (input.skillFilter?.some(isMediaGenerationSkillId)) {
    return effectiveSkillIds;
  }
  return effectiveSkillIds.filter(skillId => !isMediaGenerationSkillId(skillId));
};

export type MediaGenerationGateResult =
  | { allowed: true }
  | { allowed: false; reason: MediaGenerationGateReason; message: string };

export const resolveMediaGenerationGate = (input: {
  action: string;
  tool: string;
  selection?: MediaSelectionState;
}): MediaGenerationGateResult => {
  if (input.action !== MediaGenerationAction.Generate) {
    return { allowed: true };
  }

  if (!input.selection || input.selection.mode === MediaSelectionMode.None) {
    return {
      allowed: false,
      reason: MediaGenerationGateReason.MediaNotEnabled,
      message: 'Tool unavailable: This media generation tool is not available in this session. No media generation model has been selected by the user. Do not retry.',
    };
  }

  if (input.selection?.mode === MediaSelectionMode.Image && isVideoMediaGenerationTool(input.tool)) {
    return {
      allowed: false,
      reason: MediaGenerationGateReason.WrongMediaType,
      message: 'Video generation is not available. The user selected an image generation model for this turn.',
    };
  }

  if (input.selection?.mode === MediaSelectionMode.Video && isImageMediaGenerationTool(input.tool)) {
    return {
      allowed: false,
      reason: MediaGenerationGateReason.WrongMediaType,
      message: 'Image generation is not available. The user selected a video generation model for this turn.',
    };
  }

  return { allowed: true };
};
