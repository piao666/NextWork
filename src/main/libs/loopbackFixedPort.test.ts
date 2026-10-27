import { EventEmitter } from 'events';
import http from 'http';
import { afterEach, describe, expect, test } from 'vitest';

import { canListenOnLoopback } from '../../../tests/loopback';
import {
  isFallthroughListenErrorCode,
  listenWithLoopbackPortCandidates,
  LOOPBACK_FIXED_PORT_BASES,
  loopbackPortBasesForProfile,
  loopbackPortCandidates,
} from './loopbackFixedPort';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';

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

  test('every profile segment is disjoint and stays below the ephemeral range', () => {
    // 2026-10-26「测试包与正式包要能同时开」：四个 profile 的候选链必须在数值上
    // 不可能相交，否则同机双开时后启动的那个包必然抢占失败。
    const profiles: NextworkAppProfile[] = ['prod', 'test', 'dev-prod', 'dev'];
    const allPorts = profiles.flatMap((profile) => (
      Object.values(loopbackPortBasesForProfile(profile))
        .flatMap((base) => loopbackPortCandidates(base))
    ));

    expect(new Set(allPorts).size).toBe(allPorts.length);
    for (const port of allPorts) {
      expect(port).toBeLessThan(49_152);
    }
  });

  test('the prod segment keeps the ports production already runs on', () => {
    // 这条是护栏：分段改造不该动到生产在用的三个端口。
    expect(loopbackPortBasesForProfile('prod')).toEqual({
      openClawTokenProxy: 47_880,
      coworkOpenAICompatProxy: 47_883,
      mcpBridge: 47_886,
    });
  });
});

describe('isFallthroughListenErrorCode', () => {
  test('accepts busy and reserved-port codes, rejects everything else', () => {
    expect(isFallthroughListenErrorCode('EADDRINUSE')).toBe(true);
    expect(isFallthroughListenErrorCode('EACCES')).toBe(true);
    expect(isFallthroughListenErrorCode('EPERM')).toBe(true);
    expect(isFallthroughListenErrorCode('EAFNOSUPPORT')).toBe(false);
    expect(isFallthroughListenErrorCode(undefined)).toBe(false);
  });
});

/**
 * A stand-in for `http.Server` that replays scripted listen outcomes instead of
 * talking to the OS. Reserved-port blocks cannot be conjured inside a test, so
 * this is the only way to exercise the EACCES path that took a customer machine
 * down on 2026-10-26.
 */
type ScriptedServer = {
  listen: (port: number, host: string) => void;
  address: () => { port: number };
  on: (event: string, listener: (arg: never) => void) => void;
  emit: (event: string, arg?: unknown) => boolean;
};

function createScriptedServer(
  failures: Map<number, string>,
  assignedPort: number,
): { server: http.Server; attempted: number[] } {
  const attempted: number[] = [];
  let boundPort = 0;
  const server = new EventEmitter() as unknown as ScriptedServer;

  server.listen = (port: number): void => {
    attempted.push(port);
    boundPort = port === 0 ? assignedPort : port;
    queueMicrotask(() => {
      const code = failures.get(port);
      if (code) {
        const err = new Error(`listen ${code}: permission denied 127.0.0.1:${port}`);
        (err as NodeJS.ErrnoException).code = code;
        server.emit('error', err);
        return;
      }
      server.emit('listening');
    });
  };
  server.address = () => ({ port: boundPort });

  return { server: server as unknown as http.Server, attempted };
}

describe('listenWithLoopbackPortCandidates error handling', () => {
  test('walks past EACCES candidates to the OS-assigned port', async () => {
    // 2026-10-26 客户机现场：Hyper-V 的保留段漂到 47517-48121，三个服务的
    // 九个候选端口一个不剩全被覆盖，每次 bind 都回 WSAEACCES。修复前这里
    // 直接从第一个候选 reject，token proxy 与 OpenAI 兼容代理双双起不来，
    // 会话报「本地 AI 服务连接恢复失败」、发送消息弹套餐购买弹窗。
    const candidates = [47_880, 47_881, 47_882];
    const failures = new Map(candidates.map((port) => [port, 'EACCES']));
    const { server, attempted } = createScriptedServer(failures, 49_999);

    const port = await listenWithLoopbackPortCandidates(server, '127.0.0.1', candidates);

    expect(port).toBe(49_999);
    expect(attempted).toEqual([...candidates, 0]);
  });

  test('still rejects an error that another port would not fix', async () => {
    const { server } = createScriptedServer(new Map([[47_880, 'EAFNOSUPPORT']]), 49_999);

    await expect(
      listenWithLoopbackPortCandidates(server, '127.0.0.1', [47_880]),
    ).rejects.toThrow(/EAFNOSUPPORT/);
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
