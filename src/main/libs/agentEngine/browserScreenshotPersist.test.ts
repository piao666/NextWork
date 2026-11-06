import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  BrowserScreenshotPersistReason,
  BrowserScreenshotSkipReason,
  type BrowserScreenshotTarget,
  persistBrowserScreenshot,
  resolveBrowserScreenshotTarget,
} from './browserScreenshotPersist';

const temporaryRoots: string[] = [];

const makeTemporaryRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-screenshot-persist-'));
  temporaryRoots.push(root);
  return root;
};

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** Real PNG-ish media file under a state/media/outbound style directory. */
const makeMediaFile = (root: string, name = 'outbound.png', content = 'PNG-BYTES'): string => {
  const mediaDirectory = path.join(root, 'state', 'media', 'outbound');
  fs.mkdirSync(mediaDirectory, { recursive: true });
  const mediaPath = path.join(mediaDirectory, name);
  fs.writeFileSync(mediaPath, content);
  return mediaPath;
};

const screenshotArgs = (requestedPath: string): Record<string, unknown> => ({
  action: 'screenshot',
  path: requestedPath,
  target: 'host',
  targetId: 'TARGET-1',
});

/** Plain result shape described by the product evidence (`details` payload). */
const screenshotResult = (mediaPath: string): Record<string, unknown> => ({
  ok: true,
  path: mediaPath,
  targetId: 'TARGET-1',
  url: 'https://example.org/',
});

/** Adapter-observed tool event result: `{ content, details }`. */
const screenshotEventResult = (mediaPath: string): Record<string, unknown> => ({
  content: [
    { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    {
      type: 'text',
      text: `[Screenshot saved to ${JSON.stringify(mediaPath)}. A sanitized outbound copy is ready at this path for explicit sharing.]`,
    },
  ],
  details: screenshotResult(mediaPath),
});

describe('resolveBrowserScreenshotTarget / tool and action gating', () => {
  it('ignores tools other than browser/tool_call', () => {
    const target = resolveBrowserScreenshotTarget(
      'exec',
      { action: 'screenshot', path: 'E:\\artifacts\\a.png' },
      { path: 'E:\\state\\media\\outbound\\a.png' },
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.reason).toBe(BrowserScreenshotSkipReason.ToolNotBrowser);
  });

  it('ignores non-screenshot browser actions', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      { action: 'navigate', url: 'https://example.org/' },
      screenshotResult('E:\\state\\media\\outbound\\a.png'),
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.reason).toBe(BrowserScreenshotSkipReason.ActionNotScreenshot);
  });

  it('ignores a tool_call wrapper that carries a different action', () => {
    const target = resolveBrowserScreenshotTarget(
      'tool_call',
      JSON.stringify({ id: 'browser', args: { action: 'navigate', url: 'https://example.org/' } }),
      JSON.stringify({ ok: true, url: 'https://example.org/' }),
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.reason).toBe(BrowserScreenshotSkipReason.ActionNotScreenshot);
  });
});

