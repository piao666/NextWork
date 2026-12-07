import { describe, expect, test } from 'vitest';

import { SkinAssetSlot, SkinWorkflowKind } from '../../../shared/skin/constants';
import { buildMediaGenerationTurnInstruction } from './mediaGenerationTurnInstruction';

describe('buildMediaGenerationTurnInstruction', () => {
  test('keeps an ordinary image request to exactly one generation call', () => {
    const instruction = buildMediaGenerationTurnInstruction({
      mode: 'image',
      imageModelId: 'image-model',
    }, false, undefined, '生成一张海报');

    expect(instruction).toContain('exactly once with action="generate"');
    expect(instruction).toContain('nextclaw_image_generate');
    expect(instruction).toContain('Do NOT call a bare `generate_image`');
    expect(instruction).not.toContain('[AI skin pack workflow: strict two-asset transaction]');
    expect(instruction).not.toContain('lobsterai_skin_manage');
  });

  // 2026-12-03 诊断包 014df178：模型为凑「约 5MB」在同一轮主动生成两次。
  test('tells the model not to regenerate an image in the same turn just to hit a stated requirement', () => {
    const instruction = buildMediaGenerationTurnInstruction({
      mode: 'image',
      imageModelId: 'qwen-image-2.0-pro',
    }, false, undefined, '生成一个5M的图片');

    expect(instruction).toContain('exactly once with action="generate" when the user asks for one image');
    expect(instruction).toContain('do NOT generate again to correct it');
    expect(instruction).toContain('actual file size and dimensions');
    expect(instruction).toContain('ONLY when the first call failed with an error, the user asked for multiple images, or the user explicitly asked you to redo it');
    expect(instruction).toContain('cannot be hit by retrying');
    // 2026-12-07 诊断包 336e8fdb：模型没再生成，但把图放大另存为第二个文件交付。
    expect(instruction).toContain('Do NOT produce a second image file either by resampling, upscaling, re-saving, changing compression, or converting formats');
    expect(instruction).toContain('the turn must end with exactly one delivered image file');
    // 皮肤套装走的是另一套两件套流程，不该被这条单件交付规则覆盖。
    expect(instruction).not.toContain('two-asset');
  });

  test('applies the same no-regenerate rule to video generation', () => {
    const instruction = buildMediaGenerationTurnInstruction({
      mode: 'video',
      videoModelId: 'video-model',
    }, false, undefined, '生成一段5秒的视频');

    expect(instruction).toContain('exactly once with action="generate" when the user asks for one video');
    expect(instruction).toContain('do NOT generate again to correct it');
    expect(instruction).toContain('ONLY when the first call failed with an error, the user asked for multiple videos, or the user explicitly asked you to redo it');
    expect(instruction).toContain('Do NOT produce a second video file either by resampling, upscaling, re-saving, changing compression, or converting formats');
    expect(instruction).toContain('the turn must end with exactly one delivered video file');
  });

  // 2026-12-03 诊断包 902972c1：模型把 4 秒写成了 `duration: 4`（参数名应为
  // `durationSeconds`），上游用了默认时长；模型最后还照着用户要求回答「时长4秒」。
  test('names the durationSeconds argument for video length and requires reporting the actual duration', () => {
    const instruction = buildMediaGenerationTurnInstruction({
      mode: 'video',
      videoModelId: 'doubao-seedance-2-0-260128',
    }, false, undefined, '生成4秒小猫捉鱼的视频');

    expect(instruction).toContain('pass it with the argument `durationSeconds`');
    expect(instruction).toContain('Do NOT use `duration` or any other argument name');
    expect(instruction).toContain('under "Actual duration"');
    expect(instruction).toContain('never repeat the requested duration as if it were the actual one');
  });

  test('does not add the video duration argument rule to image generation', () => {
    const instruction = buildMediaGenerationTurnInstruction({
      mode: 'image',
      imageModelId: 'image-model',
    }, false, undefined, '生成一张海报');

    expect(instruction).not.toContain('`durationSeconds`');
  });

  test('does not override an explicitly requested media skill with the built-in tool', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      { mode: 'image', imageModelId: 'g-image-2' },
      true,
      undefined,
      '用 qwen-image 技能生成一张小猫图片',
      true,
    );

    expect(instruction).toBe('');
  });

  test('guides a two-slot serial skin flow without a hard generation quota', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      { mode: 'image', imageModelId: 'image-model' },
      false,
      SkinWorkflowKind.SkinPack,
    );

    const backdropIndex = instruction.indexOf(`1. ${SkinAssetSlot.WorkspaceBackdrop}`);
    const emblemIndex = instruction.indexOf(`2. ${SkinAssetSlot.HomeEmblem}`);

    expect(backdropIndex).toBeGreaterThan(-1);
    expect(emblemIndex).toBeGreaterThan(backdropIndex);
    expect(instruction).toContain('soft budget of about two serial NextClaw image generation calls');
    expect(instruction).toContain('guidance, not a hard quota');
    expect(instruction).toContain('Extra serial attempts are allowed');
    expect(instruction).toContain('action="status" exactly once');
    expect(instruction).toContain('action="register_asset" succeeds');
    expect(instruction).toContain('action="apply" with the same skinId');
    expect(instruction).toContain('Never start parallel generations');
    expect(instruction).not.toContain('you must call `nextclaw_image_generate` exactly once');
  });

  test('keeps the selected image route for a skin workflow without a fixed model', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      undefined,
      false,
      SkinWorkflowKind.SkinPack,
    );

    expect(instruction).toContain('[AI skin pack workflow: two-asset serial flow]');
    expect(instruction).toContain('locked to the NextClaw image generation tool `nextclaw_image_generate`');
    expect(instruction).toContain('choose one image model');
    expect(instruction).toContain('soft budget of about two serial NextClaw image generation calls');
    expect(instruction).toContain('(count=1 or n=1)');
    expect(instruction).toContain('LobsterAI skin management tool `lobsterai_skin_manage`');
    expect(instruction).not.toContain('OpenClaw-native image_generate tool');
    expect(instruction).not.toContain('Media generation tools - NOT AVAILABLE');
  });

  test('uses the selected image route for auto media selection', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      { mode: 'auto', imageModelId: 'image-model' },
      false,
      SkinWorkflowKind.SkinPack,
    );

    expect(instruction).toContain('locked to the NextClaw image generation tool `nextclaw_image_generate`');
    expect(instruction).toContain('model "image-model" for both image generation jobs');
    expect(instruction).not.toContain('OpenClaw-native image_generate tool');
  });

  test('preserves the media-skill fallback when selected tools are unavailable', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      undefined,
      true,
      undefined,
      '生成一张图片',
    );

    expect(instruction).toContain('Media generation tools - NOT AVAILABLE');
    expect(instruction).toContain('You may use it');
  });

  test('guides the model to not ask image-vs-video when no media is selected, no skill active, but the user asks for media', () => {
    const instruction = buildMediaGenerationTurnInstruction(undefined, false, undefined, '帮我生成一张小老鼠的图片');

    expect(instruction).toContain('Do NOT ask the user whether they want an image or a video');
    expect(instruction).toContain('Do NOT call any image or video generation tool');
    expect(instruction).not.toContain('You may use it');
  });

  test('injects nothing for an ordinary conversation when no media is selected', () => {
    const instruction = buildMediaGenerationTurnInstruction(undefined, false, undefined, '今天天气怎么样');

    expect(instruction).toBe('');
  });

  test('injects nothing for an ordinary conversation when an image model preference is selected', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      { mode: 'image', imageModelId: 'image-model' },
      false,
      undefined,
      '今天天气怎么样',
    );

    expect(instruction).toBe('');
  });

  test('injects nothing for an ordinary conversation when a media skill is active', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      undefined,
      true,
      undefined,
      '今天天气怎么样',
    );

    expect(instruction).toBe('');
  });

  test('does not treat media analysis as a generation request', () => {
    const instruction = buildMediaGenerationTurnInstruction(
      { mode: 'image', imageModelId: 'image-model' },
      false,
      undefined,
      '帮我解释一下这张图片的内容',
    );

    expect(instruction).toBe('');
  });
});
