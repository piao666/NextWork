/**
 * Fixed-port binding for loopback services whose ports end up inside the
 * engine's openclaw.json (token proxy baseUrl, OpenAI-compat proxy baseUrl,
 * MCP bridge callbackUrl).
 *
 * Why fixed ports: those URLs make the config content change on every boot
 * when the ports are OS-assigned (`listen(0)`), and the engine hashes config
 * *content* (not mtime) for its startup migration checkpoint — so every boot
 * looked like a config change and re-ran the full preflight (~12.8s). Stable
 * ports keep openclaw.json byte-identical across restarts, letting the
 * checkpoint fast path hold. See
 * docs/development/2026-09-11-coldboot-analysis-app-config-sync.md (B1).
 */
import http from 'http';

/** Port bases, three candidates each, ranges must not overlap. */
export const LOOPBACK_FIXED_PORT_BASES = {
  openClawTokenProxy: 47_880,
  coworkOpenAICompatProxy: 47_883,
  mcpBridge: 47_886,
} as const;

const CANDIDATE_COUNT = 3;

/** The listen candidates for a base port: [base, base + 1, base + 2]. */
export function loopbackPortCandidates(basePort: number): number[] {
  return Array.from({ length: CANDIDATE_COUNT }, (_, index) => basePort + index);
}

/**
 * Bind `server` on `host`, trying `candidates` in order. A busy port
 * (EADDRINUSE) falls through to the next candidate; when every candidate is
 * taken the server is bound on an OS-assigned port (listen(0)) — i.e. the
 * pre-fix behavior, degrading to "one config rewrite this boot" instead of a
 * hard failure. Resolves with the bound port; rejects on any non-EADDRINUSE
 * error.
 */
export function listenWithLoopbackPortCandidates(
  server: http.Server,
  host: string,
  candidates: number[],
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const queue: number[] = [...candidates, 0];
    let settled = false;

    // Kept attached after settle so a post-listen server error stays handled
    // (silent here; callers attach their own logger once bound).
    const onError = (err: NodeJS.ErrnoException): void => {
      if (settled) return;
      if (err.code === 'EADDRINUSE') {
        tryNext();
        return;
      }
      settled = true;
      reject(err);
    };

    const onListening = (): void => {
      if (settled) return;
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      if (typeof port !== 'number') {
        settled = true;
        reject(new Error('Failed to read the bound loopback port'));
        return;
      }
      settled = true;
      resolve(port);
    };

    const tryNext = (): void => {
      if (settled) return;
      const port = queue.shift();
      if (port === undefined) {
        settled = true;
        reject(new Error('Exhausted loopback listen candidates'));
        return;
      }
      server.listen(port, host);
    };

    server.on('error', onError);
    server.on('listening', onListening);
    tryNext();
  });
}
