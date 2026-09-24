const { spawn } = require('child_process');

const electronBinary = require('electron');

const env = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV || 'development',
};

delete env.ELECTRON_RUN_AS_NODE;

// 调试入口：ELECTRON_EXTRA_ARGS="--remote-debugging-port=9222" 时把这些参数原样
// 追加给 Electron 二进制。真机验证 UI（CDP 驱动真实点击、命中测试）只能靠它，
// 平时为空，默认启动参数一字不变。
const extraArgs = String(process.env.ELECTRON_EXTRA_ARGS || '')
  .split(' ')
  .map(argument => argument.trim())
  .filter(Boolean);

const child = spawn(electronBinary, ['.', ...extraArgs], {
  cwd: process.cwd(),
  env,
  stdio: 'inherit',
});

child.on('exit', code => {
  process.exit(code ?? 0);
});

child.on('error', error => {
  console.error('[start:electron] Failed to launch Electron:', error);
  process.exit(1);
});
