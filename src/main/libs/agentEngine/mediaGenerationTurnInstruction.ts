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
    'Use the current workflow draft when one already exists; otherwise call the NextWork skin management tool `lobsterai_skin_manage` with action="create_draft", include the validated immersive_shell presentation described by the bundled Skill, and retain the returned skinId for every later skin operation.',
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
  lines.push('Do not start the next slot until the current generation reaches terminal status="succeeded" and the NextWork skin management tool `lobsterai_skin_manage` action="register_asset" succeeds for the current skinId, slot, and exact generated local sourcePath.');
  lines.push('After registering workspace.backdrop, and only then, generate and register home.emblem.');
  lines.push('Keep all image attempts serial. Never start parallel generations. If an attempt fails or is unusable, stay on the current incomplete slot; retry only when useful, and stop with a clear explanation if recovery is not possible.');
  lines.push('If the locked image backend is unavailable, stop and explain the requirement. Never fall back to or mix another backend.');
  lines.push('After both assets are registered, call the NextWork skin management tool `lobsterai_skin_manage` action="status" with skinId to confirm the draft is ready, then call action="apply" with the same skinId. Starting this Kit is an explicit request to apply the completed skin.');
  lines.push('Use the user\'s requested visual style and relevant prior conversation to write two coordinated prompts while adapting composition to each slot.');

  return lines.join('\n');
};

const MEDIA_OUTPUT_PATTERN = /图片|图像|照片|海报|logo|插画|壁纸|图标|头像|视频|动画|短视频|image|picture|photo|poster|logo|illustration|wallpaper|icon|avatar|video|clip|animation/i;
const MEDIA_GENERATION_ACTION_PATTERN = /生成|制作|创建|创作|画(?:一|个|张|幅|出|下)|绘制|渲染|做(?:一|个|张|段|下)|generate|create|make|draw|render/i;
const EXPLICIT_MEDIA_GENERATION_PATTERN = /生图|文生图|图生图|图片生成|图像生成|视频生成|文生视频|图生视频|画画|画个/i;

/**
 * 图示类交付物（2026-11-10 新增）。中文里「画/绘制」同时覆盖「画一张图」和
 * 「画一个流程图」，但后者的产物是 mermaid / SVG 文本，跟生图无关。
 *
 * 判据看命中词**附近**（前 6 / 后 12 字）有没有图示名词：「登录**流程图**」这类
 * 定语结构两侧都要能看到。只在这类位置生效，不影响「画个卡通头像」。
 */
const DIAGRAM_OUTPUT_PATTERN = /流程图|架构图|时序图|泳道图|状态图|关系图|类图|拓扑图|思维导图|脑图|甘特图|组织架构图|用例图|活动图|ER\s*图|flowchart|diagram|mind\s*map/i;

/** 命中位置是否属于图示类交付物（自身 / 前文定语 / 后接中心词 三者之一）。 */
const isDiagramMention = (sentence: string, start: number, end: number): boolean => {
  const before = sentence.slice(Math.max(0, start - 6), start);
  const after = sentence.slice(end, Math.min(sentence.length, end + 12));
  return DIAGRAM_OUTPUT_PATTERN.test(sentence.slice(start, end))
    || DIAGRAM_OUTPUT_PATTERN.test(before)
    || DIAGRAM_OUTPUT_PATTERN.test(after);
};

/**
 * 句边界（2026-11-03 收紧用）。刻意**不含**逗号顿号：中文一句可以拉得很长，
 * 「帮我生成一张粉色沙滩大海的图片」这类真请求中间没有句读，整句是一个段。
 */
const SENTENCE_BOUNDARY_PATTERN = /[。！？!?；;\n]+/;

/**
 * 子句边界（2026-11-10 新增，仅用于「这个媒体名词算不算生成请求」）。
 *
 * 与 SENTENCE_BOUNDARY_PATTERN 分工：**共现**仍按句判（11-03 的决定不变），
 * 这里的细分只回答两个局部的语义问题 —— 媒体名词是否被否定、媒体名词后面
 * 要的到底是不是文字。
 */
const CLAUSE_BOUNDARY_PATTERN = /[，,、]/;

