import { afterEach, describe, expect, test, vi } from 'vitest';

import { EMPLOYEE_ICON_URL, EmployeeIconName, parseEmployeeIcons } from './employeeIconData';

const sprite = Object.values(EmployeeIconName).map(name => (
  `<symbol id="${name}" viewBox="0 0 1024 1024"><path d="M0 0L20 20Z" fill="#181818"></path></symbol>`
)).join('');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('employee icon data', () => {
  test('uses the exact remote return and delete symbol names', () => {
    expect(EmployeeIconName.Back).toBe('icon-Nw_icon_fanhui');
    expect(EmployeeIconName.Delete).toBe('icon-NC_icon_shanchu1');
  });

  test('uses the current remote bundle and exact settings control symbols', () => {
    expect(EMPLOYEE_ICON_URL).toBe('https://at.alicdn.com/t/c/font_5158110_12nkywf5xbxa.js');
    expect(EmployeeIconName.SettingsEdit).toBe('icon-NW_icon_shedingbianji');
    expect(EmployeeIconName.Preview).toBe('icon-NW_icon_yulan');
  });

  test('reads all requested symbols from the remote bundle as data', () => {
    const icons = parseEmployeeIcons(`window.icons='<svg>${sprite}</svg>'`);
    expect(Object.keys(icons)).toEqual(Object.values(EmployeeIconName));
    expect(icons[EmployeeIconName.Use]).toEqual({ viewBox: '0 0 1024 1024', paths: ['M0 0L20 20Z'] });
    expect(icons[EmployeeIconName.Use]).not.toHaveProperty('fills');
    expect(icons[EmployeeIconName.Search]).not.toHaveProperty('fills');
  });

  test('preserves the remote success check colors and rejects external paint references', () => {
    const success = `<symbol id="${EmployeeIconName.Success}" viewBox="0 0 1024 1024"><path d="M0 0L20 20Z" fill="#06BC64"/><path d="M2 2L8 8Z" fill="#FFFFFF"/></symbol>`;
    const modified = sprite.replace(new RegExp(`<symbol id="${EmployeeIconName.Success}"[\\s\\S]*?</symbol>`), success);
    expect(parseEmployeeIcons(modified)[EmployeeIconName.Success].fills).toEqual(['#06BC64', '#FFFFFF']);
    expect(parseEmployeeIcons(modified.replace('#06BC64', 'url(https://invalid.test/paint)'))[EmployeeIconName.Success].fills).toEqual(['currentColor', '#FFFFFF']);
  });

  test('rejects missing icons and invalid path data', () => {
    expect(() => parseEmployeeIcons('')).toThrow('Missing or invalid employee icon');
    expect(() => parseEmployeeIcons(sprite.replace('M0 0L20 20Z', 'invalid path'))).toThrow('Missing or invalid employee icon');
  });

  test('shares one request across cards and caches the parsed icons', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => sprite });
    vi.stubGlobal('fetch', fetchMock);
    const { loadEmployeeIcons } = await import('./employeeIconData');
    const first = loadEmployeeIcons();
    expect(loadEmployeeIcons()).toBe(first);
    const icons = await first;
    expect(await loadEmployeeIcons()).toBe(icons);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(EMPLOYEE_ICON_URL, { signal: expect.any(AbortSignal) });
  });

  test('allows a later mount to retry after a network failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, text: async () => sprite });
    vi.stubGlobal('fetch', fetchMock);
    const { loadEmployeeIcons } = await import('./employeeIconData');
    await expect(loadEmployeeIcons()).rejects.toThrow('503');
    await expect(loadEmployeeIcons()).resolves.toHaveProperty(EmployeeIconName.Search);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
