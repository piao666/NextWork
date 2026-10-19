import net from 'node:net';

export function canListenOnLoopback(): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;

    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      server.removeAllListeners();
      resolve(result);
    };

    server.once('error', () => {
      finish(false);
    });

    server.listen(0, '127.0.0.1', () => {
      server.close(() => finish(true));
    });
  });
}
