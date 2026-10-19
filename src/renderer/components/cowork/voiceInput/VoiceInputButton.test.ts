import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import VoiceInputButton from './VoiceInputButton';

const renderButton = (overrides: Partial<React.ComponentProps<typeof VoiceInputButton>> = {}) => renderToStaticMarkup(
  React.createElement(VoiceInputButton, {
    buttonClassName: 'button',
    iconClassName: 'icon',
    isLoggedIn: true,
    disabled: false,
    isQuotaExhausted: false,
    isRecording: false,
    isRecognizing: false,
    onClick: () => undefined,
    ...overrides,
  }),
);

describe('VoiceInputButton', () => {
  test('uses the start voice input label in the idle state', () => {
    const html = renderButton();

    expect(html).toContain('aria-label="点击开始语音输入"');
    expect(html).toContain('title="点击开始语音输入"');
    expect(html).toContain('icon-Nw_icon_luyinL');
    expect(html).toContain('text-[#000000]');
    expect(html).not.toContain('<svg');
  });

  test('uses the stop voice input label and stop square while recording', () => {
    const html = renderButton({ isRecording: true });

    expect(html).toContain('aria-label="点击结束语音输入"');
    expect(html).toContain('title="点击结束语音输入"');
    expect(html).toContain('rounded-[3px]');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('icon-Nw_icon_luyinL');
  });

  test('keeps the stop square while recognition is settling', () => {
    const html = renderButton({ isRecognizing: true });

    expect(html).toContain('aria-label="正在识别语音"');
    expect(html).toContain('rounded-[3px]');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('icon-Nw_icon_luyinL');
  });

  test('keeps the microphone clickable when quota is exhausted', () => {
    const html = renderButton({ isQuotaExhausted: true });

    expect(html).toContain('aria-label="暂无语音输入时长"');
    // 对方终版样式：quota 耗尽色淡（text-secondary/30）但仍可点击，
    // 点击后由 toast 解释剩余时长状态。
    expect(html).toContain('text-secondary/30 hover:bg-surface-raised');
    expect(html).not.toContain('opacity-40');
    expect(html).not.toContain('disabled=""');
  });
});
