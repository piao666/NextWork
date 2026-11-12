# 登出 clobber channels 段致钉钉/微信 cron 投递全灭 —— 修复留痕

- 日期：2026-11-10
- 事故现场：2026-11-19 用户机器 zskjyxgs（NextWorkTest 1.1.1），会话诊断包 `钉钉 私聊-b5cf3031-20261109-194046.zip` + 全量日志包 `NextWork-logs-20261109-195137.zip`
- 表象：定时任务「发送英语口语对话」（钉钉机器人·波西单聊）重试后 run 成功，投递失败，运行历史「未投递」

## 根因链（日志 + 磁盘配置双证）

| 时间 | 事件 |
|---|---|
| 15:00–17:36 | 投递正常（`[ChannelSync] synced IM conversation after cron delivery`） |
| 18:00:32 | 四个 cron job 报余额不足（预扣费 403，剩 ¥0.003）——用户看到的原始提示 |
| 18:03:27 | **用户登出** → `auth-logout-server-models-cleared` 最小化 sync → **channels 段整段被 clobber** |
| 18:03:32 | 磁盘留下 `openclaw.json.clobbered.2026-11-09T10-03-32-199Z`（channels 只剩 plugins 入口一行）——铁证 |
| 18:53:37 | 重新登录，网关重启；磁盘 channels 仍为空 → 钉钉账号运行时未拉起 |
| 18:58:36 | im-config-change 恢复 channels 配置，`config.set` RPC 热送达成功 |
| 18:59:02 | 收敛判定 `NO RESTART, deferred hard-cap restart moot: gateway confirmed on-disk config (delivery mode=rpc)` —— **跳过重启** |
| 19:36–19:37 | 用户点重试 → run 28e28826 成功 → 投递撞 `Invalid DingtalkConfig: clientId is required for token caching` → 「未投递」 |

同根因受害面：weixin job（d8803219）19:00 起报 `weixin not configured`。

核心误判：**config.set 热送达 ack ≠ 通道账号运行时活着**。连接器账号只在网关 spawn / `channels.start` 时构建，热应用不会补。引擎侧证据：gateway-bundle.mjs 的 `channels.start` handler 用 `cfg: T7({config: n.getRuntimeConfig()})`（读运行时当前配置）；dingtalk-connector `src/channel.ts` 的 `startAccount` 从 `ctx.cfg` 解析账号并写入 DWS 凭据。

## 修复两处

### 1. 登出最小化 sync 保留 channels 段（治本）

`src/main/libs/openclawConfigSync.ts` `writeMinimalConfig`：原本只保留 plugins（省 `${LOBSTER_*}` 占位符）与 agents（模型接线），channels 整段丢失。现与 plugins 同一理由保留 `existing.channels`——IM 账号是 app 本地配置，不依赖服务端登录，占位符引用的 env 注入不受登出影响。

### 2. 免重启判定增加通道运行时对账（治兜底）

`src/main/main.ts` deferred hard-cap 收敛判定（`delivery mode=rpc/applied` 即 NO RESTART 处）：新增 `reconcileChannelAccountsWithConfig`——

1. 读盘上配置列出 enabled 账号（`channels.<channel>.accounts.<id>`，`enabled` truthy 才算，与插件 `!account.enabled` 跳过语义对齐）；
2. `channels.status` RPC 探测运行时（镜像 imGatewayManager 的 `{ probe: false, timeoutMs: 2000 }` 形状）；
3. `running !== true` 的账号逐个 `channels.start` 拉起（读热应用后的运行时配置，clientId 可正确取到；微信 QR 登录后的通道恢复走的同一条 RPC）；
4. **拉不起来 → satisfied=false → 硬重启照常兜底**（fail-closed）；探测本身失败（老网关无该 RPC）→ 视作满足，维持修复前行为——RPC client 刚被 config.set ack 过，探测失败属异常通道，不值得为它杀进程（避免复活 2026-11-02「硬超时穿透活跃守卫杀 2 条在跑轮次」的旧病）。

日志签名：`[ChannelReconcile] channels.start acked: <channel>/<accountId>`、`NO RESTART ... channels=<detail>`、`deferred hard-cap: channel accounts not recoverable via hot start (...) — hard restart proceeds`。

## 验证

- `npx tsc --project electron-tsconfig.json` 零错误
- `npx vitest run src/main/libs/openclawConfigSync.runtime.test.ts` 109/109（含新增 `preserves the channels section across a logout (model-less) sync`）
- `npx vitest run src/main/libs/openclawConfigSync.test.ts src/main/libs/openclawConfigDelivery.test.ts` 58/58；`openclawConfigSyncGate.test.ts` 114/114（与前次跑合并计数）

## 用户侧即时自救（旧版本）

重启客户端即可恢复：磁盘配置 18:58 起已正确，只差网关重启拉起账号。

## 本轮没有覆盖

- `openclaw.json.clobbered.*` 备份文件本身未清理，也不作为恢复源（只作取证证据）。
- delivery-recovery 台账卡 `send_attempt_started`「拒绝盲重放」是防重设计，未改动。
- 18:53 重启时网关侧为何没有用 plugins 入口拉起连接器（当时盘上无 channels，属既定行为），不在本轮修复面。
- 网关插件（dingtalk-connector）为 vendored 打包产物，本轮纯客户端侧修复，无需重建 vendor。
