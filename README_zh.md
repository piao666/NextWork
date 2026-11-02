<h1 align="center">
  <img src="public/logo.png" alt="LobsterAI" width="96"><br>
  LobsterAI
</h1>

<p align="center">
  <a href="https://github.com/netease-youdao/LobsterAI/stargazers"><img src="https://badgen.net/github/stars/netease-youdao/LobsterAI?label=%E2%98%85" alt="GitHub stars" /></a>
  <a href="LICENSE"><img src="https://badgen.net/github/license/netease-youdao/LobsterAI" alt="License" /></a>
  <a href="https://x.com/LobsterAIYoudao"><img src="https://img.shields.io/badge/-000000?logo=x&logoColor=white" alt="Follow LobsterAI on X" /></a>
  <a href="https://shared.ydstatic.com/market/souti/fihserChatWeb/online/2.0.7/dist/assets/wechat_group-B34qRm1G.png"><img src="https://img.shields.io/badge/-000000?logo=wechat&logoColor=white" alt="Follow LobsterAI on X" /></a>
  <br>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-4493F8?style=flat-square" alt="Supported platforms: macOS and Windows" />
  <img src="https://img.shields.io/badge/Electron-43-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 43" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" />
</p>

<p align="center">
  <a href="README.md">English</a> · 中文
</p>

<p align="center">
  <strong>全场景办公助手 Agent。</strong><br/>
  国内大厂开源桌面级 Agent，网易有道出品。
</p>

## 简介

LobsterAI 是一个可以进入真实工作环境的桌面 Agent：本地文件、终端命令、浏览器流程、文档、表格、幻灯片、IM 渠道、定时任务和项目工作区。

Cowork 是 LobsterAI 的产品与会话层，OpenClaw 是底层运行时和网关。桌面端负责本地持久化、权限、UI 状态、Artifacts、Agents、记忆和 IM 绑定，OpenClaw 负责执行 Agent 任务。

## 从源码运行

环境要求：

- Node.js `>=24.15.0 <25`
- npm

```bash
git clone https://github.com/netease-youdao/LobsterAI.git
cd nextclaw-electron
npm install
```

首次开发启动：

```bash
npm run electron:dev:openclaw
```

OpenClaw runtime 已构建后，日常开发使用：

```bash
npm run electron:dev
```

Renderer 开发服务器默认运行在 `http://localhost:5175`。

### NextWork 环境配置

NextWork 将“接口环境”和“应用身份”拆开管理：

- `NEXTWORK_API_ENV=test|prod` 控制连接测试环境还是生产环境接口。
- `NEXTWORK_APP_PROFILE=dev|dev-prod|test|prod` 控制应用身份、本地数据目录、应用 id、deep link 协议和通知身份。
- 正式包使用 `NextWork` 数据目录。升级后首次启动会优先从旧的 `NextClaw` 目录复制本地数据，必要时再兼容 `LobsterAI` 目录。
- `test` 测试安装包运行时也会从应用名称/路径推断测试 profile，避免 main 进程和 renderer 环境不一致。

Profile 含义：

| Profile | 使用场景 |
| --- | --- |
| `dev` | 本地源码开发连接测试环境，是默认开发 profile。 |
| `dev-prod` | 本地源码开发连接生产环境，并与普通开发数据隔离。 |
| `test` | 测试渠道安装包，与正式安装包和正式数据隔离。 |
| `prod` | 正式安装包，使用 `NextWork` 数据目录，并一次性兼容迁移 `NextClaw`/`LobsterAI` 数据。 |

常用命令：

```bash
# 本地开发连接测试环境，这是默认开发命令。
npm run electron:dev
npm run electron:dev:openclaw

# 以真正的 test profile 启动源码开发版，使用 NextWorkTest 数据目录。
# 渲染服务端口为 5181；网页搜索服务使用独立的 8955 端口。
npm run electron:dev:profile:test

# 本地开发连接生产环境，并使用独立的本地数据目录。
npm run electron:dev:prod
npm run electron:dev:openclaw:prod

# 构建连接测试环境、使用独立测试数据目录的测试渠道包。
npm run dist:mac:arm64:test
npm run dist:mac:x64:test
npm run dist:win:test
npm run dist:linux:test
```

