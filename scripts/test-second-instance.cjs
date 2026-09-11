// Test helper: spawn a second Electron instance to trigger second-instance.
// Usage: node scripts/test-second-instance.cjs [--dev-port N]
// Starts `npm run electron:dev` on the same port; single-instance lock makes it
// a second-instance that should wake the already-running first instance.
const { spawn } = require('child_process');
const path = require('path');
const rootDir = path.resolve(__dirname, '..');
const port = process.env.LOBSTERAI_DEV_PORT || '5180';

const env = {
  ...process.env,
  LOBSTERAI_DEV_PORT: port,
};

console.log(`[test-second-instance] spawning second electron:dev on port ${port} (cwd=${rootDir})`);
const child = spawn(process.execPath, [path.join(rootDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'run', 'electron:dev'], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

child.on('exit', code => {
  console.log(`[test-second-instance] second instance exited code=${code}`);
  process.exit(code ?? 0);
});
child.on('error', err => {
  console.error('[test-second-instance] failed to spawn:', err);
  process.exit(1);
});
