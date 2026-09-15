'use strict';
// 0915 热修：给 vendor gateway-bundle.mjs 的 sidecars.chat-metadata 步骤加护栏。
//
// 根因：server-startup-post-attach.ts 的 startGatewaySidecars 里，同函数 5 个 sidecar 步骤
//   （main-session-recovery / model-runtime / channels / reply-runtime / internal-hooks）
//   只有 sidecars.chat-metadata 没有 try/catch 或 .catch()。而 server-chat-metadata-lifecycle.ts
//   明确注释「启动早期 owner 尚未发布，此处不可用是预期情况」，由 publication listener 完成首次 refresh。
//   于是 runtime.refresh() 抛 ChatMetadataSnapshotUnavailableError → sidecarsPromise reject
//   → startupSettled reject → run-loop 关闭服务器 → 打印 "Gateway failed to start" → exit 1 → ~15s 重启循环。
//
// 为什么现在才炸：1c8761986 删掉 7388 个 .js 伴生文件后，我们的冷启动 lazy 优化
//   （插件延迟加载 + model-runtime 后台发布）才第一次真正进产物。owner 发布被推到后台，
//   而 chat-metadata 刷新仍在原地同步执行 → 撞上"预期中的不可用"，且因为它没护栏直接致命。
//
// 修法：与同函数其它 sidecar 对齐 —— 吞掉这一个已知的"预期不可用"，其它错误照旧抛出。
// 用法：node scripts/hotfix-gateway-chatmeta-guard.cjs   （幂等，可重复执行）
const fs = require('fs');
const path = require('path');

const bundle = path.resolve(__dirname, '..', 'vendor', 'openclaw-runtime', 'win-x64', 'gateway-bundle.mjs');
const backup = bundle + '.bak-0915chatmeta';

if (!fs.existsSync(bundle)) {
  console.error(' 找不到 ' + bundle);
  process.exit(1);
}

let s = fs.readFileSync(bundle, 'utf8');

// 1) 撤掉 0915 早先那次无效的 run-loop 兜底（锚点错位，从未生效，留着是死代码）
const inertAnchor = 'Re.startupSettled.then(void 0,(hkErr)=>{if(hkErr&&hkErr.name==="ChatMetadataSnapshotUnavailableError"){console.warn("[0915-hotfix] tolerating startup chat-metadata owner vacuum:",String(hkErr))}else{qe(hkErr)}}),ce()';
let reverted = false;
if (s.includes(inertAnchor)) {
  s = s.replace(inertAnchor, 'Re.startupSettled.then(void 0,qe),ce()');
  reverted = true;
}

// 2) 主修：chat-metadata sidecar 加护栏
const anchor = 'await wx(e.startupTrace,"sidecars.chat-metadata",async()=>{await e.refreshChatMetadata?.()});';
const patched =
  'await wx(e.startupTrace,"sidecars.chat-metadata",async()=>{try{await e.refreshChatMetadata?.()}catch(hk){if(hk&&hk.name==="ChatMetadataSnapshotUnavailableError"){console.warn("[0915-hotfix] startup chat-metadata owner vacuum tolerated (expected early in startup):",String(hk))}else{throw hk}}});';

if (s.includes('[0915-hotfix] startup chat-metadata owner vacuum tolerated')) {
  console.log('✓ chat-metadata 护栏已在，无需重复');
} else if (!s.includes(anchor)) {
  console.error(' 锚点未命中（bundle 结构变了？）');
  process.exit(1);
} else {
  s = s.replace(anchor, patched);
  fs.writeFileSync(bundle, s);
  console.log('✓ 已加 chat-metadata 护栏（替换 1 处）');
}

if (reverted) {
  fs.writeFileSync(bundle, s);
  console.log('✓ 已撤销 0915 无效的 run-loop 兜底');
}

if (!fs.existsSync(backup)) {
  fs.copyFileSync(bundle, backup);
  console.log('✓ 备份 → ' + path.basename(backup));
}
console.log('  下一步：node --check 校验后重启 app，网关应不再自重启。');