/**
 * 本地否定词（2026-11-10）。出现在媒体名词**同一子句且位于其之前**时，这个词
 * 不是生成请求，而是否定句的宾语。
 *
 * 单字「别」刻意不用（「区别」「特别」「告别」全中），只收「别+动词」的固定搭配。
 *
 * 「也」是长否定列句的标记（「不要生成文件，**也不要**调用图片生成模型」）：
 * 中文里并列否定常常省掉第二个否定词，用「也/并/且」承接。它只在子句以
 * 「不要/不」开头时才算否定标记，见 isNegatedMention。
 */
const NEGATION_PATTERN = /不要|不用|不必|无需|无须|不需要|禁止|切勿|请勿|别(?:生成|画|做|用|调|给)|don'?t|do\s+not|without|no\s+need/i;

/** 并列承接标记：与前一个否定子句连着说时补上否定语义。 */
const NEGATION_CONTINUATION_PATTERN = /^(?:也|并|且|还|再)/;

/**
 * 文本交付物名词（2026-11-10）。媒体名词出现在这里只是定语，用户真正要的是
 * 文字成品 —— 「视频的**提示词**」「海报的**文案**」「视频号的运营**方案**」。
 *
 * 刻意锚定在媒体名词之后紧跟的位置（最多隔一个 6 字以内的「…的」定语短语），
 * 不做子句内任意匹配：否则「生成一张图片**作为文章配图**」会把真请求一起豁免掉。
 */
const TEXT_DELIVERABLE_PATTERN = /^\s*(?:[^，,、。！？!?\s]{0,6}的)?\s*(?:提示词|prompts?\b|prompt\b|文案|脚本|大纲|标题|字幕|描述词|咒语|画面描述|方案|总结|报告|教程|规划|清单|分析|复盘|纪要|课程|文章|推文|口播)/i;

/** 子句起点（含 CLAUSE_BOUNDARY_PATTERN 之后）。 */
const clauseStartAt = (sentence: string, pos: number): number => {
  let start = 0;
  for (let i = 0; i < pos; i += 1) {
    if (CLAUSE_BOUNDARY_PATTERN.test(sentence[i])) start = i + 1;
  }
  return start;
};

/** 子句终点（下一个 CLAUSE_BOUNDARY_PATTERN 之前，或句末）。 */
const clauseEndAt = (sentence: string, from: number): number => {
  for (let i = from; i < sentence.length; i += 1) {
    if (CLAUSE_BOUNDARY_PATTERN.test(sentence[i])) return i;
  }
  return sentence.length;
};

/** 该子句内（到 pos 为止）是否带否定词。 */
const clauseHasNegationBefore = (sentence: string, clauseStart: number, pos: number): boolean =>
  NEGATION_PATTERN.test(sentence.slice(clauseStart, pos));

/** 该位置的媒体名词是否落在本子句的否定辖域里。 */
const isNegatedMention = (sentence: string, start: number): boolean => {
  const clauseStart = clauseStartAt(sentence, start);
  if (clauseHasNegationBefore(sentence, clauseStart, start)) return true;
  // 并列否定承接：「不要生成文件，也不要调用图片生成模型」的上一子句已带否定。
  // 只认紧邻的上一子句，且本子句以承接标记开头 —— 「也/并」在这一层几乎只用于
  // 接续前面的否定或同向陈述，不会把真请求（「也生成一张海报」）判成否定句，
  // 因为那种写法前面必然没有否定词。
  if (!NEGATION_CONTINUATION_PATTERN.test(sentence.slice(clauseStart))) return false;
  const previousClauseEnd = Math.max(0, clauseStart - 1);
  if (previousClauseEnd <= 0) return false;
  const previousClauseStart = clauseStartAt(sentence, previousClauseEnd - 1);
  return clauseHasNegationBefore(sentence, previousClauseStart, previousClauseEnd);
};

/** 该媒体名词之后（到本子句末）要的是不是文字成品。 */
const isTextDeliverableMention = (sentence: string, end: number): boolean =>
  TEXT_DELIVERABLE_PATTERN.test(sentence.slice(end, clauseEndAt(sentence, end)));

/**
 * 句内是否存在**有效**的媒体名词命中：被否定、属于图示类、或后接文本交付物
 * 的一律不算，继续看下一个命中（同一句里可能还有一处真请求）。
 *
 * 只判单句 —— 跨句共现早在 11-03 就被禁掉了，这里补齐的是「同句但语义上
 * 并不是在要图/要视频」的那一半。
 */
