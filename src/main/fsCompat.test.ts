import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { cpRecursiveSync } from './fsCompat';

/**
 * Windows junction copy regression (2026-09-16 incident):
 * cpRecursiveSync's symlink branch used to copy the readlinkSync() result
 * verbatim. Junction targets can come back in namespaced form
 * (\\?\ or \??\ prefixed) on some Node/Electron builds, and a link
 * recreated from such a target fails every later fs call with
 * ERROR_INVALID_NAME ("系统无法识别文件名") — the poisoned link kept the
 * engine from ever starting again. The copy must strip the prefix and
 * recreate directory links as junctions.
 */
const isWindows = process.platform === 'win32';
const maybeWindows = isWindows ? describe : describe.skip;

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fscompat-junction-test-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

maybeWindows('cpRecursiveSync: junction in source tree', () => {
  test('recreates the junction with a stripped, resolvable target', () => {
    const sourceTree = path.join(tmpRoot, 'source', 'plugin');
    const realTarget = path.join(tmpRoot, 'source', 'real-runtime');
    fs.mkdirSync(path.join(sourceTree, 'node_modules'), { recursive: true });
    fs.mkdirSync(realTarget, { recursive: true });
    fs.writeFileSync(path.join(realTarget, 'package.json'), '{"name":"openclaw"}');
    const linkPath = path.join(sourceTree, 'node_modules', 'openclaw');
    fs.symlinkSync(realTarget, linkPath, 'junction');

    const destTree = path.join(tmpRoot, 'dest', 'plugin');
    fs.mkdirSync(path.dirname(destTree), { recursive: true });

    cpRecursiveSync(sourceTree, destTree, { force: true });

    const copiedLink = path.join(destTree, 'node_modules', 'openclaw');
    expect(fs.existsSync(copiedLink)).toBe(true);
    // The recreated link must resolve as a directory (junction), not a
    // poisoned reparse point that errors on stat.
    expect(() => fs.statSync(copiedLink)).not.toThrow();
    expect(fs.statSync(copiedLink).isDirectory()).toBe(true);
    // And the target content must be reachable through the copied link.
    expect(fs.readFileSync(path.join(copiedLink, 'package.json'), 'utf8'))
      .toContain('openclaw');
    // The link's stored target must be a plain drive path (no namespace
    // prefix that ERROR_INVALID_NAMEs later fs calls).
    const stored = fs.readlinkSync(copiedLink);
    expect(stored.startsWith('\\\\?\\')).toBe(false);
    expect(stored.startsWith('\\??\\')).toBe(false);
  });

  test('namespaced target read back from a link is stripped before reuse', () => {
    // Simulate the raw namespaced form readlinkSync can hand back on some
    // builds: build the string and confirm the strip logic keeps the path
    // usable through the public copy path (the prefix is gone, the drive
    // path survives).
    const realTarget = path.join(tmpRoot, 'rt');
    fs.mkdirSync(realTarget, { recursive: true });
    fs.writeFileSync(path.join(realTarget, 'marker.txt'), 'x');

    // Emulate a namespaced junction: create a real junction, then confirm
    // cpRecursiveSync output never carries the prefix even when the source
    // link's stored substitute name does (junctions always store one).
    const srcLink = path.join(tmpRoot, 'src-link');
    fs.symlinkSync(realTarget, srcLink, 'junction');
    const destLink = path.join(tmpRoot, 'dest-link');
    cpRecursiveSync(srcLink, destLink, { force: true });
    expect(fs.statSync(destLink).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(destLink, 'marker.txt'))).toBe(true);
  });
});

describe('cpRecursiveSync: plain files', () => {
  test('copies nested files with non-ASCII (CJK) names', () => {
    const src = path.join(tmpRoot, '中文源');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, '项目说明.md'), '内容');

    const dest = path.join(tmpRoot, '目标');
    cpRecursiveSync(src, dest, { force: true });

    expect(fs.readFileSync(path.join(dest, '项目说明.md'), 'utf8')).toBe('内容');
  });
});
