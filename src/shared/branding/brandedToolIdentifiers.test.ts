import { describe, expect, test } from 'vitest';

import { replaceBrandedToolIdentifiers } from './brandedToolIdentifiers';

const publicBrand = '\u4f01\u4e1aAI\u5de5\u4f5c\u53f0';

describe('replaceBrandedToolIdentifiers', () => {
  test('maps a registered inline-code tool identifier to its product display name', () => {
    expect(replaceBrandedToolIdentifiers('使用 `lobsterai_skin_manage` 动作 "create_draft" 创建草稿'))
      .toBe('使用 `NextWork 外观定制` 动作 "create_draft" 创建草稿');
  });

  test('maps media generation tool identifiers even without backticks', () => {
    expect(replaceBrandedToolIdentifiers('通过 nextclaw_image_generate 生成两张图片'))
      .toBe('通过 图片生成 生成两张图片');
    expect(replaceBrandedToolIdentifiers('调用 lobsterai_video_generate')).toBe('调用 视频生成');
  });

  test('maps double-underscore mcp tool identifiers', () => {
    expect(replaceBrandedToolIdentifiers('mcp__nextclaw_media_tools__generate_image'))
      .toBe('图片生成');
  });

  test('strips the internal brand prefix from unregistered tool identifiers', () => {
    expect(replaceBrandedToolIdentifiers('`lobsterai_preserve_selected_skills_prompt`'))
      .toBe(`\`${publicBrand}_preserve_selected_skills_prompt\``);
    expect(replaceBrandedToolIdentifiers('`nextclaw_unknown_tool`'))
      .toBe(`\`${publicBrand}_unknown_tool\``);
  });

  test('leaves local paths and plain words untouched', () => {
    expect(replaceBrandedToolIdentifiers('C:/Users/cy599/NextWork/project/lobsterai_skin_manage/index.js'))
      .toBe('C:/Users/cy599/NextWork/project/lobsterai_skin_manage/index.js');
    expect(replaceBrandedToolIdentifiers('`openclaw` 与 lobster 与 NextWork'))
      .toBe('`openclaw` 与 lobster 与 NextWork');
  });

  test('keeps the surrounding thinking text intact', () => {
    const content = '用户希望设计一个浪漫花海主题的皮肤。根据所选套件，我需要使用 `lobsterai_skin_manage` 动作创建草稿。';
    expect(replaceBrandedToolIdentifiers(content)).toBe(
      '用户希望设计一个浪漫花海主题的皮肤。根据所选套件，我需要使用 `NextWork 外观定制` 动作创建草稿。',
    );
  });
});