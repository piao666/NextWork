import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { afterEach, expect, test } from 'vitest';

type BundleAssetTarget = {
  targetFile: string;
  sourceFile: string;
};

type BundleAssetResult = {
  created: string[];
  updated: string[];
  unchanged: string[];
  missingSources: string[];
  skippedBecauseBundleMissing: boolean;
};

const require = createRequire(import.meta.url);
const {
  OPENCLAW_BUNDLE_ASSET_TARGETS,
  ensureOpenClawBundleAssets,
} = require('../scripts/openclaw-bundle-assets.cjs') as {
  OPENCLAW_BUNDLE_ASSET_TARGETS: BundleAssetTarget[];
  ensureOpenClawBundleAssets: (runtimeRoot: string) => BundleAssetResult;
};

const tempDirs: string[] = [];

function makeRuntimeRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-openclaw-bundle-assets-'));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const targetFiles = (): string[] => OPENCLAW_BUNDLE_ASSET_TARGETS.map(
  (target: BundleAssetTarget) => target.targetFile,
);

const sourceFiles = (): string[] => OPENCLAW_BUNDLE_ASSET_TARGETS.map(
  (target: BundleAssetTarget) => target.sourceFile,
);

const writeBundleEntry = (runtimeRoot: string): void => {
  writeFile(path.join(runtimeRoot, 'gateway-bundle.mjs'), 'export {};\n');
};

test('copies every bundle asset beside the root gateway bundle', () => {
  const runtimeRoot = makeRuntimeRoot();
  writeBundleEntry(runtimeRoot);
  OPENCLAW_BUNDLE_ASSET_TARGETS.forEach((target, index) => {
    writeFile(path.join(runtimeRoot, target.sourceFile), `asset-v1-${index}`);
  });

  const result = ensureOpenClawBundleAssets(runtimeRoot);

  expect(result.created).toEqual(targetFiles());
  expect(result.missingSources).toEqual([]);
  OPENCLAW_BUNDLE_ASSET_TARGETS.forEach((target, index) => {
    expect(fs.readFileSync(path.join(runtimeRoot, target.targetFile), 'utf8')).toBe(
      `asset-v1-${index}`,
    );
  });
});

test('refreshes a stale root asset and leaves a matching asset unchanged', () => {
  const runtimeRoot = makeRuntimeRoot();
  writeBundleEntry(runtimeRoot);
  OPENCLAW_BUNDLE_ASSET_TARGETS.forEach((target, index) => {
    writeFile(path.join(runtimeRoot, target.sourceFile), `asset-v2-${index}`);
    writeFile(path.join(runtimeRoot, target.targetFile), `asset-v1-${index}`);
  });

  const updated = ensureOpenClawBundleAssets(runtimeRoot);
  const unchanged = ensureOpenClawBundleAssets(runtimeRoot);

  expect(updated.updated).toEqual(targetFiles());
  expect(unchanged.unchanged).toEqual(targetFiles());
});

test('reports a missing source and never creates an empty root asset', () => {
  const runtimeRoot = makeRuntimeRoot();
  writeBundleEntry(runtimeRoot);

  const result = ensureOpenClawBundleAssets(runtimeRoot);

  expect(result.missingSources).toEqual(sourceFiles());
  expect(result.created).toEqual([]);
  for (const target of OPENCLAW_BUNDLE_ASSET_TARGETS) {
    expect(fs.existsSync(path.join(runtimeRoot, target.targetFile))).toBe(false);
  }
});
