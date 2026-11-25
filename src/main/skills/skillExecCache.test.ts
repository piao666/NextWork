// 11-17 exec 执行缓存根定位与启动清扫单测(与 runtime skill-exec-cache.ts 同公式)。
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { getSkillExecCacheRoot, sweepSkillExecCache } from './skillExecCache';

describe('skillExecCache (app side)', () => {
  it('root formula per platform mirrors the runtime module', () => {
    const root = getSkillExecCacheRoot('C:/Users/u/AppData/Roaming/NextWorkDev');
    const appName = 'NextWorkDev';
    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA;
      if (localAppData) {
        expect(path.resolve(root)).toBe(path.resolve(path.join(localAppData, appName, 'skill-exec-cache')));
      }
    } else if (process.platform === 'darwin') {
      expect(root).toBe(path.join(os.homedir(), 'Library', 'Caches', appName, 'skill-exec-cache'));
    } else {
      expect(root).toContain('.cache');
    }
  });

  it('sweep removes materialized trees and tolerates a missing root', () => {
    // 用真实公式造一个假物化树(临时改 LOCALAPPDATA 不可行——用真实根测试删除)。
    const root = getSkillExecCacheRoot('C:/Users/u/AppData/Roaming/NextWorkDev');
    fs.mkdirSync(path.join(root, 'demo-skill', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'demo-skill', 'scripts', 'run.js'), 'console.log(1)');
    sweepSkillExecCache('C:/Users/u/AppData/Roaming/NextWorkDev');
    expect(fs.existsSync(path.join(root, 'demo-skill'))).toBe(false);
    // 幂等:再次清扫不抛错。
    expect(() => sweepSkillExecCache('C:/Users/u/AppData/Roaming/NextWorkDev')).not.toThrow();
  });
});
