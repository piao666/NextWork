/**
 * Fail fast if the Vite dev port is already taken.
 * Otherwise `npm run electron:dev` leaves wait-on timing out on
 * dist-electron/.electron-ready because the new Vite never finishes the Electron bundle.
 */
const net = require('net');

const port = Number(process.env.VITE_DEV_PORT || process.env.LOBSTERAI_DEV_PORT || 5180, 10);

const server = net.createServer();
server.once('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    // eslint-disable-next-line no-console
    console.error(
      `[electron:dev] 端口 ${port} 已被占用，新的 Vite 无法启动，` +
        'dist-electron/.electron-ready 也不会生成，wait-on 会一直等到超时。\n' +
        '请先结束占用该端口的进程（例如关掉之前的「npm run electron:dev」终端），或在 PowerShell 中执行：\n' +
        `  Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue | ` +
        'Select-Object -ExpandProperty OwningProcess | Sort-Object -Unique | ' +
        'ForEach-Object { Stop-Process -Id $_ -Force }\n' +
        `也可执行：npx kill-port ${port}`,
    );
    process.exit(1);
  }
  // eslint-disable-next-line no-console
  console.error('[electron:dev] Port check failed:', err);
  process.exit(1);
});
server.listen(port, () => {
  server.close(() => process.exit(0));
});