`electron:dev:test` 保留原有行为，仍是 `dev` profile 连接测试接口。
受限开发环境可通过 `NEXTWORK_DEV_APP_DATA_ROOT` 指定应用数据根目录；该覆盖仅在非安装包模式生效，仍按 profile 创建独立子目录，并保留应用的真实版本信息。
若受限环境中的搜索浏览器在 CDP 就绪前退出，可仅为该开发进程设置 `WEB_SEARCH_NO_SANDBOX=1`；该兼容开关默认关闭。

本地用户数据目录：

| Profile | 接口环境 | macOS | Windows | Linux |
| --- | --- | --- | --- | --- |
| `dev` | 测试环境 | `~/Library/Application Support/NextWorkDev` | `%APPDATA%\NextWorkDev` | `~/.config/NextWorkDev` |
| `dev-prod` | 生产环境 | `~/Library/Application Support/NextWorkDevProd` | `%APPDATA%\NextWorkDevProd` | `~/.config/NextWorkDevProd` |
| `test` | 测试环境 | `~/Library/Application Support/NextWorkTest` | `%APPDATA%\NextWorkTest` | `~/.config/NextWorkTest` |
| `prod` | 生产环境 | `~/Library/Application Support/NextWork` | `%APPDATA%\NextWork` | `~/.config/NextWork` |

## 本地开发

```bash
# 生产 renderer bundle
npm run build

# Electron main/preload TypeScript 构建
npm run compile:electron

# CI 使用的 Vitest 入口
npm test

# src 全量 ESLint，可能暴露既有历史 lint debt
npm run lint

# 对改动过的 TypeScript 文件执行 CI 风格 lint
npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 <files>
```

### 清理本地用户数据

当需要模拟全新用户首次安装、重复验证升级链路、排除缓存或数据库影响、重新初始化测试账号或模型缓存时，可以使用清理脚本。脚本只支持非正式环境 profile，故意不支持清理正式版 `NextWork` 数据。

删除前先预览清理范围：

```bash
npm run clean:user-data:dry-run
node scripts/clean-local-user-data.cjs --profile test --dry-run
```

清理指定非正式环境：

```bash
npm run clean:user-data:dev
npm run clean:user-data:dev-prod
npm run clean:user-data:test
```

清理所有非正式环境：

```bash
npm run clean:user-data:non-prod
```

如果要把脚本单独发给测试同事，只需要发送 `scripts/clean-local-user-data.cjs`，让对方在安装 Node.js 后执行：

```bash
node clean-local-user-data.cjs --profile test --dry-run
node clean-local-user-data.cjs --profile test --yes
```

### OpenClaw Runtime

锁定的 OpenClaw 版本和第三方插件列表位于 `package.json` 的 `openclaw` 字段。

```bash
# 手动构建当前平台 runtime
npm run openclaw:runtime:host

# 指定 OpenClaw 源码路径
OPENCLAW_SRC=/path/to/openclaw npm run electron:dev:openclaw

# 强制重建 runtime
OPENCLAW_FORCE_BUILD=1 npm run electron:dev:openclaw

# 保持本地 OpenClaw checkout 在当前分支或 tag
OPENCLAW_SKIP_ENSURE=1 npm run electron:dev:openclaw
```

### DeepSeek Harness Runtime

锁定的 dsh 版本以及各平台的分发包描述位于 `package.json` 的 `dsh` 字段。开发环境读取 `vendor/dsh-runtime/current`；发布版在首次使用时下载分发包，并用应用自带的摘要校验。

```bash
# 构建并激活当前平台的 runtime
npm run dsh:runtime:host

# 启动一次并验证 Web UI 可访问
npm run dsh:runtime:verify

# 完整门禁：构建、打包、经 HTTP 安装、启动、经 RPC 断言 provider/model
npm run dsh:e2e
```

<details>
<summary>发布 runtime 分发包（分平台）</summary>

每个目标平台必须在对应机器上构建：原生依赖按宿主平台安装，跨架构构建产出的包能正常打包上传，只会在用户机器上失败。构建脚本会在宿主与目标不匹配时直接报错退出。

### macOS 签名环境变量

构建需要签名的 macOS 安装包前，先复制 `.env.example` 为 `.env`，并在本地填写空白字段。真实 `.env` 和 `.p12` 证书都会被 git 忽略。

```bash
cp .env.example .env
```

需要填写的字段：

- `CSC_LINK`：Apple 签名证书本地路径，例如 `certs/apple-distribution.p12`。
- `CSC_KEY_PASSWORD`：`.p12` 证书密码。
- `APPLE_ID`：用于公证的 Apple Developer 账号。
- `APPLE_APP_SPECIFIC_PASSWORD`：用于公证的 App 专用密码。
- `APPLE_TEAM_ID`：Apple Developer Team ID。