describe('resolveBrowserScreenshotTarget / media path discovery', () => {
  it('resolves args.path plus the media path from the result', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\B04.PNG'),
      screenshotResult('E:\\state\\media\\outbound\\c7d5c566.png'),
    );

    expect(target).toEqual({
      shouldPersist: true,
      requestedPath: 'E:\\artifacts\\B04.PNG',
      mediaPath: 'E:\\state\\media\\outbound\\c7d5c566.png',
    });
  });

  it('accepts args.file_path and keeps the requested name/directory/extension verbatim', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      { action: 'screenshot', file_path: 'E:\\work\\shots\\P3-B08-counter.png' },
      screenshotResult('E:\\state\\media\\outbound\\7f210b9d.jpg'),
    );

    expect(target.shouldPersist).toBe(true);
    expect(target.requestedPath).toBe('E:\\work\\shots\\P3-B08-counter.png');
    expect(target.mediaPath).toBe('E:\\state\\media\\outbound\\7f210b9d.jpg');
  });

  it('parses stringified args and stringified results (turn-record shapes)', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      JSON.stringify(screenshotArgs('E:\\artifacts\\B02-mobile.png')),
      JSON.stringify(screenshotResult('E:\\state\\media\\outbound\\ed7715a0.png')),
    );

    expect(target.shouldPersist).toBe(true);
    expect(target.requestedPath).toBe('E:\\artifacts\\B02-mobile.png');
    expect(target.mediaPath).toBe('E:\\state\\media\\outbound\\ed7715a0.png');
  });

  it('unwraps tool_call records whose arguments live under args', () => {
    const target = resolveBrowserScreenshotTarget(
      'tool_call',
      JSON.stringify({ id: 'openclaw:browser:browser', args: screenshotArgs('E:\\artifacts\\B03.png') }),
      JSON.stringify(screenshotResult('E:\\state\\media\\outbound\\35a33a15.png')),
    );

    expect(target.shouldPersist).toBe(true);
    expect(target.requestedPath).toBe('E:\\artifacts\\B03.png');
    expect(target.mediaPath).toBe('E:\\state\\media\\outbound\\35a33a15.png');
  });

  it('reads the media path from the details payload of an adapter tool event', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\B04.png'),
      screenshotEventResult('E:\\state\\media\\outbound\\c7d5c566.png'),
    );

    expect(target.shouldPersist).toBe(true);
    expect(target.mediaPath).toBe('E:\\state\\media\\outbound\\c7d5c566.png');
  });

  it('falls back to the screenshot share hint when the vision call failed (P3 evidence)', () => {
    const mediaPath = 'E:\\state\\media\\outbound\\ed7715a0---b14a0091.png';
    const target = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\P3-B04.png'),
      {
        content: [
          {
            type: 'text',
            text: '[browser screenshot vision failed: Image model failed (400)]\n'
              + `[Screenshot saved to ${JSON.stringify(mediaPath)}. A sanitized outbound copy is ready at this path for explicit sharing.]`,
          },
        ],
        details: { ok: true, targetId: 'TARGET-1', url: 'https://example.org/' },
      },
    );

    expect(target.shouldPersist).toBe(true);
    expect(target.requestedPath).toBe('E:\\artifacts\\P3-B04.png');
    expect(target.mediaPath).toBe(mediaPath);
  });

  it('accepts savedPath and file aliases for the media path', () => {
    const savedPathTarget = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\a.png'),
      { ok: true, savedPath: 'E:\\state\\media\\outbound\\saved.png' },
    );
    const fileTarget = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\a.png'),
      { ok: true, file: 'E:\\state\\media\\outbound\\file.png' },
    );

    expect(savedPathTarget.mediaPath).toBe('E:\\state\\media\\outbound\\saved.png');
    expect(fileTarget.mediaPath).toBe('E:\\state\\media\\outbound\\file.png');
  });

  it('descends into a nested tool_call result record', () => {
    const target = resolveBrowserScreenshotTarget(
      'tool_call',
      JSON.stringify({ id: 'browser', args: screenshotArgs('E:\\artifacts\\a.png') }),
      JSON.stringify({
        status: 'ok',
        tool: 'tool_call',
        result: screenshotResult('E:\\state\\media\\outbound\\nested.png'),
      }),
    );

    expect(target.shouldPersist).toBe(true);
    expect(target.mediaPath).toBe('E:\\state\\media\\outbound\\nested.png');
  });
});

