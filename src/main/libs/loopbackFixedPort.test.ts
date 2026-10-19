import http from 'http';
import { afterEach, describe, expect, test } from 'vitest';

import { canListenOnLoopback } from '../../../tests/loopback';
import {
  listenWithLoopbackPortCandidates,
  LOOPBACK_FIXED_PORT_BASES,
  loopbackPortCandidates,
} from './loopbackFixedPort';

const canUseLoopback = await canListenOnLoopback();
const describeIfLoopback = canUseLoopback ? describe : describe.skip;

// Dedicated base for these tests so they never collide with the shipped
// service bases or another test file binding those.
const TEST_BASE = 47_890;

const openServers: http.Server[] = [];

function createServer(): http.Server {
  const server = http.createServer();
  openServers.push(server);
  return server;
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

afterEach(async () => {
  const servers = openServers.splice(0, openServers.length);
  for (const server of servers) {
    server.closeAllConnections?.();
    await closeServer(server);
  }
});

describe('loopbackPortCandidates', () => {
  test('expands a base into three consecutive candidates', () => {
    expect(loopbackPortCandidates(TEST_BASE)).toEqual([TEST_BASE, TEST_BASE + 1, TEST_BASE + 2]);
  });

  test('shipped service bases do not overlap and sit below the ephemeral range', () => {
    const bases: number[] = [
      LOOPBACK_FIXED_PORT_BASES.openClawTokenProxy,
      LOOPBACK_FIXED_PORT_BASES.coworkOpenAICompatProxy,
      LOOPBACK_FIXED_PORT_BASES.mcpBridge,
    ];

    for (const base of bases) {
      expect(base).toBeLessThan(49_152); // Windows ephemeral range starts at 49152
    }

    const allPorts = bases.flatMap((base) => loopbackPortCandidates(base));
    expect(new Set(allPorts).size).toBe(allPorts.length);
  });
});

describeIfLoopback('listenWithLoopbackPortCandidates', () => {
  test('binds the first candidate when it is free', async () => {
    const server = createServer();

    const port = await listenWithLoopbackPortCandidates(
      server,
      '127.0.0.1',
      loopbackPortCandidates(TEST_BASE),
    );

    expect(port).toBe(TEST_BASE);
    expect(server.listening).toBe(true);
  });

  test('falls through to the next candidate when one is busy', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => {
      blocker.once('error', () => resolve());
      blocker.listen(TEST_BASE, '127.0.0.1', () => resolve());
    });
    expect(blocker.listening).toBe(true);

    const server = createServer();

    const port = await listenWithLoopbackPortCandidates(
      server,
      '127.0.0.1',
      loopbackPortCandidates(TEST_BASE),
    );

    expect(port).toBe(TEST_BASE + 1);
  });

  test('falls back to an OS-assigned port when every candidate is busy', async () => {
    const candidates = loopbackPortCandidates(TEST_BASE);
    for (const port of candidates) {
      const blocker = createServer();
      await new Promise<void>((resolve) => {
        blocker.once('error', () => resolve());
        blocker.listen(port, '127.0.0.1', () => resolve());
      });
      expect(blocker.listening).toBe(true);
    }

    const server = createServer();

    const port = await listenWithLoopbackPortCandidates(server, '127.0.0.1', candidates);

    expect(port).toBeGreaterThan(0);
    expect(candidates).not.toContain(port);
  });

  test('keeps separate base ranges usable at the same time', async () => {
    // Mirrors app boot: token proxy, OpenAI-compat proxy, and MCP bridge each
    // take their own fixed port without stepping on each other.
    const bases = [47_893, 47_896, 47_899];

    const ports = await Promise.all(
      bases.map((base) => {
        const server = createServer();
        return listenWithLoopbackPortCandidates(server, '127.0.0.1', loopbackPortCandidates(base));
      }),
    );

    expect(ports).toEqual(bases);
  });
});