`scripts/electron-builder-config.cjs` 会在 electron-builder 签名前读取 `.env`，所以正常 macOS 打包命令可以直接使用这些配置。

macOS 测试包命令会设置 `NEXTWORK_MAC_NOTARIZE=false`，默认跳过公证。正式 macOS 包默认在 Apple 凭据可用时执行公证。如果需要临时打一个“已签名但不公证”的本地包，可以手动设置 `NEXTWORK_MAC_NOTARIZE=false`；如果自定义命令需要强制公证，可以设置 `NEXTWORK_MAC_NOTARIZE=true`。

`NEXTWORK_API_ENV` 和 `NEXTWORK_APP_PROFILE` 通常不需要写进 `.env`：本地开发和测试包 npm scripts 已经会显式注入。只有在你手动执行未注入环境变量的自定义命令时，才需要临时取消注释并填写。

### 构建桌面安装包

CI 工作流在各自的操作系统上构建对应的安装包（macOS、Windows、Linux），本地打包也请这样做：原生模块按宿主平台编译，`dist:*` 脚本只会构建所请求目标平台的 OpenClaw runtime。

构建机环境要求：

- Node.js `>=24.15.0 <25`。`.npmrc` 开启了 `engine-strict`，其他版本会被 npm 直接拒绝。
- git 与 pnpm，用于从同级目录 `../openclaw` 构建锁定版本的 OpenClaw runtime（可用 `OPENCLAW_SRC` 指定路径）。
- Windows：需要 Git for Windows，runtime 构建脚本在它自带的 Git Bash 中运行。没有安装的话，先执行一次 `npm run setup:mingit`，在 `resources/mingit` 准备便携版 Git。

干净构建：

```bash
# 1. 严格按 package-lock.json 安装依赖。
#    npm ci 会自己清空 node_modules，不要手动删，也不要先跑 npm install：
#    那样所有依赖会装两遍，还可能改写 lock 文件。
#    postinstall 会应用 patches/ 下的补丁，并针对 Electron 重新编译原生模块。
npm ci

# 2. 清理旧的构建产物。dist-electron 由 tsc 输出，源文件删掉后旧产物不会自动清理。
npx rimraf dist dist-electron

# 3. 构建安装包，产物输出到 release/。
npm run dist:mac            # macOS，宿主架构
npm run dist:mac:x64
npm run dist:mac:arm64
npm run dist:mac:universal

npm run dist:win:unpacked
签 win-unpacked 里的 exe/dll
npm run dist:win:installer
签 release\NextWork Setup x.x.x.exe

# Windows
npm run dist:win

# Linux
npm run dist:linux
```

两次构建之间不需要删除 `vendor/`。`vendor/openclaw-runtime/<目标>` 下的 OpenClaw runtime 按锁定版本和补丁哈希缓存，任一变化都会自动重建。只改了构建脚本本身时，用 `OPENCLAW_FORCE_BUILD=1` 强制重建；用 `OPENCLAW_FORCE_PLUGIN_INSTALL=1` 重新下载内置插件。可选插件（POPO、NIM）在其 registry 不可达时只会打印警告并跳过，发布前请检查构建日志。

`dist:*` 脚本还会自动执行以下步骤：

- `openclaw:runtime:<目标>`：构建、打补丁、打包并裁剪 OpenClaw runtime，随安装包内置到 `Resources/cfmind`。
- 仅 Windows，`verify:installer-patches`：把 `patches/app-builder-lib+*.patch` 重新应用到 `node_modules`，并运行安装器契约测试。`node_modules` 里还留着旧版本补丁时它会失败，例如 `git pull` 之后没有重新安装依赖，此时执行 `npm ci` 后重试。该步骤失败的代码树打出的安装包一律不要发布。
- 仅 Windows，`setup:python-runtime`：在 `resources/python-win` 准备便携 Python 运行时，终端用户无需手动安装 Python。cfmind、`SKILLs` 和 python-win 会合并成一个 `win-resources.tar` 随安装包分发，安装后再解压。

Windows 渠道包与在线安装器都是对同一条 `dist:win` 链的封装：

```bash
# 指定渠道的完整安装包
npm run dist:win:channel -- --keyfrom <渠道> [--silent]

# 在线安装器：一个小体积 stub，安装时从你的 CDN 下载主包
npm run dist:win:web -- --keyfrom <渠道> [--silent] [--pkg-base-url <CDN 目录> | --pkg-url <主包地址>]
```

