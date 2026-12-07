import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test } from 'vitest';

import { prepareBrandBrowserSession } from './brandBrowserSession';

const roots: string[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konikoni-browser-test-'));
  roots.push(root);
  const source = path.join(root, 'NextWorkTest');
  const target = path.join(root, 'KoniKoniTest');
  fs.mkdirSync(source);
  return { root, source, target };
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test('copies browser keys and storage outside the published data root, preserving the original', () => {
  const { source, target } = fixture();
  fs.writeFileSync(path.join(source, 'Local State'), 'original encrypted key');
  fs.mkdirSync(path.join(source, 'Network'));
  fs.writeFileSync(path.join(source, 'Network', 'Cookies'), 'cookies');
  fs.writeFileSync(path.join(source, 'nextclaw.sqlite'), 'not browser state');
  const browser = prepareBrandBrowserSession(target, source);
  expect(browser).toBe(`${target}.chromium`);
  expect(fs.existsSync(target)).toBe(false);
  expect(fs.readFileSync(path.join(browser, 'Local State'), 'utf8')).toBe('original encrypted key');
  expect(fs.readFileSync(path.join(browser, 'Network', 'Cookies'), 'utf8')).toBe('cookies');
  expect(fs.existsSync(path.join(browser, 'nextclaw.sqlite'))).toBe(false);
  fs.writeFileSync(path.join(browser, 'Local State'), 'updated browser state');
  expect(prepareBrandBrowserSession(target, source)).toBe(browser);
  expect(prepareBrandBrowserSession(target, null)).toBe(browser);
  expect(fs.readFileSync(path.join(browser, 'Local State'), 'utf8')).toBe('updated browser state');
  expect(fs.readFileSync(path.join(source, 'Local State'), 'utf8')).toBe('original encrypted key');
});

test('fresh installations retain their normal session path', () => {
  const { target } = fixture();
  expect(prepareBrandBrowserSession(target, null)).toBe(target);
});

test('an unrelated browser directory is never overwritten', () => {
  const { target, source } = fixture();
  fs.mkdirSync(`${target}.chromium`);
  expect(() => prepareBrandBrowserSession(target, source)).toThrow('Unrecognized browser profile');
});
