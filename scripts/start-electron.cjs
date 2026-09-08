const { spawn } = require('child_process');

const electronBinary = require('electron');

const env = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV || 'development',
};

delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBinary, ['.'], {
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