离线或私有源打包可使用：

- `LOBSTERAI_PORTABLE_PYTHON_ARCHIVE`
- `LOBSTERAI_PORTABLE_PYTHON_URL`
- `LOBSTERAI_WINDOWS_EMBED_PYTHON_VERSION`
- `LOBSTERAI_WINDOWS_EMBED_PYTHON_URL`
- `LOBSTERAI_WINDOWS_GET_PIP_URL`
- `LOBSTERAI_PORTABLE_GIT_ARCHIVE`
- `LOBSTERAI_PORTABLE_GIT_URL`

## 项目地图

| 路径 | 用途 |
| --- | --- |
| `src/main/main.ts` | Electron 生命周期、IPC 注册、鉴权、日志、runtime 启动和服务装配 |
| `src/main/libs/openclawEngineManager.ts` | OpenClaw 网关进程、运行时状态、端口、日志、重启和修复 |
| `src/main/libs/openclawConfigSync.ts` | 将 provider、model、agent、IM 绑定、skills、MCP 和工作区指令渲染到 OpenClaw 配置 |
| `src/main/libs/agentEngine/openclawRuntimeAdapter.ts` | 将 OpenClaw 网关事件翻译为 Cowork 流式事件 |
| `src/main/coworkStore.ts` | Cowork 会话、消息、配置、Agents、记忆元数据和 SQLite CRUD |
| `src/renderer/components/cowork/` | Cowork UI、输入框、会话详情、权限、思考、工具展示、媒体和语音输入 |
| `src/renderer/components/agent/` | Agent 创建和设置 UI |
| `src/renderer/components/skills/` | 技能管理 UI |
| `src/renderer/components/mcp/` | MCP 服务管理 UI |
| `src/renderer/components/scheduledTasks/` | 定时任务列表、表单、详情、运行历史和模板 |
| `src/renderer/services/skill-en-zh.ts` | 技能名英→中兜底词典（唯一主源：手写整名/调优词 + 自动通用词） |
| `scripts/gen-skill-dict.mjs` / `publish-skill-dict.mjs` | 通用词典自动刷新 / 分发 JSON 导出（见下方章节） |
| `skill-dict.json` | 分发产物：给跨项目使用方消费的版本化词典 JSON |
| `src/renderer/services/i18n.ts` | Renderer i18n 字典和 `t()` helper |
| `SKILLs/` | 内置技能 |

## 技能中文字典维护与分发

技能名中文化（中文界面下副标题绝不能出现英文）依赖本地兜底词典。后端翻译接口不可用时，全部展示中文由它保证；在线接口可用时它也作为最高确定性兜底。

### 唯一主源：`src/renderer/services/skill-en-zh.ts`

| 区 | 内容 | 维护方式 |
| --- | --- | --- |
| 手写区 `SKILL_OFFLINE_ZH` | 整名表：官方技能/品牌/专名，键为归一化 id/名 | 直接编辑本文件 |
| 手写区 `SKILL_KEYWORD_ZH` | 词级领域词/调优词（覆盖 ECDICT 错译） | 直接编辑本文件 |
| 自动区 `SKILL_EN_ZH_DICT` | 通用英中词典（ECDICT 全量合规词 ≈33.6 万条：凡纯字母单词且译纯中文短义者一律入库；复数/第三人称继承单数义 + 网络热词/技能词 SUPPLEMENT 钉义覆盖） | `node scripts/gen-skill-dict.mjs [ecdict.csv]` 刷新，只替换 AUTO-GEN 标记之间内容 |

**运行时不二次读取**：词典直接内联进 renderer bundle 同步查询（零解析开销、离线可用），客户端不会改成运行时拉取 JSON。

**词典版本常量 `SKILL_DICT_VERSION`**：源文件头部有与 `skill-dict.json` 的 `version` 同值的版本常量（也是客户端运行时翻译缓存的失效版本戳），任何词条改动都必须同步递增它。

### 客户端改动流程（主源侧）