describe('resolveBrowserScreenshotTarget / skip reasons', () => {
  it('skips when the model did not request a path', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      { action: 'screenshot', target: 'host' },
      screenshotResult('E:\\state\\media\\outbound\\a.png'),
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.requestedPath).toBeUndefined();
    expect(target.reason).toBe(BrowserScreenshotSkipReason.RequestedPathMissing);
  });

  it('skips unparsable stringified args', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      '{"action": "screenshot", "path": ',
      screenshotResult('E:\\state\\media\\outbound\\a.png'),
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.reason).toBe(BrowserScreenshotSkipReason.ArgsUnparsable);
  });

  it('skips when the result carries no media path', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\a.png'),
      { ok: true, targetId: 'TARGET-1', url: 'https://example.org/' },
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.requestedPath).toBe('E:\\artifacts\\a.png');
    expect(target.reason).toBe(BrowserScreenshotSkipReason.MediaPathMissing);
  });

  it('treats unparsable result text without a screenshot hint as unparsable', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\a.png'),
      'NOT FOUND in artifacts',
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.reason).toBe(BrowserScreenshotSkipReason.ResultUnparsable);
  });

  it('rejects a relative requested path instead of guessing a base directory', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      { action: 'screenshot', path: 'artifacts\\B04.png' },
      screenshotResult('E:\\state\\media\\outbound\\a.png'),
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.requestedPath).toBe('artifacts\\B04.png');
    expect(target.reason).toBe(BrowserScreenshotSkipReason.RequestedPathNotAbsolute);
  });

  it('rejects a relative media path', () => {
    const target = resolveBrowserScreenshotTarget(
      'browser',
      screenshotArgs('E:\\artifacts\\a.png'),
      { ok: true, path: 'state/media/outbound/a.png' },
    );

    expect(target.shouldPersist).toBe(false);
    expect(target.mediaPath).toBe('state/media/outbound/a.png');
    expect(target.reason).toBe(BrowserScreenshotSkipReason.MediaPathNotAbsolute);
  });

  it('never throws on malformed payloads', () => {
    const cases: Array<[string, unknown, unknown]> = [
      ['browser', undefined, undefined],
      ['browser', null, null],
      ['browser', 42, { ok: true }],
      ['browser', { action: 'screenshot' }, 42],
      ['tool_call', '[1,2,3]', '{"ok":true}'],
      ['tool_call', 'null', [{ type: 'text', text: 'no hint here' }]],
      ['', {}, {}],
    ];

    for (const [toolName, args, result] of cases) {
      expect(() => resolveBrowserScreenshotTarget(toolName, args, result)).not.toThrow();
      expect(resolveBrowserScreenshotTarget(toolName, args, result).shouldPersist).toBe(false);
    }
  });
});

