# 网关启动失败「Unrecognized key: runRetentionDays」——下发闸修复留痕

- 日期：2026-11-09
- 现场：fengyan 机（dev 包 NextWorkDev，KoniKoni 1.1.1），网关连挂 4 次后弹
  「引擎配置无效，网关启动已停止」。用户点过一键修复，无效。
- 日志铁证：`openclaw.json:1325 — cron: Unrecognized key: "runRetentionDays"`，gateway exit 78。

## 根因

`openclawConfigSync` 的 cron 配置块**无条件**写 `runRetentionDays: 90`（[S4/P-02]，
2026-10-16 事故口径）。但这个键是引擎侧 2026-10-21 才落的（commit `05cbdc71e`
[ST-T110]，CronConfig + zod schema），且**只存在于本分支的引擎源码**——版本号
自始至终是 `2026.8.1`，没变过。

判死链：旧 schema runtime（无该键）收到 config → zod 校验 exit 78 → 客户端
`isOpenClawConfigStartupFailure` 判 config 失败 → 抑制自动重启、进 error 态。
**一键修复无效的原因**：修复只重建 openclaw.json，下次 config sync 又把键写回去，
死循环。与 2026-11-03 台账 1030 行记录的同类（多分支 vendor 构建互踩）同根。

`usesOpenClaw831ConfigSchema()` 为什么护不住：它只看版本号「2026.8+」，而
`runRetentionDays` 的门槛比 `skipMissedJobs` 晚一个月且**不改版本号**；台账里
main 系 bundle 构建时间晚于 10-21 但同样没有这个键——**版本号和构建时间都判
不出这道坎**。

## 修复（app 侧，`src/main/libs/openclawConfigSync.ts`）

新增 `engineSupportsRunRetentionDays()` 能力闸，照抄 `skipMissedJobs` 的条件下发
模式，但判据换成**runtime 产物字节探测**：

- 读 `engineManager.getRuntimeRoot()` 下的 `gateway-bundle.mjs`（网关实际入口，
  zod schema 编译进 bundle），`Buffer.indexOf('runRetentionDays')` 原始字节搜索
  （ASCII 字面量，无需 utf8 解码 32MB）；
- **fail-closed**：runtime root 缺失 / bundle 不存在 / 读失败 → 一律不发键
  （引擎退回默认 7 天保留，可接受；网关打死不可接受）；
- 缓存按 `root + bundle mtime`，dev 流程原地重建 vendor 后不用重启 app 即重新探测。

无 build-info 版本推断、无 commit 白名单——「bundle 里有没有这个字面量」是唯一
诚实信号。

## 验证

- `npx tsc --noEmit --project electron-tsconfig.json` 零错误
- `npx vitest run src/main/libs/openclawConfigSync.runtime.test.ts` → 108 passed
  （含新回归锁 `gates cron.runRetentionDays on the runtime bundle capability`：
  假 runtime bundle 无字面量 → 不发键；有字面量 → 发 90）
- `openclawConfigSync.test.ts` 140 全绿无回归

## 部署提醒

fengyan 机要吃到这个修复必须换新包——旧包里 sync 无条件写键，手工删
openclaw.json 里的键也活不过下一次 sync（isDeepStrictEqual 比对后会写回）。

## 本轮没有覆盖

- **05cbdc71e 没走补丁轨**：`runRetentionDays` 引擎改动直改了 openclaw 源码，
  `scripts/patches/v2026.8.1/` 里没有对应 patch，apply 脚本也未登记
  （grep `NOT REGISTERED`）——vendor 从干净上游重建时会丢这个键（届时本闸会
  正确地不发键、引擎退 7 天，不炸但保留期回退）。补 patch 是独立待办，未在本轮做。
- 引擎侧把「未知键」降级为 warning 而非拒启（上游行为，不动）。
