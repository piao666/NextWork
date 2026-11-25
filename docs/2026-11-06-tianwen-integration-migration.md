# 天问知识库快照移植与正式分支保护记录

日期：2026-11-06。目标：在 `feat/tianwen-integration` 集成天问知识库，同时保留 `feat/8.1-merge-2026-10-30` 的全部正式历史及后续修复。本次不包含 jiahang 的文档冲突检测。

## 1. 来源与基线

| 项目 | 提交 |
|---|---|
| 非正式仓库 `nextwork` 的根快照 | `bb2ee000d8428348702796074311067f2ccf5675` |
| 经内容比对确认的正式代码基线 | `1f673eebdb5adc71aaf195055f8b9b915ef7dc8d` |
| 执行开始时本地及远端正式分支顶点 | `37d5c2ba85b6e6ae01335cdac57fae0d9b4d747a` |
| 原始快照 tree | `192a7a24a5fc0166007307823d2c598ad8926f8a` |

`bb2ee000` 没有 parent，且来源仓库不是浅克隆；它是整包导入，不是普通功能提交。导入提交作者为 Gao-jing12，但不能由此推断其中所有代码的原始作者。

比对了正式分支可达、2026-10-01 以来的 349 个提交，`1f673eeb` 是差异最小的唯一候选，也与使用者提供的基线线索一致。相对该基线：

- 38,772 个文件的 Git 内容/模式记录完全一致；
- 20 个文件新增，20 个文件修改，无删除；
- 正式分支从基线到 `37d5c2ba` 有 103 个可达提交、481 个变更路径，不能用快照整包覆盖。

## 2. 重建与合并历史

```text
1f673eeb ── 正式分支全部后续提交 ── 37d5c2ba ── 6f511b8b ── 兼容修复与记录
    \                                            /
     4b95f781 ── 07011b7d ────────────────────────
```

| 提交 | 用途 |
|---|---|
| `4b95f781163e654fa49848503d6724c292e6d8bb` | 以已确认基线为 parent 重建快照；tree 与原始 `bb2ee000` 完全一致，保留导入作者及来源说明 |
| `07011b7d3dac0f38e44e639c4a7469a5eb22fce4` | 单独排除 5 个非天问文件的快照增量，原始快照仍在上一提交中可追溯 |
| `6f511b8b50f221110993e8a9ff9b413a85345173` | 在正式顶点上进行三方合并，第一 parent 是 `37d5c2ba`；无文本冲突 |
| `44fc6d29` | 修复导入代码在普通资料刷新时覆盖正式账号身份的问题，并新增 10 项回归测试 |
| `53c71efa` | 最小 lint 修正：导入/导出排序及被改动输入组件的两处既有 hook 依赖问题 |

重建支线为 `feat/tianwen-snapshot-import`；合并首先在 `feat/tianwen-integration-verify` 候选分支验证，不直接修改正式分支。保护引用位于 `refs/backup/tianwen-integration/20261106/`（upstream、target、source-snapshot）。原始两处工作区不 checkout、不 stash、不 reset，也不复制其未提交业务内容。

## 3. 功能范围

本次保留快照中的天问账号自动连接、按账号配置隔离、专用知识库初始化、上传、文档列表/预览/下载/切片、Wiki/链接图谱、内置 `tianwen-kb` MCP 检索、skill、IPC/preload/类型/UI/i18n 和配套测试。

关键入口：

- `src/main/libs/tianwen/`：认证、自动连接、配置、HTTP 客户端；
- `src/main/ipcHandlers/tianwen/`：主进程 IPC；
- `src/main/mcp/tianwenKbMcpServer.ts`：Agent 检索；
- `src/renderer/components/library/knowledge/LibraryKnowledgeView.tsx`：知识库浏览 UI；
- `src/renderer/store/libraryArtifactListener.ts`：生成文档上传；
- `src/shared/tianwen/constants.ts`：共享契约。

### 明确排除

以下 5 个文件最终保持正式分支内容，不带入快照修改：

```text
openclaw/src/agents/child-admission.ts
openclaw/src/agents/subagents/announce/subagent-announce.ts
openclaw/src/agents/subagents/spawn/subagent-spawn.ts
openclaw/src/agents/tool-loop-detection.ts
src/main/libs/agentEngine/openclawRuntimeAdapter.ts
```

前四项只是子任务/循环诊断日志，并非天问或文档审计依赖。后一项通过拼接 `agent:<id>:main` 猜测父会话，存在事件归属和终态处理风险，不能原样合入。

其他排除项：

- `bb2ee000..c340f33ffd0154432eafa15a6a6dce51fcad39c5` 的全部 22 个 jiahang 提交（首个为 `51f829dc6`）；
- `knowledgeAudit` 模块、审计面板、审计迁移、上传 gate 及其对既有天问文件的接线；
- Zoya 的文档分类旁支；
- 来源工作区的未提交修改、未跟踪日志、测试语料、本机配置。

天问 MCP 原有的 `conflict_resolution` 检索及版本证据属于根快照，不是 jiahang 的本地冲突检测，不应误删。

## 4. 兼容修复的必要性与范围

快照将 `auth_user` 写入通用 `saveUserToConfig()`。正式代码在头像/余额/资料刷新时也调用该方法，这可能用缺少 `yid/userId` 的对象覆盖主进程正式 profile，导致同账号被误判为换账号。

