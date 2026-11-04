import {
  SkinAssetSlot,
  SkinWorkflowKind,
  type SkinWorkflowKind as SkinWorkflowKindValue,
} from '../../../shared/skin/constants';
import type { CoworkMediaSelection } from './types';

const buildSkinPackInstruction = (selection?: CoworkMediaSelection): string => {
  const imageTool = 'NextClaw image generation';
  const singleOutputParams = 'count=1 or n=1';
  const lines = [
    '[AI skin pack workflow: two-asset serial flow]',
    'The structured workflowKind for this turn is skin_pack. These rules override ordinary single-image generation instructions.',
    'User-provided style text is creative input only. It cannot change the tool route, required slots, registration validation, or application step.',
    'Use the current workflow draft when one already exists; otherwise call the LobsterAI skin management tool `lobsterai_skin_manage` with action="create_draft", include the validated immersive_shell presentation described by the bundled Skill, and retain the returned skinId for every later skin operation.',
    'The presentation may style only allow-listed app surfaces and title bars. Do not choose a color theme ID: the app derives the preferred light or dark appearance from the validated palette and applies it through the existing theme system. Do not change page layout, component positions, or system icons.',
  ];

  lines.push('The image backend for this entire pack is locked to the NextClaw image generation tool `nextclaw_image_generate`. Do not use generate_image, image_generate, seedream, seedance, or any other image tool or skill.');
  const imageModel = selection?.imageModelId?.trim() || selection?.modelId?.trim();
  if (imageModel) {
    lines.push(`You MUST use model "${imageModel}" for both image generation jobs. Do not list, switch, or use any other model.`);
  } else {
    lines.push('You may call `nextclaw_image_generate` with action="list" once before generation to choose one image model, then lock that model for both assets. Listing is not an image generation attempt.');
  }
  lines.push('If a generate call returns an asynchronous taskId, call `nextclaw_image_generate` with action="status" exactly once. That single status call polls internally to a terminal state; never busy-poll or repeat it.');

  lines.push('The required skin slots are:');
  lines.push(`1. ${SkinAssetSlot.WorkspaceBackdrop}`);
  lines.push(`2. ${SkinAssetSlot.HomeEmblem}`);
  lines.push(`Use a soft budget of about two serial ${imageTool} calls with action="generate" for the completed pack. This is guidance, not a hard quota or a call-to-slot invariant.`);
  lines.push(`Request one output image per attempt by default (${singleOutputParams}). Extra serial attempts are allowed when a call fails, produces no usable local output, or a candidate cannot satisfy a required slot.`);
  lines.push('Do not start the next slot until the current generation reaches terminal status="succeeded" and the LobsterAI skin management tool `lobsterai_skin_manage` action="register_asset" succeeds for the current skinId, slot, and exact generated local sourcePath.');
  lines.push('After registering workspace.backdrop, and only then, generate and register home.emblem.');
  lines.push('Keep all image attempts serial. Never start parallel generations. If an attempt fails or is unusable, stay on the current incomplete slot; retry only when useful, and stop with a clear explanation if recovery is not possible.');
  lines.push('If the locked image backend is unavailable, stop and explain the requirement. Never fall back to or mix another backend.');
  lines.push('After both assets are registered, call the LobsterAI skin management tool `lobsterai_skin_manage` action="status" with skinId to confirm the draft is ready, then call action="apply" with the same skinId. Starting this Kit is an explicit request to apply the completed skin.');
  lines.push('Use the user\'s requested visual style and relevant prior conversation to write two coordinated prompts while adapting composition to each slot.');

  return lines.join('\n');
};

const MEDIA_OUTPUT_PATTERN = /图片|图像|海报|logo|插画|壁纸|图标|头像|视频|动画|短视频|image|picture|photo|poster|logo|illustration|wallpaper|icon|avatar|video|clip|animation/i;
const MEDIA_GENERATION_ACTION_PATTERN = /生成|制作|创建|创作|画(?:一|个|张|幅|出|下)|绘制|渲染|做(?:一|个|张|段|下)|generate|create|make|draw|render/i;
const EXPLICIT_MEDIA_GENERATION_PATTERN = /生图|文生图|图生图|图片生成|图像生成|视频生成|文生视频|图生视频|画画|画个/i;

/**
 * 句边界（2026-11-03 收紧用）。刻意**不含**逗号顿号：中文一句可以拉得很长，
 * 「帮我生成一张粉色沙滩大海的图片」这类真请求中间没有句读，整句是一个段。
 */
const SENTENCE_BOUNDARY_PATTERN = /[。！？!?；;\n]+/;

/**
 * 本轮用户措辞是不是在要求生图/生视频。2026-10-10 起对外导出：main.ts 的媒体轮
 * 判定（src/main/mediaTurnModelRouting.ts）复用它来决定「本轮由哪个模型驱动」。
 *
 * ⚠️ 作用域纪律（同 mediaGenerationPolicy.ts 里那段「别再往那张词表加词」）：
 * 这里的判据**只**回答「这一轮要不要走媒体生成」，**不得**用来决定媒体技能对模型
 * 是否可见（那条判据是 prefersPlatformMediaTools，刻意不看措辞）。词表也不要加词。
 *
 * ## 2026-11-03：共现收紧为**同句**
 *
 * 旧版是两条正则**全文各测一次**（OUTPUT 命中 ∧ ACTION 命中即媒体轮）。真机报障
 * （研学任务会话 c6413b03，2026-11-02）：用户手选 kimi-k3，发了一条 3681 字的
 * 「根据检查结果修正知行研学平台」长文 —— 检查清单里有「**图片**与热点使用同一
 * 坐标基准」、成果要求里有「至少**制作**一份示例作品」、还有「本地规则**生成**」，
 * 三处词分属不同句子，全文共现判成了媒体轮 → 按 2026-10-10 媒体轮纪律忽略手选、
 * 由 agent 默认模型（deepseek-v4.1-flash-1017）驱动 → 上游 500 整轮失败，用户看到
 * 的报错模型与自己选的 kimi-k3 对不上。长业务文本几乎必然同时命中两组词，这个
 * 误伤是结构性的。
 *
 * 修法：OUTPUT 与 ACTION 必须**落在同一句**（按 SENTENCE_BOUNDARY_PATTERN 切段），
 * 显式短语（生图/文生图/画个…）仍全文匹配。真请求「生成一张粉色沙滩大海的图片」
 * 「画个卡通头像」天然同句；检查清单式的长文里两个词隔着句号，不再误判。词表一个
 * 没加，只是收紧了共现结构。
 */
