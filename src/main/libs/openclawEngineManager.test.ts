import { describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => process.cwd(),
    isPackaged: false,
  },
  utilityProcess: {
    fork: vi.fn(),
  },
}));

import {
  buildOpenClawCompileCacheEnv,
  buildOpenClawGatewayExecArgv,
  gatewayPortSegmentStartForProfile,
  isOpenClawConfigStartupFailure,
  isOpenClawGatewayHeapOutOfMemory,
  isOpenClawGatewayNonRetryableStartupFailure,
  isOpenClawGatewayStateMigrationStartupFailure,
  isStrippedProviderEnvKey,
  probeOpenClawGatewayStartup,
} from './openclawEngineManager';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';

describe('gatewayPortSegmentStartForProfile', () => {
  test('gives every profile its own 81-port segment, back to back', () => {
    // 2026-10-26「测试包与正式包要能同时开」：每个 profile 的完整扫描区间是
    // [start, start + GATEWAY_PORT_SCAN_LIMIT]，段长必须正好是「上限 + 1」，
    // 少一个就会在段边界上和相邻 profile 撞同一个端口。
    const profiles: NextworkAppProfile[] = ['prod', 'test', 'dev-prod', 'dev'];
    const starts = profiles.map(profile => gatewayPortSegmentStartForProfile(profile));

    // 步长 81（扫描上限 + 1）加上首尾相接，等价于「任意两个 profile 的完整扫描
    // 区间 [start, start + 80] 互不相交」。
    for (let i = 1; i < starts.length; i += 1) {
      expect(starts[i] - starts[i - 1]).toBe(81);
    }
  });

  test('keeps production on the port it already runs on', () => {
    expect(gatewayPortSegmentStartForProfile('prod')).toBe(18_789);
  });
});

describe('buildOpenClawCompileCacheEnv', () => {
  test('prevents the packaged launcher from respawning Electron Helper', () => {
    expect(buildOpenClawCompileCacheEnv('/tmp/openclaw-cache')).toEqual({
      NODE_COMPILE_CACHE: '/tmp/openclaw-cache',
      OPENCLAW_PACKAGED_COMPILE_CACHE_RESPAWNED: '1',
    });
  });
});

describe('buildOpenClawGatewayExecArgv', () => {
  test('adds a gateway heap limit when NODE_OPTIONS is empty', () => {
    expect(buildOpenClawGatewayExecArgv(undefined)).toEqual(['--max-old-space-size=4096']);
  });

  test('adds a gateway heap limit alongside unrelated NODE_OPTIONS', () => {
    expect(buildOpenClawGatewayExecArgv('--trace-warnings')).toEqual(['--max-old-space-size=4096']);
  });

  test('respects an existing max old space setting with equals syntax', () => {
    expect(buildOpenClawGatewayExecArgv('--max-old-space-size=8192 --trace-warnings')).toEqual([]);
  });

  test('respects an existing max old space setting with space syntax', () => {
    expect(buildOpenClawGatewayExecArgv('--max-old-space-size 8192 --trace-warnings')).toEqual([]);
  });
});

describe('probeOpenClawGatewayStartup', () => {
  test('does not admit a listening gateway while startup is still pending', async () => {
    const fetcher = vi.fn(async () => new Response(
      JSON.stringify({ ok: false, status: 'starting', pendingReason: 'startup-sidecars' }),
      { status: 503, headers: { 'content-type': 'application/json' } },
    ));

    const result = await probeOpenClawGatewayStartup(18789, 25, fetcher);

    expect(result).toEqual({
      ready: false,
      detail: '/startupz → HTTP 503, status=starting',
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:18789/startupz', 25);
  });

  test('admits the gateway only after startupz explicitly reports started', async () => {
    const fetcher = vi.fn(async () => new Response(
      JSON.stringify({ ok: true, status: 'started' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));

    await expect(probeOpenClawGatewayStartup(18789, 25, fetcher)).resolves.toMatchObject({
      ready: true,
    });
  });

  test('rejects a successful HTTP response without the startup contract', async () => {
    const fetcher = vi.fn(async () => new Response(
      JSON.stringify({ ok: true, status: 'live' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));

    await expect(probeOpenClawGatewayStartup(18789, 25, fetcher)).resolves.toMatchObject({
      ready: false,
    });
  });

  test('falls back to the legacy ready contract only when startupz is unavailable', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 404 }))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ ready: true, failing: [] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ));

    const result = await probeOpenClawGatewayStartup(18789, 25, fetcher);

    expect(result.ready).toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:18789/startupz', 25);
    expect(fetcher).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:18789/ready', 25);
  });
});