1. 改手写区（或重跑 `gen-skill-dict.mjs` 刷自动区）
2. **同步递增 `skill-en-zh.ts` 里的 `SKILL_DICT_VERSION`**（当前 `'7'`）
3. `npx vitest run src/renderer/services/skill.test.ts` —— 用例锁解析链与缓存版本失效行为，必须全绿
4. `node scripts/publish-skill-dict.mjs --version=<同一值>` 导出 `skill-dict.json`（脚本会校验 `--version` 与源文件常量一致，不一致直接报错）
5. 提交 `skill-en-zh.ts`、`skill-dict.json` 与测试改动（版本号随仓库走，天然可审计）

### 跨项目分发（前后端共用）

后端管理系统等其他需要技能名翻译的项目**不抄本仓库代码**，直接从 OSS 下载版本化 JSON：

- **下载地址（固定路径，改版同路径覆盖上传）**：
  `https://nextclaw.oss-cn-hangzhou.aliyuncs.com/NextWorkJson/skill-dict.json`
- **文件名铁律（不许改，改了必然对不上）**：
  仓库内 `skill-dict.json`、OSS 上 `NextWorkJson/skill-dict.json`，两端文件名永远不变；
  上传/下载都只认这个名，任何一方改名都会造成"下载了旧版/替换了错文件"，禁止改动。
- 使用方**人工**下载（后端管理系统同学手动替换），替换前核对文件内 `version` 字段 > 本地上次版本，再覆盖自己项目的本地词典文件
- 查询优先级与客户端一致：`data.offline`（整名）> `data.keywords`（词级调优）> `data.dict`（通用词）
- **版本核对只发生在人工分发环节，客户端启动链路严禁加"网络版校对/拉远端更新"逻辑**：本应用启动时已有大量插件加载等阻塞，任何"启动时自动校对版本、拉远端更新"都会把项目拖死。过期提醒靠人对 version 勤快，不做运行时自动校验。
- **客户端本地有一处纯本地的版本戳比对（禁网、允许）**：运行时在线翻译缓存（localStorage）按 `schemaVersion` + `dictVersion` 信封存储，加载时与构建内常量本地比对，不一致整表作废——这才是"旧构建翻错的翻译（如 notion→不知）永久生效"的清理开关。不联网、µs 级，与上条分发版本校对各不相干。

### ⚠️ 版本铁律：任何词典改动都必须递增 version

只要动了 `skill-en-zh.ts` 里的任何一个词条（手写区或重新生成自动区），**就必须同步递增**两处版本并保持同值：

- `skill-en-zh.ts` 顶部 `export const SKILL_DICT_VERSION = 'X'`（当前 `'1'`）
- 发布时传给 `node scripts/publish-skill-dict.mjs --version=<同一值>`（当前 `skill-dict.json` 内置 `version: 1`；脚本会校验两处一致，不一致直接报错）

版本号只许递增、不允许平级覆盖，否则使用方拿到的文件内容变了、`version` 却相同，`version > 上次` 的核对就失效——等于把"是否过期"重新交回人脑。流程闭环：

改词典 → **递增 `SKILL_DICT_VERSION`** → `vitest` 全绿 → `publish --version=同一值` → 同路径上传 OSS（文件名不变）→ 使用方下载替换。

> 约束：OSS 只承担**分发中转**，永不做**运行时依赖**——运行时一律读本地数据，离线可用、不被网络拖慢。词典准确性靠 skill.test.ts 回归锁，全量词典一个词条都不要裁，裁词即产生"这个项目为什么翻译不一样"的排查成本。

## 安全与数据

- Renderer 窗口启用 context isolation，禁用 Node integration，并启用 sandbox。
- Renderer 到 Main 的访问都通过 preload IPC API。
- 敏感工具动作需要权限门控，并会记录日志。
- 应用数据保存在 Electron `userData` 下的本地 `nextclaw.sqlite`。
- OpenClaw 状态、工作区记忆、生成配置和网关日志位于 `userData/openclaw`。

## 社区与支持

扫码加入微信交流群，获取帮助、反馈问题、了解最新动态：

<p align="center">
  <img src="https://shared.ydstatic.com/market/souti/fihserChatWeb/online/2.0.4/dist/assets/wechat_group-B34qRm1G.png" alt="微信社群二维码" width="200">
</p>

Bug 和功能建议请使用仓库 issue 模板。提交 PR 时请包含简要说明、相关 issue、UI 改动截图，以及涉及 Electron IPC、存储、runtime 或窗口行为的说明。

## Star History

[![Star History Chart](docs/res/star-history-202677.png)](https://www.star-history.com/?repos=netease-youdao%2Flobsterai&type=date&legend=bottom-right)


## 许可证

[MIT License](LICENSE)
