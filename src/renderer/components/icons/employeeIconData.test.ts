import { afterEach, describe, expect, test, vi } from 'vitest';

import { EmployeeIconName, parseEmployeeIcons } from './employeeIconData';

const sprite = Object.values(EmployeeIconName).map(name => (
  `<symbol id="${name}" viewBox="0 0 1024 1024"><path d="M0 0L20 20Z" fill="#181818"></path></symbol>`
)).join('');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('employee icon data', () => {
  test('reads all requested symbols from the remote bundle as data', () => {
    const icons = parseEmployeeIcons(`window.icons='<svg>${sprite}</svg>'`);
    expect(Object.keys(icons)).toEqual(Object.values(EmployeeIconName));
    expect(icons[EmployeeIconName.Use]).toEqual({ viewBox: '0 0 1024 1024', paths: ['M0 0L20 20Z'] });
    expect(JSON.stringify(icons)).not.toContain('fill');
  });

  test('rejects missing icons and invalid path data', () => {
    expect(() => parseEmployeeIcons('')).toThrow('Missing or invalid employee icon');
    expect(() => parseEmployeeIcons(sprite.replace('M0 0L20 20Z', 'invalid path'))).toThrow('Missing or invalid employee icon');
  });

  test('shares one request across cards and caches the parsed icons', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => sprite });
    vi.stubGlobal('fetch', fetchMock);
    const { loadEmployeeIcons, EMPLOYEE_ICON_URL } = await import('./employeeIconData');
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