describe('isOpenClawConfigStartupFailure', () => {
  test('matches OpenClaw config validation failures', () => {
    expect(isOpenClawConfigStartupFailure([
      '[stderr] Error: Invalid config at /Users/test/Library/Application Support/LobsterAI/openclaw/state/openclaw.json.',
      '[stderr] - models.providers.openai.api: invalid config: unsupported value',
    ].join('\n'))).toBe(true);
  });

  test('matches JSON5 parse failures for openclaw.json', () => {
    expect(isOpenClawConfigStartupFailure(
      '[stderr] JSON5 parse failed: invalid character at 4:3 in openclaw.json'
    )).toBe(true);
  });

  test('matches schema validation messages', () => {
    expect(isOpenClawConfigStartupFailure(
      '[stderr] Config validation failed: plugins.allow: unknown plugin id'
    )).toBe(true);
  });

  test('does not match unrelated runtime configuration errors', () => {
    expect(isOpenClawConfigStartupFailure(
      '[stderr] Invalid configuration: region from ARN does not match client region'
    )).toBe(false);
  });

  // 网易 selfheal D1 平移的边界保护：插件失败文案不得混进 config 判定，
  // 两者抑制重启但错误指引不同（Quick Repair vs 插件重装）。
  test('does not match plugin verification refusals', () => {
    expect(isOpenClawConfigStartupFailure(
      '[gateway] plugin verification failed, refusing to report the gateway ready'
    )).toBe(false);
  });
});

describe('isOpenClawGatewayNonRetryableStartupFailure', () => {
  test('matches the gateway refusing to report ready after plugin verification', () => {
    expect(isOpenClawGatewayNonRetryableStartupFailure(
      '[stderr] [gateway] refusing to report the gateway ready: plugin openai-completions failed verification'
    )).toBe(true);
  });

  test('matches the unsafe plugin manifest path refusal', () => {
    expect(isOpenClawGatewayNonRetryableStartupFailure(
      '[stderr] Error: unsafe plugin manifest path: manifest.json nlink=2 outside managed root'
    )).toBe(true);
  });

  // 启动收敛竞态与插件校验失败共用同一句 "refusing to report the gateway ready"，
  // 但处置相反：前者是并发竞态、引擎自己在话里写了「Restart OpenClaw」，重启即好；
  // 判死会让启动后首次发送无回复、只能手动重试（2026-10-13 报）。
  test('does not treat the startup-convergence migration race as non-retryable', () => {
    expect(isOpenClawGatewayNonRetryableStartupFailure(
      '[stderr] OpenClaw plugin migration inputs changed during startup convergence; '
      + 'refusing to report the gateway ready. Restart OpenClaw so state migrations run '
      + 'against the final config and plugin inventory.'
    )).toBe(false);
  });

  test('does not match config validation failures', () => {
    expect(isOpenClawGatewayNonRetryableStartupFailure(
      '[stderr] Config validation failed: plugins.allow: unknown plugin id'
    )).toBe(false);
  });

  test('does not classify ordinary gateway disconnects as non-retryable', () => {
    expect(isOpenClawGatewayNonRetryableStartupFailure(
      '[stderr] gateway websocket closed with code=1006'
    )).toBe(false);
  });

  // 2026-11-03 线上事故回归（TWT 机，双代运行时共写一库）：迁移失败文案同样含
  // "refusing to report the gateway ready"，但它不是插件问题——被插件判死吞掉后
  // 文案指「重装运行时」，用户照做无效。它由独立的 state-migration 判定接管。
  test('does not claim state-database migration refusals as plugin failures', () => {
    expect(isOpenClawGatewayNonRetryableStartupFailure(
      '[stderr] OpenClaw startup migrations did not complete cleanly; refusing to report the gateway ready.'
    )).toBe(false);
  });
});

