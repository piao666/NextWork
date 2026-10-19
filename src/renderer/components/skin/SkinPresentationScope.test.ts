import { readFileSync } from 'node:fs';

import postcss from 'postcss';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { SkinPreferredAppearance, SkinPresentationMode } from '../../../shared/skin/constants';
import { useSkin } from '../../providers/SkinProvider';
import type { ActiveSkin } from '../../services/skin';
import SkinPresentationScope from './SkinPresentationScope';

vi.mock('../../providers/SkinProvider', () => ({ useSkin: vi.fn() }));

const renderScope = (activeSkin: ActiveSkin | null, enabled = true) => {
  vi.mocked(useSkin).mockReturnValue({ activeSkin } as ReturnType<typeof useSkin>);
  return renderToStaticMarkup(React.createElement(SkinPresentationScope, { enabled }));
};

describe('workspace background theme isolation', () => {
  test('paints the sidebar and sticky masks from the same viewport-aligned gradient', () => {
    const css = postcss.parse(readFileSync(new URL('./skinPresentation.css', import.meta.url), 'utf8'));
    const sharedBackgroundRules: string[] = [];
    css.walkRules(rule => {
      rule.walkDecls('background', declaration => {
        if (!declaration.value.includes('var(--sidebar-skin-background)')) return;
        sharedBackgroundRules.push(rule.selector);
        expect(declaration.value).toContain('0 0 / var(--sidebar-skin-width, 260px) 100vh');
        expect(declaration.value).toContain('no-repeat fixed');
        expect(declaration.important).toBe(true);
      });
    });
    expect(sharedBackgroundRules).toHaveLength(1);
    expect(sharedBackgroundRules[0]).toContain('[data-skin-sidebar],');
    expect(sharedBackgroundRules[0]).toContain('[data-skin-sidebar-section]');
    expect(sharedBackgroundRules[0]).toContain('.agent-sidebar-section-mask::after');
    expect(sharedBackgroundRules[0]).not.toContain('.agent-sidebar-sticky-mask::after');
    expect(sharedBackgroundRules[0]).toContain('[data-skin-presentation="immersive_shell"]');
  });

  test('does not need theme exceptions for removed sidebar scroll fades', () => {
    const css = readFileSync(new URL('./skinPresentation.css', import.meta.url), 'utf8');
    expect(css).not.toContain('data-skin-sidebar-scroll-fade');
  });

  test('does not mark the default appearance as a custom skin', () => {
    expect(renderScope(null)).not.toContain('data-skin-active');
  });

  test('protects legacy image-only skins without a presentation palette', () => {
    const html = renderScope({ id: 'legacy-skin', assets: {} });
    expect(html).toContain('data-skin-active="true"');
    expect(html).not.toContain('data-skin-presentation');
  });

  test.each([SkinPreferredAppearance.Light, SkinPreferredAppearance.Dark])('preserves %s custom skin colors', (preferredAppearance) => {
    const html = renderScope({
      id: 'custom-skin',
      assets: {},
      presentation: {
        mode: SkinPresentationMode.ImmersiveShell,
        preferredAppearance,
        palette: {
          canvas: '#faefef',
          panel: '#ffffff',
          panelRaised: '#f5e8e8',
          accent: '#9a2640',
          accentForeground: '#ffffff',
          accentAlt: '#852649',
          foreground: '#21151b',
          muted: '#58454e',
          border: '#b88d9a',
        },
      },
    });
    expect(html).toContain('data-skin-active="true"');
    expect(html).toContain(`data-skin-presentation="${SkinPresentationMode.ImmersiveShell}"`);
    expect(html).toContain('--lobster-skin-canvas:#faefef');
  });

  test('does not apply an active skin to a disabled presentation scope', () => {
    expect(renderScope({ id: 'custom-skin', assets: {} }, false)).not.toContain('data-skin-active');
  });

  test('limits the white background override to default light right-hand frames without custom skins', () => {
    const css = postcss.parse(readFileSync(new URL('./skinPresentation.css', import.meta.url), 'utf8'));
    const selectors: string[] = [];
    css.walkRules(rule => {
      rule.walkDecls('--lobster-background', declaration => {
        if (declaration.value === '#ffffff') selectors.push(rule.selector);
      });
    });

    expect(selectors).toHaveLength(1);
    expect(selectors[0]).toContain('html:where([data-theme="classic-light"]):not(.dark)');
    expect(selectors[0]).toContain('[data-skin-cowork-frame="true"]');
    expect(selectors[0]).toContain('[data-skin-management-frame="true"]');
    expect(selectors[0]).toContain(':not(:where([data-skin-active="true"] *))');
    expect(selectors[0]).not.toContain('data-skin-sidebar');
  });

  test('matches default light top bars and the home input footer without recoloring content or custom skins', () => {
    const css = postcss.parse(readFileSync(new URL('./skinPresentation.css', import.meta.url), 'utf8'));
    const selectors: string[] = [];
    css.walkRules(rule => {
      rule.walkDecls('background-color', declaration => {
        if (declaration.value === '#F3F4F6') selectors.push(rule.selector);
      });
    });

    expect(selectors).toHaveLength(1);
    expect(selectors[0]).toContain('html:where([data-theme="classic-light"]):not(.dark)');
    expect(selectors[0]).toContain('[data-skin-app-titlebar="true"]');
    expect(selectors[0]).not.toContain('[data-skin-session-titlebar="true"]');
    expect(selectors[0]).toContain('[data-skin-prompt-context-footer="true"]');
    expect(selectors[0]).toContain(':not(:where([data-skin-active="true"] *))');
    expect(selectors[0]).not.toContain('data-skin-cowork-frame');
    expect(selectors[0]).not.toContain('data-skin-management-frame');
  });

  test('uses white for the conversation title bar only outside dark and custom themes', () => {
    const css = postcss.parse(readFileSync(new URL('./skinPresentation.css', import.meta.url), 'utf8'));
    const selectors: string[] = [];
    css.walkRules(rule => {
      rule.walkDecls('background-color', declaration => {
        if (declaration.value === '#ffffff' && rule.selector.includes('data-skin-session-titlebar')) {
          selectors.push(rule.selector);
        }
      });
    });
    expect(selectors).toEqual([
      'html:not(.dark) [data-skin-session-titlebar="true"]:not(:where([data-skin-active="true"] *))',
    ]);
  });
});