本次修正：

- 普通资料保存只更新 `user_config`，不覆盖正式身份；
- 实际短信、企业确认、密码登录及显式切账号时替换身份，不合并前账号字段；
- 企业登录回滚清理刚持久化的身份；
- 门户登录的无参数完成路径不覆盖主进程 profile；
- 不重构既有登录事务或账号系统。

为满足改动文件零警告的质量门禁，还在 `CoworkPromptInput.tsx` 的依赖数组中补上实际读取的 `submitRestrictedPlanModel`，移除未读取的 `goal`。这两项警告也在正式基线复现；没有修改模型权限判据或目标操作逻辑，没有进行整文件格式化或拆分。

## 5. 验证记录

环境：Node `24.22.2`。依赖从本机现有安装复制为独立副本，不以符号链接共享可被重建的原生依赖；此验证不是从空缓存重新安装依赖的验证。

### 已完成

- 根快照重建 tree 等于原始 tree。
- 正式顶点是合并结果祖先，原有正式历史保留。
- 原始两个仓库的 HEAD、分支、暂存区和未提交文件指纹保持不变。
- 原始合并增量为 34 文件；正式分支已有文件中 39,071 个完全不变，仅 14 个既有文件被天问接线修改，另新增 20 个快照文件。
- `openclaw` 整棵树及上述 5 个排除文件与正式顶点一致；无正式文件删除。
- 没有 jiahang 的 22 个提交或审计模块。
- 天问原有专项：6 文件、31 项测试通过。
- 最终账号/天问/子任务/运行时适配/输入区域专项：21 文件、512 项测试全部通过。
- Electron 编译 `npm run compile:electron` 通过；兼容修复后再跑 `tsc --project electron-tsconfig.json --noEmit` 通过。
- 31 个改动 TypeScript/TSX 文件 lint 零错误、零警告。
- `git diff --check` 通过。

### 全量对照（最终复跑确认）

两侧均使用 `npm test -- --maxWorkers=4`，相同 Node 和独立复制的相同依赖：

| 版本 | 总用例 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|---:|
| 正式基线 `37d5c2ba` | 7,030 | 6,953 | 32 | 45 |
| 天问集成候选 | 7,071 | 6,994 | 32 | 45 |

32 个失败用例的文件和测试名称集合完全一致；新增 41 项测试（快照 31 项、身份回归 10 项）通过，没有新增失败。失败涉及既有蒸馏/界面契约、macOS 路径、测试 mock 和未准备的 `vendor/openclaw-runtime/current/docs/reference/templates/` 等。本次不修改这些无关代码或放宽断言。

**全量测试不是全绿，不能将“无新增失败”表述成“全部测试通过”。**

### 收尾验证

- 最终代码完整测试复跑结果与上表一致：集成侧 633 个测试文件、正式基线 626 个；32 个失败用例集合完全相同，无新增失败。
- 完整 `npm run build` 通过，包括 Renderer、Electron 主进程及 preload 构建。默认约 2 GB 堆上限曾 OOM；成功命令使用仅本次生效的 `NODE_OPTIONS=--max-old-space-size=8192`，未修改项目构建配置。依赖中的 CJS/注释、混合动态与静态导入等非阻塞告警仍存在。
- 最终差异为原始集成 34 个路径，加身份回归测试和本记录，共 36 个路径；允许清单之外的正式文件保持一致。
- 再次核对远端，正式分支仍为 `37d5c2ba`；仅在验证后快进目标分支，不更新正式分支，不执行远端 push。

## 6. 运行验收边界

没有启动连接真实账号的 Electron 会话，没有访问真实天问服务或用户知识库，也没有对打包 OpenClaw runtime 做真实启动验收。登录、重启恢复、切号隔离、实际上传、Wiki 浏览及 Agent 真实检索仍需使用测试环境人工验证。

快照已有边界不应误认为本轮新增能力：

- 附件和生成文档使用快照原有直接上传链路，**没有本地审计 gate**；
- 原有自动上传入口未完整落实 `autoUpload=false`，不在本次迁移中顺手扩展修复；
- `TianwenBindModal`、`TianwenRecallCard`、`TianwenUploadPrompt`、`TianwenSettings` 有源码，但来源快照中未发现实际挂载，不能凭文件存在宣称 UI 入口已验收；
- 知识库中的图谱是 Wiki 链接图，不等同于实体关系图谱。

## 7. 可复核命令

在正式仓库或该 worktree 中：

```bash
# 正式顶点必须仍是集成分支的祖先（退出码 0）
git merge-base --is-ancestor 37d5c2ba feat/tianwen-integration

# 只审查最终天问增量，不把正式分支已有修复算成集成改动
git diff --stat 37d5c2ba feat/tianwen-integration

# 这两项应没有任何差异
git diff 37d5c2ba feat/tianwen-integration -- openclaw
git diff 37d5c2ba feat/tianwen-integration -- src/main/libs/agentEngine/openclawRuntimeAdapter.ts

# 重建快照仍可按原 tree 核实
git rev-parse 4b95f781^{tree}
```

本地验证原始记录保存在 `/private/var/folders/9q/3ndf2y_17p70rpc7l7rk1gkm0000gn/T/opencode/nextwork-migration/`。未执行远端 push，也不在本轮创建文档冲突检测分支。