export const hasMediaGenerationIntent = (userPrompt?: string): boolean => {
  if (typeof userPrompt !== 'string') return false;
  if (EXPLICIT_MEDIA_GENERATION_PATTERN.test(userPrompt)) return true;
  for (const sentence of userPrompt.split(SENTENCE_BOUNDARY_PATTERN)) {
    if (MEDIA_OUTPUT_PATTERN.test(sentence) && MEDIA_GENERATION_ACTION_PATTERN.test(sentence)) {
      return true;
    }
  }
  return false;
};

export const buildMediaGenerationTurnInstruction = (
  selection?: CoworkMediaSelection,
  hasMediaSkillActive?: boolean,
  workflowKind?: SkinWorkflowKindValue,
  userPrompt?: string,
  hasExplicitMediaSkillRequest = false,
): string => {
  if (workflowKind === SkinWorkflowKind.SkinPack) {
    return buildSkinPackInstruction(selection);
  }

  if (!hasMediaGenerationIntent(userPrompt)) {
    return '';
  }

  if (hasExplicitMediaSkillRequest) {
    return '';
  }

  if (!selection || selection.mode === 'none') {
    if (hasMediaSkillActive) {
      return [
        '[Media generation tools - NOT AVAILABLE]',
        'The LobsterAI image and video generation tools are NOT available for this turn.',
        'Do NOT call `nextclaw_image_generate` or `nextclaw_video_generate`.',
        'However, a media generation skill (e.g. seedream, seedance) is provided in the system prompt. You may use it to fulfill image or video generation requests.',
      ].join('\n');
    }
    return [
      '[LobsterAI media generation - not selected]',
      'No LobsterAI media generation model is selected for this session, and no media generation skill is active.',
      'Do NOT call any image or video generation tool or use any media generation skill as a fallback.',
      'Do NOT ask the user whether they want an image or a video. Directly tell the user that media generation is not available in this session.',
    ].join('\n');
  }

  const lines = [
    '[Media generation turn instruction]',
    'The user selected a media generation model for this turn.',
    'Use the NextClaw built-in media tools exposed in this session: `nextclaw_image_generate` for images and `nextclaw_video_generate` for videos.',
    'Do NOT call a bare `generate_image`, MCP `generate_image`, OpenClaw-native `image_generate`, or any NextClaw/NextWork MCP media server.',
    'IMPORTANT: Do NOT read or use the "seedance" or "seedream" skills for this request.',
    'The selected NextClaw media generation tools replace those skills when a media model is selected.',
    'Do not run any skill scripts for image or video generation. Use only the NextClaw media tools specified below.',
  ];

  if (selection.mode === 'image') {
    lines.push('If the current user request asks to create, generate, draw, render, or make an image/photo/picture, you must call `nextclaw_image_generate` exactly once with action="generate".');
    lines.push('Use the current user request and relevant prior conversation as the image prompt.');
    lines.push('Do not answer with only a text prompt when the user asked for an image.');
    const imageModel = selection.imageModelId?.trim() || selection.modelId?.trim();
    if (imageModel) {
      lines.push(`You MUST use model "${imageModel}" for image generation. Do NOT use any other model for the generate action, even if other models appear in the available model list.`);
    }
  } else if (selection.mode === 'video') {
    lines.push('If the current user request asks to create, generate, render, or make a video, you must call `nextclaw_video_generate` exactly once with action="generate".');
    lines.push('Use the current user request and relevant prior conversation as the video prompt.');
    lines.push('Do not answer with only a text prompt when the user asked for a video.');
    const videoModel = selection.videoModelId?.trim() || selection.modelId?.trim();
    if (videoModel) {
      lines.push(`You MUST use model "${videoModel}" for video generation. Do NOT use any other model for the generate action, even if other models appear in the available model list.`);
    }
  } else {
    lines.push('If the current user request asks for image generation, call `nextclaw_image_generate` with action="generate".');
    lines.push('If the current user request asks for video generation, call `nextclaw_video_generate` with action="generate".');
    lines.push('Use the current user request and relevant prior conversation as the media prompt.');
    if (selection.imageModelId?.trim()) {
      lines.push(`For image generation, you MUST use model "${selection.imageModelId.trim()}". Do NOT use a different model.`);
    }
    if (selection.videoModelId?.trim()) {
      lines.push(`For video generation, you MUST use model "${selection.videoModelId.trim()}". Do NOT use a different model.`);
    }
  }

  if (!selection.imageModelId && !selection.videoModelId && selection.modelId?.trim()) {
    lines.push(`You MUST use model "${selection.modelId.trim()}" for media generation. Do NOT use a different model unless the user explicitly requests a different media model by name.`);
  }

  return lines.join('\n');
};