describe('isOpenClawGatewayStateMigrationStartupFailure', () => {
  test('matches the startup-migrations refusal from the 1103 incident log', () => {
    expect(isOpenClawGatewayStateMigrationStartupFailure(
      '[stderr] OpenClaw startup migrations did not complete cleanly; refusing to report the gateway ready.'
    )).toBe(true);
  });

  test('matches the doctor warning about shared state schema migration', () => {
    expect(isOpenClawGatewayStateMigrationStartupFailure(
      'Doctor warnings - Failed migrating shared state database schema at '
      + 'C:\\openclaw-8.1\\state\\state\\openclaw.sqlite: Error: SQLite schema is '
      + 'incomplete or noncanonical'
    )).toBe(true);
  });

  // 边界：竞态豁免（引擎明示「Restart OpenClaw」，重启即好）与「migrations were
  // skipped … Retry startup」（同样引擎明示可重试）都不得进此判死分支。
  test('does not match the startup-convergence race that restart heals', () => {
    expect(isOpenClawGatewayStateMigrationStartupFailure(
      '[stderr] OpenClaw plugin migration inputs changed during startup convergence; '
      + 'refusing to report the gateway ready. Restart OpenClaw so state migrations run '
      + 'against the final config and plugin inventory.'
    )).toBe(false);
  });

  test('does not match the retryable skipped-migrations guard', () => {
    expect(isOpenClawGatewayStateMigrationStartupFailure(
      'OpenClaw startup migrations were skipped because the selected config changed '
      + 'during startup; refusing to report the gateway ready. Retry startup so the new '
      + 'config can be validated.'
    )).toBe(false);
  });

  test('does not match plugin verification refusals', () => {
    expect(isOpenClawGatewayStateMigrationStartupFailure(
      '[gateway] plugin verification failed, refusing to report the gateway ready'
    )).toBe(false);
  });
});

describe('isOpenClawGatewayHeapOutOfMemory', () => {
  test('matches the V8 fatal heap OOM emitted by the gateway', () => {
    expect(isOpenClawGatewayHeapOutOfMemory(
      'FATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - JavaScript heap out of memory',
    )).toBe(true);
  });

  test('matches the alternate mark-compacts heap limit signature', () => {
    expect(isOpenClawGatewayHeapOutOfMemory(
      'FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed',
    )).toBe(true);
  });

  test('does not classify ordinary gateway disconnects as heap OOM', () => {
    expect(isOpenClawGatewayHeapOutOfMemory(
      'gateway websocket closed with code=1006',
    )).toBe(false);
  });
});

describe('isStrippedProviderEnvKey', () => {
  // 网易 selfheal 簇问题 2 平移：剥离名单必须覆盖 provider catalog 的全部
  // providers[].envVars ——漏一个，用户系统 env 里恰有该 key 时 8.1 runtime
  // 就自动安装对应官方 provider 插件 → unconsented → "refusing to report
  // the gateway ready" → 命中非重试判定进 error 态（本该直接不发生）。
  test('strips every provider-catalog model key', () => {
    for (const key of [
      'DEEPSEEK_API_KEY', 'QWEN_API_KEY', 'DASHSCOPE_API_KEY', 'KIMI_API_KEY',
      'MOONSHOT_API_KEY', 'ZAI_API_KEY', 'Z_AI_API_KEY', 'VOLCANO_ENGINE_API_KEY',
      'STEPFUN_API_KEY', 'QIANFAN_API_KEY', 'XIAOMI_API_KEY', 'GROQ_API_KEY',
      'MISTRAL_API_KEY', 'CHUTES_OAUTH_TOKEN', 'MODEL_API_KEY',
    ]) {
      expect(isStrippedProviderEnvKey(key)).toBe(true);
    }
  });

  test('keeps app-managed LOBSTER-prefixed keys (the real credential channel)', () => {
    expect(isStrippedProviderEnvKey('LOBSTER_APIKEY_DEEPSEEK')).toBe(false);
    expect(isStrippedProviderEnvKey('LOBSTER_EMAIL_DEEPSEEK_APIKEY')).toBe(false);
  });

  test('does not strip channel connector or webSearch keys (may be user-intended)', () => {
    expect(isStrippedProviderEnvKey('SLACK_BOT_TOKEN')).toBe(false);
    expect(isStrippedProviderEnvKey('DISCORD_BOT_TOKEN')).toBe(false);
    expect(isStrippedProviderEnvKey('BRAVE_API_KEY')).toBe(false);
    expect(isStrippedProviderEnvKey('TAVILY_API_KEY')).toBe(false);
  });

  test('is case-sensitive on exact catalog names', () => {
    expect(isStrippedProviderEnvKey('deepseek_api_key')).toBe(false);
  });
});