describe('persistBrowserScreenshot / real filesystem copies', () => {
  it('copies the media file into a missing directory and reports bytes', async () => {
    const root = makeTemporaryRoot();
    const mediaPath = makeMediaFile(root, 'outbound.png', 'PNG-BYTES');
    const requestedPath = path.join(root, 'artifacts', 'nested', 'P3-B04.png');
    const target = resolveBrowserScreenshotTarget('browser', screenshotArgs(requestedPath), screenshotResult(mediaPath));

    const persisted = await persistBrowserScreenshot(target);

    expect(persisted).toEqual({ copied: true, path: requestedPath, bytes: 'PNG-BYTES'.length });
    expect(fs.readFileSync(requestedPath, 'utf8')).toBe('PNG-BYTES');
    expect(persisted.overwrote).toBeUndefined();
  });

  it('uses the requested file name, directory, and extension verbatim', async () => {
    const root = makeTemporaryRoot();
    const mediaPath = makeMediaFile(root, 'c7d5c566---786fa765.png', 'IMAGE');
    const requestedPath = path.join(root, 'P3-B04.PNG');
    const target = resolveBrowserScreenshotTarget(
      'browser',
      { action: 'screenshot', file_path: requestedPath },
      screenshotResult(mediaPath),
    );

    const persisted = await persistBrowserScreenshot(target);

    expect(persisted.copied).toBe(true);
    expect(persisted.path).toBe(requestedPath);
    expect(fs.readFileSync(requestedPath, 'utf8')).toBe('IMAGE');
  });

  it('overwrites an existing non-empty target and flags overwrote', async () => {
    const root = makeTemporaryRoot();
    const mediaPath = makeMediaFile(root, 'outbound.png', 'FRESH-BYTES');
    const requestedPath = path.join(root, 'artifacts', 'P3-B04.png');
    fs.mkdirSync(path.dirname(requestedPath), { recursive: true });
    fs.writeFileSync(requestedPath, 'STALE-BYTES');
    const target = resolveBrowserScreenshotTarget('browser', screenshotArgs(requestedPath), screenshotResult(mediaPath));

    const persisted = await persistBrowserScreenshot(target);

    expect(persisted.copied).toBe(true);
    expect(persisted.overwrote).toBe(true);
    expect(persisted.bytes).toBe('FRESH-BYTES'.length);
    expect(fs.readFileSync(requestedPath, 'utf8')).toBe('FRESH-BYTES');
  });

  it('skips the copy when media and requested paths already point at the same file', async () => {
    const root = makeTemporaryRoot();
    const mediaPath = makeMediaFile(root, 'outbound.png', 'ORIGINAL');
    const target: BrowserScreenshotTarget = {
      shouldPersist: true,
      requestedPath: path.join(path.dirname(mediaPath), '..', 'outbound', path.basename(mediaPath)),
      mediaPath,
    };

    const persisted = await persistBrowserScreenshot(target);

    expect(persisted.copied).toBe(false);
    expect(persisted.reason).toBe(BrowserScreenshotPersistReason.AlreadyAtTarget);
    expect(fs.readFileSync(mediaPath, 'utf8')).toBe('ORIGINAL');
  });

  it('returns an error without throwing when the media file is missing', async () => {
    const root = makeTemporaryRoot();
    const requestedPath = path.join(root, 'artifacts', 'P3-B04.png');
    const target: BrowserScreenshotTarget = {
      shouldPersist: true,
      requestedPath,
      mediaPath: path.join(root, 'state', 'media', 'outbound', 'gone.png'),
    };

    const persisted = await persistBrowserScreenshot(target);

    expect(persisted.copied).toBe(false);
    expect(persisted.path).toBe(requestedPath);
    expect(persisted.error).toBeTruthy();
    expect(fs.existsSync(requestedPath)).toBe(false);
  });

  it('returns an error without throwing when the target directory cannot be created', async () => {
    const root = makeTemporaryRoot();
    const mediaPath = makeMediaFile(root, 'outbound.png', 'PNG-BYTES');
    const blockedParent = path.join(root, 'blocked');
    fs.writeFileSync(blockedParent, 'not a directory');
    const target: BrowserScreenshotTarget = {
      shouldPersist: true,
      requestedPath: path.join(blockedParent, 'P3-B04.png'),
      mediaPath,
    };

    const persisted = await persistBrowserScreenshot(target);

    expect(persisted.copied).toBe(false);
    expect(persisted.error).toBeTruthy();
  });

  it('reports copy failures from injected fs operations instead of throwing', async () => {
    const root = makeTemporaryRoot();
    const mediaPath = makeMediaFile(root, 'outbound.png', 'PNG-BYTES');
    const requestedPath = path.join(root, 'artifacts', 'P3-B04.png');
    const target: BrowserScreenshotTarget = { shouldPersist: true, requestedPath, mediaPath };

    const persisted = await persistBrowserScreenshot(target, {
      copyFile: async () => {
        throw new Error('EPERM: operation not permitted');
      },
    });

    expect(persisted.copied).toBe(false);
    expect(persisted.path).toBe(requestedPath);
    expect(persisted.error).toContain('EPERM');
    expect(fs.existsSync(requestedPath)).toBe(false);
  });

  it('passes a non-persistable target straight through', async () => {
    const target: BrowserScreenshotTarget = {
      shouldPersist: false,
      reason: BrowserScreenshotSkipReason.ActionNotScreenshot,
    };

    const persisted = await persistBrowserScreenshot(target);

    expect(persisted.copied).toBe(false);
    expect(persisted.path).toBe('');
    expect(persisted.reason).toBe(BrowserScreenshotSkipReason.ActionNotScreenshot);
  });

  it('returns an error for a target missing its paths instead of throwing', async () => {
    const persisted = await persistBrowserScreenshot({} as BrowserScreenshotTarget);
    const partial = await persistBrowserScreenshot({ shouldPersist: true } as BrowserScreenshotTarget);

    expect(persisted.copied).toBe(false);
    expect(persisted.reason).toBe(BrowserScreenshotPersistReason.NotPersistable);
    expect(partial.copied).toBe(false);
    expect(partial.error).toBeTruthy();
  });

  it('returns an error for relative paths instead of resolving against the process cwd', async () => {
    const persisted = await persistBrowserScreenshot({
      shouldPersist: true,
      requestedPath: 'artifacts\\P3-B04.png',
      mediaPath: 'state/media/outbound/a.png',
    });

    expect(persisted.copied).toBe(false);
    expect(persisted.error).toContain('absolute');
    expect(persisted.path).toBe('artifacts\\P3-B04.png');
  });
});
