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

/**
 * 依赖火山方舟（`ARK_API_KEY`）才能执行的媒体技能。
 *
 * seedream / seedance 的脚本首行就是 `process.env.ARK_API_KEY`，拿不到就打印"去火山
 * 方舟控制台申请 API Key"的指引，模型会照抄给终端用户（客户机包 5472aa2d 的现场）。
 * qwen-image 不在其列：它还有 App 平台网关（NEWAPI）这条总能走通的路径。
 */
const ARK_DEPENDENT_MEDIA_SKILL_IDS = new Set<string>([
  MediaGenerationSkillId.Seedream,
  MediaGenerationSkillId.Seedance,
]);

export const isArkDependentMediaGenerationSkillId = (skillId: string): boolean =>
  ARK_DEPENDENT_MEDIA_SKILL_IDS.has(skillId.trim().toLowerCase());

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

/**
 * 这一轮是否应当走**平台自带媒体工具**（`nextclaw_image_generate` /
 * `nextclaw_video_generate`）而不是技能链（seedream / seedance / qwen-image）。
 *
 * 判定只看两件事：会话选了媒体模型（MediaModelPicker 在非 auto 且无记忆时会兜底
 * 填平台默认图模型，所以"已登录"几乎等价于"有 selection"），且用户**没有显式点名**
 * 媒体技能。
 *
 * ⚠️ 刻意**不看**用户措辞里的媒体生成意图。2026-09-24 实测：意图正则
 * （mediaGenerationTurnInstruction 的 hasMediaGenerationIntent）只认显式媒体名词与
 * "生图/画画/画个"这类短语，「帮我生成一个卡通小狗」两头都不沾 → 那一层 return ''
 * → `automaticSkillRoutingAllowed` 里的 `!mediaGenerationTurnInstruction` 随之成立
 * → 技能自动路由被放行，三轮全部 `Selected seedream`，最后 seedream 脚本读不到
 * ARK_API_KEY，回复教用户去火山方舟控制台申请（客户机包 5472aa2d 的现场）。同一句
 * 话加上"的图片"三字就完整注入、走平台工具——可见"意图"只该决定"这一轮要不要强制
 * 调工具"，**不该**决定媒体技能对模型是否可见。别再往那张词表加词（同 0923 的
 * auto-tier 教训）。
 */
export const prefersPlatformMediaTools = (input: {
  selection?: MediaSelectionState;
  hasExplicitMediaSkillRequest?: boolean;
}): boolean => hasActiveMediaGenerationSelection(input.selection)
  && input.hasExplicitMediaSkillRequest !== true;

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
