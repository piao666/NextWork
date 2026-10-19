'use strict';

const fs = require('fs');
const path = require('path');

const OPENCLAW_BUNDLE_ASSET_TARGETS = [
  {
    targetFile: 'web-tree-sitter.wasm',
    sourceFile: path.join('node_modules', 'web-tree-sitter', 'web-tree-sitter.wasm'),
  },
  // 启动迁移检查点的 build identity 来源。引擎从 bundle 根的三个候选路径找
  // build-info.json（./、../、../../dist/），但我们 bundle-only 部署布局里
  // 真身在 <runtimeRoot>/dist/build-info.json——三个候选全部落空 →
  // resolveStartupMigrationBuildIdentity 返回 null → 每场启动都判定"需要
  // 全量预检"且成功后不落检查点（schema_meta 永远只有 primary 行）→ 冷启动
  // 预检段恒为全量（config-snapshot×4 ≈10s + convergence/migrations 3.8s）。
  // 拷到 bundle 根（候选 ./build-info.json 命中）后检查点开始工作：首启全量
  // 落标，之后稳态只读 1 遍。注意：触及迁移/收敛语义的 bundle 热修必须 bump
  // builtAt，否则检查点不失效会留盲区（详见 docs/development/
  // 2026-09-11-coldboot-analysis-convergence-migrations.md）。
  {
    targetFile: 'build-info.json',
    sourceFile: path.join('dist', 'build-info.json'),
  },
];

function filesEqual(leftPath, rightPath) {
  const leftStat = fs.statSync(leftPath);
  const rightStat = fs.statSync(rightPath);
  if (leftStat.size !== rightStat.size) {
    return false;
  }
  return fs.readFileSync(leftPath).equals(fs.readFileSync(rightPath));
}

function ensureOpenClawBundleAssets(runtimeRoot) {
  const result = {
    created: [],
    updated: [],
    unchanged: [],
    missingSources: [],
    skippedBecauseBundleMissing: false,
  };

  if (!fs.existsSync(path.join(runtimeRoot, 'gateway-bundle.mjs'))) {
    result.skippedBecauseBundleMissing = true;
    return result;
  }

  for (const target of OPENCLAW_BUNDLE_ASSET_TARGETS) {
    const sourcePath = path.join(runtimeRoot, target.sourceFile);
    const targetPath = path.join(runtimeRoot, target.targetFile);
    if (!fs.existsSync(sourcePath)) {
      result.missingSources.push(target.sourceFile);
      continue;
    }

    if (fs.existsSync(targetPath)) {
      if (filesEqual(sourcePath, targetPath)) {
        result.unchanged.push(target.targetFile);
        continue;
      }
      fs.copyFileSync(sourcePath, targetPath);
      result.updated.push(target.targetFile);
      continue;
    }

    fs.copyFileSync(sourcePath, targetPath);
    result.created.push(target.targetFile);
  }

  return result;
}

module.exports = {
  OPENCLAW_BUNDLE_ASSET_TARGETS,
  ensureOpenClawBundleAssets,
};
