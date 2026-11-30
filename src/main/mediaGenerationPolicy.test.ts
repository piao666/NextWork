import { expect, test } from 'vitest';

import {
  buildMediaGenerationRequestHeaders,
  MediaGenerationGateReason,
  MediaGenerationRequestHeader,
  MediaGenerationSkillId,
  MediaGenerationTool,
  MediaSelectionMode,
  resolveEffectiveMediaModel,
  resolveExplicitMediaGenerationSkillIds,
  resolveMediaExclusiveSkillFilter,
  resolveMediaGenerationGate,
} from './mediaGenerationPolicy';

test('builds authenticated media request protocol headers with an idempotency key', () => {
  expect(buildMediaGenerationRequestHeaders('request-id')).toEqual({
    [MediaGenerationRequestHeader.ContentType]: 'application/json',
    [MediaGenerationRequestHeader.IdempotencyKey]: 'request-id',
  });
});

test('media generation gate blocks generate without selection or explicit model', () => {
  expect(resolveMediaGenerationGate({
    action: 'generate',
    tool: MediaGenerationTool.Image,
  })).toEqual({
    allowed: false,
    reason: MediaGenerationGateReason.MediaNotEnabled,
    message: 'Tool unavailable: This media generation tool is not available in this session. No media generation model has been selected by the user. Do not retry.',
  });
});

test('media generation gate blocks generate with explicit model but no UI selection', () => {
  expect(resolveMediaGenerationGate({
    action: 'generate',
    tool: MediaGenerationTool.Image,
  })).toEqual({
    allowed: false,
    reason: MediaGenerationGateReason.MediaNotEnabled,
    message: 'Tool unavailable: This media generation tool is not available in this session. No media generation model has been selected by the user. Do not retry.',
  });
});

test('media generation gate allows generate when UI selection is present', () => {
  expect(resolveMediaGenerationGate({
    action: 'generate',
    tool: MediaGenerationTool.Image,
    selection: { mode: MediaSelectionMode.Image, modelId: 'doubao-seedream-5-0-260128' },
  })).toEqual({ allowed: true });
});

test('media generation gate blocks wrong media type from selected turn model', () => {
  const result = resolveMediaGenerationGate({
    action: 'generate',
    tool: MediaGenerationTool.Image,
    selection: { mode: MediaSelectionMode.Video, modelId: 'doubao-seedance-2-0-260128' },
  });
  expect(result.allowed).toBe(false);
  if (result.allowed) return;
  expect(result.reason).toBe(MediaGenerationGateReason.WrongMediaType);
  // 2026-09-28 文案契约：不许静默替代，必须把选择权交回用户。旧文案只说
  // "not available"，模型于是自行将就 —— 用户要视频却拿到一张 PNG
  // （主日志 2026-09-28 20:17）。这三条是这次修复的关键约束，改文案时别丢。
  expect(result.message).toContain('ask_user');
  expect(result.message).toContain('Never change the media model yourself');
  expect(result.message).toContain('do not call nextclaw_video_generate as a replacement');
});

test('media generation gate allows the video tool when the selection carries a video model', () => {
  // 2026-09-28：MediaModelPicker 会用服务端下发的默认模型（isDefaultVideo）把
  // 缺的那一侧补进 selection，这就是「先走默认」。补上之后本轮就该**直接跑**，
  // 而不是先弹卡片问用户 —— 现场那轮 selection 只有图、视频侧空着，这里硬拒，
  // 模型才自己退化成出了张 PNG。
  expect(resolveMediaGenerationGate({
    action: 'generate',
    tool: MediaGenerationTool.Video,
    selection: {
      mode: MediaSelectionMode.Image,
      modelId: 'wan2.7-image-pro',
      imageModelId: 'wan2.7-image-pro',
      videoModelId: 'doubao-seedance-2-0-260128',
    },
  })).toEqual({ allowed: true });
});

