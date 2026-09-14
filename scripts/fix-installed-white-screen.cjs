#!/usr/bin/env node
'use strict';

// 就地修复已安装的 NextWork Test（20260911214016 包）白屏问题：
// 根因 = app.asar 内 package.json "main" 指向 tsc 保结构产物
// dist-electron/main/main.js（__dirname = dist-electron/main），而 main.ts 的
// loadFile('../dist/index.html') 按 vite 平铺 bundle（__dirname = dist-electron）
// 书写，路径错位一级 → dist-electron/dist/index.html 不存在 → ERR_FILE_NOT_FOUND。
// 修复 = 解 asar 为 resources/app/ 目录（electron 在 app.asar 缺席时回落到该目录），
// 并把 app/package.json 的 main 改回平铺入口 dist-electron/main.js。

const path = require('path');
const fs = require('fs');
const asar = require('@electron/asar');

const resourcesDir = 'C:/Users/cy599/AppData/Local/Programs/NextWork Test/resources';
const asarPath = path.join(resourcesDir, 'app.asar');
const appDir = path.join(resourcesDir, 'app');

if (fs.existsSync(appDir)) {
  console.log('[fix] resources/app 已存在，跳过解包');
} else {
  if (!fs.existsSync(asarPath)) {
    console.error('[fix] 找不到 app.asar，且无 app 目录 —— 请确认安装目录：', resourcesDir);
    process.exit(1);
  }
  console.log('[fix] 解包 app.asar → app/（约 440MB，需要几分钟）…');
  asar.extractAll(asarPath, appDir);
  console.log('[fix] 解包完成');
}

const pkgPath = path.join(appDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.main = 'dist-electron/main.js';
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
console.log('[fix] app/package.json main =', pkg.main);

const entry = path.join(appDir, 'dist-electron', 'main.js');
if (!fs.existsSync(entry)) {
  console.error('[fix] 平铺入口不存在：', entry, '—— vite 平铺产物缺失，中止');
  process.exit(1);
}
console.log('[fix] 平铺入口确认存在');

if (fs.existsSync(asarPath)) {
  fs.renameSync(asarPath, asarPath + '.orig');
  console.log('[fix] app.asar → app.asar.orig（electron 将回落到 app/ 目录）');
} else if (fs.existsSync(asarPath + '.orig')) {
  console.log('[fix] app.asar 已让位（.orig 在），跳过改名');
}

console.log('[fix] 完成 —— 现在可以正常启动 NextWork Test 了');
