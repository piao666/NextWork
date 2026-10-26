import { afterEach, expect, test, vi } from 'vitest';

import { configService } from './config';
import { getEmployeeCascadeUrl } from './endpoints';

const mockTestMode = (testMode: boolean) => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({
    app: { testMode },
  } as ReturnType<typeof configService.getConfig>);
};

afterEach(() => {
  vi.restoreAllMocks();
});

// 2026-10-26：原先这里还有 4 个用例断言网易门户 URL
// （c.youdao.com/dict/hardware/*/nextclaw-portal.html 的 profile / recharge / invitation /
// pricing / credits_reset）。那些派生函数已删除，用例随之移除。
test('employee cascade url uses the production backend directly', () => {
  mockTestMode(false);

  expect(getEmployeeCascadeUrl()).toBe(
    'https://nextclaw-server.maas.com.cn/api/admin/digital-employee/primary-category/cascade',
  );
});

test('employee cascade url uses the test backend directly', () => {
  mockTestMode(true);

  expect(getEmployeeCascadeUrl()).toBe(
    'https://nextclaw-server-test.maas.com.cn/api/admin/digital-employee/primary-category/cascade',
  );
});