const hasValidMention = (sentence: string, pattern: RegExp): boolean => {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const matcher = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(sentence)) !== null) {
    if (match[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    const start = match.index;
    const end = start + match[0].length;
    if (isNegatedMention(sentence, start)) continue;
    if (isDiagramMention(sentence, start, end)) continue;
    if (isTextDeliverableMention(sentence, end)) continue;
    return true;
  }
  return false;
};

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
 *
 * ## 2026-11-10：同句之内再排除三类**语义非请求**
 *
 * 同句共现仍不够 —— 又出了两例真机报障（同一周、同一个用户路径）：
 *
 *   1. 「请直接在当前对话中画一个用户登录流程图，**不要**生成文件，也**不要调用
 *      **图片生成模型。」用户明确**拒绝**生图，判据却因为这句否定把自己判进媒体轮，
 *      手选 qwen3.8-max 被换成 deepseek-v4.1-flash-1017（会话 f0def795，14:43 那轮）。
 *   2. 「帮我生成两只小狗对话的**视频的提示词**」交付物是**文本**，不是视频；手选
 *      xjyh-ds-flash 同样被换掉（会话 23f81336，10:55 那轮）。
 *
 * 所以命中一个媒体名词后，还要问两句：**它是不是被否定的？它后面要的是不是文字？**
 * 任一成立，这次命中作废，继续找下一个名词（句子整体仍可能命中另一处真请求）。
 *
 * 同时补第 3 条：中途图（流程图 / 架构图 / 思维导图）是 mermaid 或代码，不是生图，
 * 而中文都用「画/绘制」—— 原判据必然把它们当生图。这类词现在归入
 * DIAGRAM_OUTPUT_PATTERN，不再算媒体名词。
 *
 * 还有一处必须一起改：**显式短语不再是免检捷径**。原实现先全文匹配
 * EXPLICIT_MEDIA_GENERATION_PATTERN 并直接 return true，于是报障原文里的
 * 「图片生成」绕过了上面全部豁免 —— 光加豁免不改这条，案例 2 依然误判。
 *
 * 关于「不加词」的纪律：媒体名词表（MEDIA_OUTPUT_PATTERN）和动作词表一个字没动；
 * 新增的三张表是否定词、文本交付物名词、图示名词，管的是**排除**，不是扩大命中面。
 *
 * 误判方向的取舍：这一层只会让**假阳性更少**。假阴性（真媒体轮没认出来）的代价
 * 是手选模型驱动、跑不了时报错重试；假阳性（现状）的代价是用户手选被无声无视，
 * 三周内报了三次。
 */
export const hasMediaGenerationIntent = (userPrompt?: string): boolean => {
  if (typeof userPrompt !== 'string') return false;
  for (const sentence of userPrompt.split(SENTENCE_BOUNDARY_PATTERN)) {
    // 显式短语走同一套语义排除：报障原文「不要调用**图片生成**模型」正是从
    // 这条捷径漏过去的（`图片生成` 命中 EXPLICIT，绕开了全部豁免）。
    if (hasValidMention(sentence, EXPLICIT_MEDIA_GENERATION_PATTERN)) return true;
    if (!MEDIA_GENERATION_ACTION_PATTERN.test(sentence)) continue;
    if (hasValidMention(sentence, MEDIA_OUTPUT_PATTERN)) return true;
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
        'The NextWork image and video generation tools are NOT available for this turn.',
        'Do NOT call `nextclaw_image_generate` or `nextclaw_video_generate`.',
        'However, a media generation skill (e.g. seedream, seedance) is provided in the system prompt. You may use it to fulfill image or video generation requests.',
      ].join('\n');
    }
    return [
      '[NextWork media generation - not selected]',
      'No NextWork media generation model is selected for this session, and no media generation skill is active.',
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

  // 2026-12-03 诊断包 014df178（Win 测试机 1.2.1，「生成一个5M的图片」）：同一轮里
  // 出现两张图。排查结论是模型为凑够「约 5MB」在同一 run 内主动调了两次 generate
  // （2048×1152 得 3.57MB → 量完不够 → 2560×1440 得 5.23MB），不是客户端重驱，
  // 也不是落盘丢名或去重失效。当时的指令只有「exactly once」，没有说「结果不满足
  // 用户要求时怎么办」，模型就自行再生成一张来凑数——每次都真实扣额度。
  // 所以把「一次」的边界写清楚：用户要一张就只生成一次，参数一次给全；不达标时
  // 交付现有结果并说明差距；只有调用报错、用户要多张、或用户明确要求重做才可再生成。
  // 2026-12-07 诊断包 336e8fdb（Win 测试机 1.2.2，「给我一张5M的图片」）：模型只调了
  // 一次生成（3.98MB），但转而用 PIL 把这张图放大 1.14 倍另存为第二个文件（5.00MB）
  // 并用 MEDIA 行交付。界面上工具结果卡和交付文件卡各显示一张，用户看到的仍是
  // 「两张图」。「只生成一次」管的是调用次数，管不住模型写出一个新的交付文件，所以
  // 把约束补到交付文件个数上。
  // ⚠️ 同一包的另一处漏判：这两轮都没注入本指令（「照片」当时不在媒体名词表里、
  // 「给我一张…的图片」没有动作词），模型其实没看到过下面这些规则。词表已补「照片」；
  // 「给我…」这类无动作词的追加要求仍未覆盖（见 hasMediaGenerationIntent 头注）。
  const buildSingleDeliveryRules = (kind: 'image' | 'video') => [
    `Generate more than one ${kind} in the same turn ONLY when the first call failed with an error, the user asked for multiple ${kind}s, or the user explicitly asked you to redo it.`,
    `If a generated ${kind} does not meet a requirement the user stated (for example a target file size or resolution), do NOT generate again to correct it. Do NOT produce a second ${kind} file either by resampling, upscaling, re-saving, changing compression, or converting formats to hit that requirement. Deliver the file the tool returned and state plainly what you got (actual file size and dimensions) and how it differs from the request.`,
    `The user asked for one ${kind}, so the turn must end with exactly one delivered ${kind} file. Do NOT copy, rename, or re-encode the generated ${kind} into another file for delivery; reference the original file path in your final answer.`,
  ];

  if (selection.mode === 'image') {
    lines.push('If the current user request asks to create, generate, draw, render, or make an image/photo/picture, you must call `nextclaw_image_generate` exactly once with action="generate" when the user asks for one image. Set every parameter the user cares about (size, aspect ratio, quality, output format) in that single call; the file size in MB depends on the image content and cannot be hit by retrying.');
    lines.push(...buildSingleDeliveryRules('image'));
    lines.push('Use the current user request and relevant prior conversation as the image prompt.');
    lines.push('Use the current user request and relevant prior conversation as the image prompt.');
    lines.push('Do not answer with only a text prompt when the user asked for an image.');
    const imageModel = selection.imageModelId?.trim() || selection.modelId?.trim();
    if (imageModel) {
      lines.push(`You MUST use model "${imageModel}" for image generation. Do NOT use any other model for the generate action, even if other models appear in the available model list.`);
    }
  } else if (selection.mode === 'video') {
    lines.push('If the current user request asks to create, generate, render, or make a video, you must call `nextclaw_video_generate` exactly once with action="generate" when the user asks for one video. Set every parameter the user cares about (duration, aspect ratio, resolution) in that single call.');
    // 2026-12-03 诊断包 902972c1（Win 测试机 1.2.1，「生成4秒小猫捉鱼的视频」）：模型把
    // 时长写成了 `duration: 4`，而工具的参数名是 `durationSeconds`。写进提示词的
    // 「4秒短片」不会让上游按 4 秒出片，上游用了默认的约 5 秒；模型最后还照着用户
    // 的要求回答「时长4秒」。所以点名参数名，并要求按工具返回的实际时长汇报。
    lines.push('When the user states a video length, pass it with the argument `durationSeconds` (for example `durationSeconds: 4` for 4 seconds). Do NOT use `duration` or any other argument name, and do NOT rely on mentioning the length in the prompt text alone.');
    lines.push('When you report a finished video, state the duration exactly as the tool result reports it under "Actual duration". If the tool says the actual duration differs from what the user asked for, tell the user the actual duration and that it differs; never repeat the requested duration as if it were the actual one.');
    lines.push(...buildSingleDeliveryRules('video'));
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
