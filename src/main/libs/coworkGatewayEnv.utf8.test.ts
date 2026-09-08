import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Regression guard (2026-08-28): openclawEngineManager.startGateway now routes
// its child-process env through applyPackagedEnvOverrides so skill scripts
// (python / git-bash / powershell) emit UTF-8 on GBK/CP936 Windows hosts.
// Without these vars python pipelines output GBK bytes and the gateway decodes
// them as UTF-8 -> mojibake (openclaw#113219, #119483).
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => process.env.TEMP || process.cwd(),
    getName: () => 'nextwork-test',
    getLocale: () => 'zh-CN',
    getVersion: () => '0.0.0-test',
    setAppLogsPath: () => undefined,
  },
}));

import { applyPackagedEnvOverrides, getNodeToolEnv } from './coworkUtil';

describe('gateway env UTF-8 injection (Windows)', () => {
  const maybeIt = process.platform === 'win32' ? it : it.skip;

  maybeIt('getNodeToolEnv carries PYTHONUTF8 / LC_ALL / LANG / BASH_ENV', async () => {
    const env = await getNodeToolEnv();
    expect(env.PYTHONUTF8).toBe('1');
    expect(env.PYTHONIOENCODING).toBe('utf-8');
    expect(env.LC_ALL).toBe('C.UTF-8');
    expect(env.LANG).toBe('C.UTF-8');
    expect(env.LESSCHARSET).toBe('utf-8');
    expect(env.MSYS2_PATH_TYPE).toBe('inherit');
    expect(env.BASH_ENV).toBeTruthy();
  });

  maybeIt('applyPackagedEnvOverrides does not clobber existing UTF-8 vars', () => {
    const env: Record<string, string | undefined> = {
      PYTHONUTF8: '1',
      LC_ALL: 'en_US.UTF-8',
      LANG: 'en_US.UTF-8',
    };
    applyPackagedEnvOverrides(env);
    expect(env.PYTHONUTF8).toBe('1');
    expect(env.LC_ALL).toBe('en_US.UTF-8');
    expect(env.LANG).toBe('en_US.UTF-8');
  });

  // Full-chain proof: run the exact bash-tool shape the engine uses (git-bash
  // -> python print with Chinese) with the gateway env our fix builds. The
  // captured bytes must be UTF-8, not GBK. This is the mojibake source from
  // the customer report (contract-review skill output garbled on CP936).
  maybeIt('gateway env makes git-bash python tool output UTF-8 (no mojibake)', async () => {
    const gitBash = [
      'C:/Program Files/Git/bin/bash.exe',
      'C:/Program Files/Git/usr/bin/bash.exe',
      'C:/Program Files (x86)/Git/bin/bash.exe',
    ].find((candidate) => existsSync(candidate));
    if (!gitBash) {
      return; // no Git for Windows on this test host; nothing to prove
    }

    const env = await getNodeToolEnv();
    // prettier-ignore
    const output = execFileSync(gitBash, ['-c', 'python -c "print(\'网络设置页签\')"'], {
      encoding: 'buffer',
      env: { ...env, PATH: env.PATH }, // keep shim-preserved PATH
    });
    const text = output.toString('utf8');
    expect(text).toContain('网络设置页签');
    expect(text).not.toContain('\uFFFD');

    // Negative control: without the injected UTF-8 vars the same git-bash
    // + python invocation yields GBK bytes that decode as mojibake.
    const rawOutput = execFileSync(gitBash, ['-c', 'python -c "print(\'\u7F51\u7EDC\u8BBE\u7F6E\u9875\u7B7E\')"'], {
      encoding: 'buffer',
      env: { ...process.env },
    });
    expect(rawOutput.toString('utf8')).not.toContain('\u7F51\u7EDC\u8BBE\u7F6E\u9875\u7B7E');
  });
});