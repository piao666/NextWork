# L2-chain 对照实验 · worktree 工作目录规范

> **本文档只说明 worktree 内 .work 的目录约定，不起跑实例。**

## 目录

```
.work/l2-chain/
├── start-l2-chain.ps1       # Step 6 起跑脚本（v2.1 拍板全套 env）
├── README.md                # 本文件
└── launch-<ts>/             # 每次起跑自动生成的 env 快照目录
    └── env.json             # 含 LauncherPid / UserData / Routing chain / Stage2 env 快照
```

## 与主 checkout `.work/laya-script/` 的关系

- 主 checkout：`NEXTWORK_LAYA_ACTIVE_*` 灰度实例（launcher PID 23392），continues 跑 Stage2 gray
- 本 worktree：**同一 Stage2 env + L2 chain env 全套**——两臂共用 Laya 网关、共用 Stage2 env、独立 routing chain env（`next/strict`）、独立 UserData（`nextwork-l2-chain-appdata/`）

## 起跑前置自检（脚本内置）

1. 已有 electron 进程在跑 → 拒绝启动（避免误杀 Stage2 灰度）
2. Test Profile 端口被占用（5181/47912/47915/47918）→ 拒绝启动
3. API key 文件非空、单 token 校验

## 起跑后核对（无 pilot 前不进 500 轮正式跑）

| # | 核对项 | 通过判据 |
|---|---|---|
| 1 | 起 5 轮真实任务（不同复杂度）| `routing-ledger/ledger-*.jsonl` 至少 5 行带 `l2Chain='laya'` |
| 2 | 台账 shadow 字段是否填满 | 至少 3 行有 `shadowRaceComplexity != null`（C3 ~500ms 有界等待收齐） |
| 3 | race 兜底触发率 | `layaFallbackApplied=true` 行数 / laya 行数 ≤ 20%（超阈说明网关不稳） |
| 4 | 分歧对照 | `l2ChainDivergent` 字段已出现（true/false 都算，证明 race shadow 实际跑了） |
| 5 | routeTierEnabled | `tier` 字段有变化（complex → strong）；不能全 default（说明合并层没拉起来） |

跑通后再启动 500 轮正式对照实验。

## 报告产出

每日跑：
```bash
cd E:/Nextwork/nextclaw-model-router
node scripts/perf/cr-l2-chain-divergence.cjs \
  --dir "E:/Nextwork/.cache/nextwork-l2-chain-appdata/NextWorkTest/routing-ledger" \
  --out "E:/Nextwork/.cowork-temp/l2-chain-divergence"
```

读 `.cowork-temp/l2-chain-divergence/cr-l2-chain-divergence-<ts>.md`。

## 判读阈值（v2.1 §八）

- `l2ChainDivergent` 率 > 30% 且 `race-stronger` 主导 → Laya 漏判超阈（看 criteria 是否落后 race prompt）
- `l2ChainDivergent` 率 > 30% 且 `laya-stronger` 主导 → Laya 误升超阈
- `layaFallbackApplied` 率 > 20% → Laya 网关不稳，回到 `COWORK_L2_CHAIN=race`
- divergence < 10% 且 fallback < 10% → 可考虑 cron 通道也切到链路 B（Step 7）

## 回退

| 层级 | 操作 |
|---|---|
| env | `COWORK_L2_CHAIN=race`（下次启动） |
| 代码 | worktree 内 `git reset --hard HEAD~N` 回到指定 step |
| 分支 | `git worktree remove E:/Nextwork/nextclaw-model-router`（同时删除分支） |

主 checkout 的 Stage2 灰度实例全程零感知。
