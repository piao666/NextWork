# NEXTWORK 任务执行链路性能测试（非功能测试）

目标：**测试对比 NEXTWORK 目前存在哪些问题（慢 / 性能 / 准确率）**，从源码层面的埋点/事件流切入，
找到「任务执行流程每个节点的消耗」→ 定位瓶颈。

两个工具 + 一个用例集：

| 文件 | 作用 |
| --- | --- |
| `np-perf.cjs` | 主测试脚本：拉 headless 网关（或附着你正在跑的网关）自动跑用例，按节点计时 + 出统计报告 |
| `np-tasks.json` | 内置测试用例（L1 快 / L2 中 / L3 工具调用） |
| `np-log-timings.cjs` | 解析 App 日志里的 `[OpenClawRuntimeTiming]`，统计 App 侧的节点耗时 |

## 方式一：np-perf.cjs（推荐，全自动）

### 自动模式（自拉临时网关，不影响你的真实配置）

```bash
node scripts/perf/np-perf.cjs
```

- 自动 `spawn` 内置网关（`vendor/openclaw-runtime/win-x64`），用**独立临时 state**，不会动你真实 App 的配置；
- 量出：网关冷启动 → WS 握手 → hello-ok → 逐个用例 submit→ack→首事件→首个文本(TTFB)→每步工具调用→turn 结束；
- 跑完输出报告（Markdown + JSON）并自动杀掉临时网关。
- 若 `vendor/openclaw-runtime/win-x64` 是空的，先构建：
  ```bash
  bash scripts/build-openclaw-runtime.sh win-x64
  ```

### 附着模式（连已在运行的 NEXTWORK App 网关，测真实生产链路）

```bash
NP_ATTACH=1 NP_GW_URL=ws://127.0.0.1:19877 NP_GW_TOKEN=<token> node scripts/perf/np-perf.cjs
```

- token 在 App 的 `%APPDATA%\NextWorkDev\openclaw\gateway-token` 或从 App 日志里查 `gateway connection` 相关行；
- 这种方式测的是完整链路（App 也参与）。

### 常用参数

| 环境变量 | 说明 | 默认 |
| --- | --- | --- |
| `NP_REPEAT=3` | 每个用例重复次数（次数越多统计越稳） | 1 |
| `NP_TIMEOUT_MS=120000` | 单用例超时 | 180000 |
| `NP_TASKS=/path/tasks.json` | 自定义用例集 | `np-tasks.json` |
| `NP_OUT=./reports` | 报告目录 | `scripts/perf/reports` |
| `NP_VERBOSE=1` | 打印每个 WS 原始帧（调试协议） | off |
| `NP_SELFTEST=1` | 自测协议（不连真网关） | off |
| `NP_EXTRA_ENV='{"K":"V"}'` | 透传给 headless 网关的额外环境变量（provider 密钥等配置在 openclaw.json secret ref 时需要） | off |
| `NP_KEEP_STATE=1` | 跑完保留临时 state 目录（日志打印路径，便于排障） | off |

报告文件：

- `np-perf-<时间>.md`：节点统计表（min/p50/p90/p95/p99/max/mean）+ 准确率/健壮性 + 每用例瀑布图；
- `np-perf-<时间>.json`：全部原始数据（可二次分析）。

**怎么看结果**：报告里的「节点耗时统计」按 p50/max 越大的越接近瓶颈——
- `ack`（chat.send 往返）很大 → 网关受理慢/排队；
- `firstText`（TTFB）很大 → LLM 首 token 慢 / 模型配置或代理问题；
- `tool:*` 工具步骤耗时大 → 工具执行（文件、network、浏览器）拖慢；
- `modelThinkMs` 累计大 → 模型多次回溯推理，工具结果喂回模型的间隙长。

## 方式二：np-log-timings.cjs（App 日志复盘）

App 主进程源码里已埋好节点计时日志（`[OpenClawRuntimeTiming]`，见
`src/main/libs/agentEngine/openclawRuntimeAdapter.ts`）。让负责 App 的同事开 App 做些任务，
把日志收集起来（`--enable-logging` / main 进程 stdout），然后：

```bash
node scripts/perf/np-log-timings.cjs main-2026-08-14.log electron-smoke.log
# 或管道
cat main.log | node scripts/perf/np-log-timings.cjs
```

输出 App 侧节点：`turn started` → `gateway client ready` → `session model sync finished` →
`outbound prompt built` → `chat.send acknowledged` → `chat.history probe finished` →
`first visible assistant content received`，每节点 delta 统计 + 每 run 时间线。

## 工作机制（每个节点怎么量的）

`np-perf.cjs` 是一个最小 WS RPC 客户端，实现 OpenClaw 网关握手协议
（`connect.challenge` → `connect{token} → hello-ok`），对每个用例：

1. `chat.send`（`deliver:false`，不投递到任何 IM）；
2. 监听 `agent` 事件流：
   - `data.phase=start/end/error` 无 `toolCallId` → 生命周期：turn 起止；
   - `data.toolCallId` + `phase=start/result` → 每步工具调用（`data.name` 区分工具名）；
   - `stream=assistant` 增量 → 首个可见文本 = TTFB；
3. 统计输出。

协议常量与字段直接取自仓库内 `openclaw/packages/gateway-client` 与 `gateway-protocol` 的源码，
连接参数与 App 的 `openclawRuntimeAdapter`（`role: operator`、`scopes: ['operator.admin']`）一致。