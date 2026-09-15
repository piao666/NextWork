'use strict';
// 0915 诊断热修：给 vendor gateway-bundle.mjs 的 sidecar 失败 catch 加错误堆栈输出。
// 背景：ChatMetadataSnapshotUnavailableError 拖死网关重启循环，String(err) 吃掉了 stack，
// 定位不到抛出点。网关 ~15s 一轮自重启，下一轮日志即带堆栈。
// 用法：node scripts/diag-gateway-bundle-stack.cjs   （可重复执行，幂等；.bak-0915diag 备份同目录）
const fs = require('fs');
const path = require('path');

const bundle = path.resolve(__dirname, '..', 'vendor', 'openclaw-runtime', 'win-x64', 'gateway-bundle.mjs');
const backup = bundle + '.bak-0915diag';

if (!fs.existsSync(bundle)) {
  console.error('✗ 找不到 ' + bundle);
  process.exit(1);
}
if (!fs.existsSync(backup)) {
  fs.copyFileSync(bundle, backup);
  console.log('✓ 已备份 → ' + path.basename(backup));
}

let s = fs.readFileSync(bundle, 'utf8');
const anchor = 'gateway sidecars failed to start: ${String(N)}';
const patched = 'gateway sidecars failed to start: ${String(N)} STACK: ${N && N.stack ? N.stack : JSON.stringify(N)}';
if (s.includes('STACK: ${N && N.stack')) {
  console.log('✓ 诊断 log 已在，无需重复');
  process.exit(0);
}
if (!s.includes(anchor)) {
  console.error('✗ 锚点未命中（bundle 结构变了？）');
  process.exit(1);
}
s = s.replace(anchor, patched);
fs.writeFileSync(bundle, s);
console.log('✓ 已打堆栈 log（替换 1 处）。等网关下一轮自重启（~15s）后看引擎日志：');
console.log('  C:\\Users\\cy599\\AppData\\Roaming\\NextWorkDev\\openclaw-8.1\\logs\\gateway-2026-09-15.log');
