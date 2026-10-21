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
 * 判定只看两件事：会话选了媒体模型（MediaModelPicker 在没有手选记忆时会兜底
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

export type MediaModelResolutionSource = 'tool' | 'selection' | 'none';

/**
 * 这一轮最终用哪个媒体模型：**调用方显式点名的优先，selection 只做兜底**。
 *
 * 2026-10-21 之前是反过来的 —— selection 无条件覆盖显式模型（那时代码里有个
 * `selectedModelSource='selection-override'`）。现场（客户机包 d3131d3d，1.0.4 测试档）：
 * nextppt 技能的设计是让生图模型**逐字画出整页中文**，技能为此点名
 * `qwen-image-2.0-pro`（中文长文本能逐字写对），被覆盖成
 * `doubao-seedream-5-0-260128` 之后 8 页幻灯片中文全糊 ——「内部领导」→「内部各表」、
 * 「10分钟」→「100分钟」、印章里是自造字，客户报「字符展示错乱、可读性差」。
 *
 * 那一轮的 `selectionMode` 是 `auto`，按本文件 `prefersPlatformMediaTools` 的注释，
 * auto 下的模型是 MediaModelPicker「没有手选记忆时兜底填的平台默认图模型」
 * （服务端 isDefaultImage），**不是用户选的**。拿一个没人选过的默认值去否决技能里
 * 写死的模型，就是这轮乱码的直接原因。
 *
 * 同提示词 A/B 实测（2026-10-21，唯一变量是模型）：`qwen-image-2.0` 与
 * `qwen-image-2.0-pro` 全部逐字正确，`doubao-seedream-5-0-260128` 整页错字。
 *
 * 别再让 selection 覆盖显式模型：被顶掉的那个往往是技能为某项能力（这里是中文文本
 * 准确性）特意选的。用户手选模型仍然生效 —— 只是不在"调用方已经点名了另一个模型"时。
 */
export const resolveEffectiveMediaModel = (input: {
  explicitModel?: string;
  selectionModel?: string;
}): { model: string; source: MediaModelResolutionSource } => {
  const explicit = input.explicitModel?.trim() ?? '';
  if (explicit) return { model: explicit, source: 'tool' };
  const fromSelection = input.selectionModel?.trim() ?? '';
  if (fromSelection) return { model: fromSelection, source: 'selection' };
  return { model: '', source: 'none' };
};

export type MediaGenerationGateResult =
  | { allowed: true }
  | { allowed: false; reason: MediaGenerationGateReason; message: string };

/**
 * selection 里"这一媒体类型"有没有可用的模型。
 *
 * 优先读显式的 `imageModelId` / `videoModelId` —— MediaModelPicker 用服务端下发的
 * 默认模型（isDefaultImage / isDefaultVideo）把对侧补进去时，补的就是这两个字段。
 * 只有 `mode` 正好等于该类型时才退回 `modelId`（更早的单类型形态里 `modelId` 就是它）。
 * `auto` 不走这里，它在 gate 里直接放行。
 */
const selectionHasMediaModel = (
  selection: MediaSelectionState,
  mediaType: 'image' | 'video',
): boolean => {
  const sideModelId = mediaType === 'image' ? selection.imageModelId : selection.videoModelId;
  if (sideModelId?.trim()) return true;
  const modeMatches = mediaType === 'image'
    ? selection.mode === MediaSelectionMode.Image
    : selection.mode === MediaSelectionMode.Video;
  return modeMatches && Boolean(selection.modelId?.trim());
};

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

  // auto 模式两侧都带（MediaModelPicker 的 buildMediaSelection 拼的就是
  // imageModelId + videoModelId），两个工具都放行 —— 行为保持不变。
  if (input.selection.mode === MediaSelectionMode.Auto) {
    return { allowed: true };
  }

  // 2026-09-28：不许静默替代，但也不该"明明能跑却拦着"。
  //
  // 现场：用户说「帮我生成一个韩立 3s 的视频动画」，那一轮 selection 是
  // `{mode:'image', modelId:'wan2.7-image-pro', imageModelId:'', videoModelId:''}`
  // —— 只有图、视频侧空着。这里按 mode 硬拒了视频工具，模型于是退化成调
  // image 工具出了一张 PNG，全程没报错（主日志 2026-09-28 20:17）。
  //
  // 现在分两种：
  //   a) selection 里**带着**目标类型的模型 id → 放行，就用那个模型生成。
  //      MediaModelPicker 会拿服务端下发的默认模型（isDefaultImage /
  //      isDefaultVideo）把对侧补进 selection，这就是「先走默认」；可用模型
  //      只有一个时，用户不会被问任何东西。
  //   b) 确实没有 → 拒，把选择权交回用户（不许换媒体、不许只回文字、不许
  //      自己换模型）。
  // action="list" 不在闸门管辖内（见上方 action !== Generate 的早退），
  // 所以模型可以先列一次可用模型再决定卡片里放什么选项。
  if (isVideoMediaGenerationTool(input.tool) && !selectionHasMediaModel(input.selection, 'video')) {
    return {
      allowed: false,
      reason: MediaGenerationGateReason.WrongMediaType,
      message: 'Video generation is not available: this turn is not armed with a video generation model. '
        + 'Do NOT substitute an image for the video the user asked for — do not call nextclaw_image_generate as a replacement, and do not answer with a text-only prompt. '
        + 'Find out what is available first: call nextclaw_video_generate with action="list". '
        + 'Then hand the choice back to the user with the ask_user tool, in their own language: '
        + 'if nothing is available, tell the user a video model must be added before this can run, and do not offer choices; '
        + 'if exactly one is available, do not ask which one — say you will switch to it, and use ask_user only to confirm the switch; '
        + 'if more than one is available, list every one of them as an ask_user option by its real model name — the user cannot guess what the others are. '
        + 'Never change the media model yourself, and never generate a different kind of media than the user asked for.',
    };
  }

  if (isImageMediaGenerationTool(input.tool) && !selectionHasMediaModel(input.selection, 'image')) {
    return {
      allowed: false,
      reason: MediaGenerationGateReason.WrongMediaType,
      message: 'Image generation is not available: this turn is not armed with an image generation model. '
        + 'Do NOT substitute a video for the image the user asked for — do not call nextclaw_video_generate as a replacement, and do not answer with a text-only prompt. '
        + 'Find out what is available first: call nextclaw_image_generate with action="list". '
        + 'Then hand the choice back to the user with the ask_user tool, in their own language: '
        + 'if nothing is available, tell the user an image model must be added before this can run, and do not offer choices; '
        + 'if exactly one is available, do not ask which one — say you will switch to it, and use ask_user only to confirm the switch; '
        + 'if more than one is available, list every one of them as an ask_user option by its real model name — the user cannot guess what the others are. '
        + 'Never change the media model yourself, and never generate a different kind of media than the user asked for.',
    };
  }

  return { allowed: true };
};