test('media generation gate stops asking the user to pick when only one model exists', () => {
  // 视频模型当前只有一个（doubao-seedance-2-0-260128），所以"让用户选"是伪选择：
  // 唯一可用时只说会切过去、请用户确认；多个可用时才逐个列出来。
  const result = resolveMediaGenerationGate({
    action: 'generate',
    tool: MediaGenerationTool.Video,
    selection: { mode: MediaSelectionMode.Image, modelId: 'wan2.7-image-pro', imageModelId: 'wan2.7-image-pro' },
  });
  expect(result.allowed).toBe(false);
  if (result.allowed) return;
  expect(result.message).toContain('nextclaw_video_generate with action="list"');
  expect(result.message).toContain('do not ask which one');
  expect(result.message).toContain('list every one of them');
});

test('media selection preserves a media skill explicitly selected for the turn', () => {
  const skillFilter = [
    'docx',
    MediaGenerationSkillId.QwenImage,
  ];

  expect(resolveMediaExclusiveSkillFilter({
    skillFilter,
    selection: { mode: MediaSelectionMode.Image, modelId: 'image-model' },
  })).toBe(skillFilter);
});

test('media selection resolves and filters non-main agent default skills', () => {
  expect(resolveMediaExclusiveSkillFilter({
    agentSkillIds: [MediaGenerationSkillId.Seedream, 'browser-automation'],
    selection: { mode: MediaSelectionMode.Video, modelId: 'video-model' },
  })).toEqual(['browser-automation']);
});

test('media skills remain available when no UI media model is selected', () => {
  const skillFilter = [MediaGenerationSkillId.Seedream];

  expect(resolveMediaExclusiveSkillFilter({ skillFilter })).toBe(skillFilter);
});

test('detects a media skill explicitly named in the user prompt', () => {
  expect(resolveExplicitMediaGenerationSkillIds({
    prompt: '用 qwen-image 这个技能生成一张小猫图片',
  })).toEqual([MediaGenerationSkillId.QwenImage]);
});

test('does not activate a media skill that the user explicitly rejects', () => {
  expect(resolveExplicitMediaGenerationSkillIds({
    prompt: '不要用 qwen-image，直接生成一张小猫图片',
  })).toEqual([]);
});

test('uses the model the user picked over a model name the caller copied from history', () => {
  // 2026-11-17 现场：用户手选 g-image-2 后说「再生成一个机器风格的」（省略
  // "图片"二字）→ 意图判据未命中 → 没注入「必须用 g-image-2」→ 模型从上一轮
  // tool_call 里抄了 qwen-image-2.0-pro。旧规则「显式优先」让这个抄来的名字
  // 顶掉了手选，界面标签显示 qwen。
  // 用户拍板口径：「图片模型是单独的，选择了什么走什么」「视频模型也是一样」。
  expect(resolveEffectiveMediaModel({
    explicitModel: 'qwen-image-2.0-pro',
    selectionModel: 'g-image-2',
  })).toEqual({ model: 'g-image-2', source: 'selection' });
});

test('falls back to the caller-named model when the session has no media selection', () => {
  expect(resolveEffectiveMediaModel({
    explicitModel: 'qwen-image-2.0-pro',
  })).toEqual({ model: 'qwen-image-2.0-pro', source: 'tool' });
});

test('falls back to the session selection when the caller names no model', () => {
  expect(resolveEffectiveMediaModel({
    selectionModel: 'doubao-seedream-5-0-260128',
  })).toEqual({ model: 'doubao-seedream-5-0-260128', source: 'selection' });
});

test('reports no model when neither side names one', () => {
  expect(resolveEffectiveMediaModel({})).toEqual({ model: '', source: 'none' });
  expect(resolveEffectiveMediaModel({ explicitModel: '  ', selectionModel: '' }))
    .toEqual({ model: '', source: 'none' });
});

test('reports the selection as the source when caller and selection agree', () => {
  // 2026-11-17 起 selection 是第一优先级，两端一致时 source 归 selection。
  expect(resolveEffectiveMediaModel({
    explicitModel: 'wan2.7-image-pro',
    selectionModel: 'wan2.7-image-pro',
  })).toEqual({ model: 'wan2.7-image-pro', source: 'selection' });
});
