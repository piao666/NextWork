import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import sharp from 'sharp';
import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { setWelcomeGifPause } = require('../scripts/set-welcome-gif-pause.cjs') as {
  setWelcomeGifPause: (input: Buffer) => Buffer;
};
const gif = readFileSync(path.resolve('public/new/logo-input.gif'));

test('plays all 97 frames then holds the final frame for 10 additional seconds', async () => {
  const metadata = await sharp(gif, { animated: true }).metadata();
  expect(metadata.pages).toBe(97);
  expect(metadata.loop).toBe(0);
  expect(metadata.delay?.slice(0, -1)).toEqual(Array(96).fill(40));
  expect(metadata.delay?.at(-1)).toBe(10_040);
  expect(metadata.delay?.reduce((total, delay) => total + delay, 0)).toBe(13_880);
});

test('applying the pause repeatedly does not grow or re-encode the asset', () => {
  expect(setWelcomeGifPause(gif).equals(gif)).toBe(true);
  expect(setWelcomeGifPause(setWelcomeGifPause(gif)).equals(gif)).toBe(true);
});

test('rejects non-GIF and truncated inputs', () => {
  expect(() => setWelcomeGifPause(Buffer.from('not a GIF'))).toThrow();
  expect(() => setWelcomeGifPause(gif.subarray(0, 100))).toThrow();
});
