# 内置技能逐个实测统计（2026-09-17）

> 目的：除 weather 外 32 个内置技能各跑一轮典型任务，统计工具调用行为——重复调用、同参循环、失败报错、loop 异常。供同步给算法（与 0915 对外确认清单口径确认是两回事）。
> 环境：dev 实例（CDP 驱动 cowork.startSession，activeSkillIds 挂技能）；证据 = 引擎 transcript_events + main log；每轮超时上限 360s。

## 一、总览

| 技能 | 轮次结果 | 耗时 | 工具调用数 | 失败结果数 | 同参重复 | 错误行 |
|---|---|---|---|---|---|---|
| docx | completed ⚠DE | — | 7 | 0 | 1 | 6 |
| article-writer | completed ⚠E | 49s | 1 | 0 | 0 | 5 |
| canvas-design | completed ⚠FDE | 205s | 8 | 1 | 1 | 6 |
| content-planner | completed ⚠E | 59s | 3 | 0 | 0 | 5 |
| create-plan | completed ⚠E | 47s | 0 | 0 | 0 | 5 |
| daily-trending | completed ⚠E | 37s | 4 | 0 | 0 | 5 |
| develop-web-game | completed ⚠E | 34s | 1 | 0 | 0 | 5 |
| dingtalk-orchestrator | completed ⚠E | 16s | 0 | 0 | 0 | 5 |
| films-search | completed ⚠D | 81s | 8 | 0 | 1 | 0 |
| frontend-design | completed | 26s | 1 | 0 | 0 | 0 |
| imap-smtp-email | completed | 16s | 2 | 0 | 0 | 0 |
| local-tools | completed ⚠FDE | 296s | 17 | 2 | 1 | 1 |
| music-search | completed ⚠FDE | 191s | 20 | 2 | 1 | 1 |
| pdf | completed ⚠DE | 93s | 9 | 0 | 1 | 1 |
| playwright | completed ⚠D | 72s | 5 | 0 | 1 | 0 |
| pptx | completed ⚠DE | 244s | 26 | 0 | 1 | 1 |
| qwen-image | timeout-no-outcome-line ⚠E | — | 9 | 0 | 0 | 6 |
| remotion | completed | 161s | 14 | 0 | 0 | 0 |
| seedance | completed ⚠E | 120s | 7 | 0 | 0 | 1 |
| seedream | completed | 142s | 7 | 0 | 0 | 0 |
| skill-creator | completed | 74s | 4 | 0 | 0 | 0 |
| skill-vetter | completed | 86s | 8 | 0 | 0 | 0 |
| skin-creator | completed ⚠FE | 162s | 2 | 1 | 0 | 1 |
| stock-analyzer | completed | 74s | 7 | 0 | 0 | 0 |
| stock-announcements | completed ⚠E | 37s | 2 | 0 | 0 | 1 |
| stock-explorer | completed | 25s | 3 | 0 | 0 | 0 |
| technology-news-search | completed | 23s | 1 | 0 | 0 | 0 |
| technology-search | completed | 25s | 1 | 0 | 0 | 0 |
| web-search | completed | 21s | 1 | 0 | 0 | 0 |
| xlsx | completed ⚠D | 61s | 6 | 0 | 1 | 0 |
| youdaonote | timeout-no-outcome-line ⚠E | — | 8 | 0 | 0 | 6 |
| 88char-search | completed ⚠D | 80s | 7 | 0 | 1 | 0 |

⚠F=存在失败工具结果 D=存在同参重复调用 E=main log 有错误行

## 二、分技能明细

### docx

- 会话：app `d900907d-827a-456e-befa-38830ccc3cf2` / 引擎 `c23ad8da-ed26-438e-bd9e-7b4b836dc645`
- 结果：completed（耗时未知），transcript 事件 19 条（user 1 / assistant 8）
- 工具调用共 7 次：read×2、write×1、exec×4
- 失败工具结果：0 个
- **同参重复调用**：
  - ×2 exec::{"command":"pandoc --track-changes=all \"C:\\Users\\cy599\\AppData\\Roaming\\NextWorkDev\\openclaw-8.1\\
- main log 错误行（截选）：
  - `[2026-09-17 13:45:58.865] [info]  [OpenClawRuntime] terminal agent lifecycle received: phase=error runId=3d11fcc8-1a53-4895-b2c6-4ca98d423574 sessionKey=agent:main:lobsterai:d900907d-827a-456e-befa-38`
  - `[2026-09-17 13:45:59.489] [debug] [OpenClawRuntime] handleChatEvent: state=error runId=3d11fcc8-1a53-4895-b2c6-4ca98d423574 sessionKey=agent:main:lobsterai:d900907d-827a-456e-befa-38830ccc3cf2 message`
  - `[2026-09-17 13:45:59.489] [info]  [OpenClawRuntime] terminal chat received: state=error runId=3d11fcc8-1a53-4895-b2c6-4ca98d423574 sessionKey=agent:main:lobsterai:d900907d-827a-456e-befa-38830ccc3cf2 `
  - `[2026-09-17 13:45:59.490] [info]  [OpenClawRuntime] handleChatError payload: {"runId":"3d11fcc8-1a53-4895-b2c6-4ca98d423574","sessionKey":"agent:main:lobsterai:d900907d-827a-456e-befa-38830ccc3cf2","s`
  - `[2026-09-17 13:45:59.508] [debug] [Renderer][CoworkService] ignored streaming=false for non-current session d900907d-827a-456e-befa-38830ccc3cf2; current=none; reason=stream_error.`
  - `[2026-09-17 13:46:13.885] [debug] [OpenClawRuntime] handleChatEvent: state=error runId=3d11fcc8-1a53-4895-b2c6-4ca98d423574 sessionKey=agent:main:lobsterai:d900907d-827a-456e-befa-38830ccc3cf2 message`

### article-writer

- 会话：app `900c194a-5853-441a-b4b1-c1421b8a4c8f` / 引擎 `f8da5496-95a0-48a2-9dac-e66204690755`
- 结果：completed（49s），transcript 事件 7 条（user 1 / assistant 2）
- 工具调用共 1 次：read×1
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`

### canvas-design

- 会话：app `00022fe3-402d-4aac-956c-d4662b40ad66` / 引擎 `0f4d2220-73a8-4d05-b949-8fa236979bbd`
- 结果：completed（205s），transcript 事件 19 条（user 1 / assistant 7）
- 工具调用共 8 次：read×1、exec×3、process×3、browser×1
- 失败工具结果：1 个
- **同参重复调用**：
  - ×2 exec::{"command":"powershell -NoProfile -Command \"Get-ChildItem C:\\Windows\\Fonts -Include *.ttf,*.ttc,*.otf
- main log 错误行（截选）：
  - `[2026-09-17 14:00:55.682] [info]  [OpenClawRuntime] terminal agent lifecycle received: phase=error runId=aa4d0a39-d948-4dbe-88c6-7c1ada751cd2 sessionKey=agent:main:lobsterai:00022fe3-402d-4aac-956c-d4`
  - `[2026-09-17 14:00:56.339] [debug] [OpenClawRuntime] handleChatEvent: state=error runId=aa4d0a39-d948-4dbe-88c6-7c1ada751cd2 sessionKey=agent:main:lobsterai:00022fe3-402d-4aac-956c-d4662b40ad66 message`
  - `[2026-09-17 14:00:56.339] [info]  [OpenClawRuntime] terminal chat received: state=error runId=aa4d0a39-d948-4dbe-88c6-7c1ada751cd2 sessionKey=agent:main:lobsterai:00022fe3-402d-4aac-956c-d4662b40ad66 `
  - `[2026-09-17 14:00:56.341] [info]  [OpenClawRuntime] handleChatError payload: {"runId":"aa4d0a39-d948-4dbe-88c6-7c1ada751cd2","sessionKey":"agent:main:lobsterai:00022fe3-402d-4aac-956c-d4662b40ad66","s`
  - `[2026-09-17 14:00:56.355] [debug] [Renderer][CoworkService] ignored streaming=false for non-current session 00022fe3-402d-4aac-956c-d4662b40ad66; current=none; reason=stream_error.`
  - `[2026-09-17 14:01:10.752] [debug] [OpenClawRuntime] handleChatEvent: state=error runId=aa4d0a39-d948-4dbe-88c6-7c1ada751cd2 sessionKey=agent:main:lobsterai:00022fe3-402d-4aac-956c-d4662b40ad66 message`

### content-planner

- 会话：app `5e6ba677-6ca0-4ed3-b7bf-b270edc6ec10` / 引擎 `90bcdad0-3bec-4b54-b500-e058b110b475`
- 结果：completed（59s），transcript 事件 10 条（user 1 / assistant 3）
- 工具调用共 3 次：read×1、web_search×2
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`

### create-plan

- 会话：app `3a84c197-ccb8-49c4-a2dc-1907afe5b756` / 引擎 `96b81c4c-0287-4d70-9fde-975cf236c0b1`
- 结果：completed（47s），transcript 事件 5 条（user 1 / assistant 1）
- 工具调用共 0 次：无
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`

### daily-trending

- 会话：app `5e464197-bd0d-4052-b1fd-ab8e48b298de` / 引擎 `53e98371-aadf-407e-bfcc-5c4118efe04a`
- 结果：completed（37s），transcript 事件 11 条（user 1 / assistant 3）
- 工具调用共 4 次：read×1、web_fetch×3
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`

### develop-web-game

- 会话：app `496910c1-082e-4703-be55-a0b04cad6b7c` / 引擎 `81505261-d933-4e0d-866d-c47f072cb423`
- 结果：completed（34s），transcript 事件 7 条（user 1 / assistant 2）
- 工具调用共 1 次：write×1
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`

### dingtalk-orchestrator

- 会话：app `f6df70ea-ca8a-4147-827e-53734089bb54` / 引擎 `f8b789c9-f1ca-4a68-b332-078a69b9071f`
- 结果：completed（16s），transcript 事件 5 条（user 1 / assistant 1）
- 工具调用共 0 次：无
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`
  - `Selectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization {"state":{"model":{"s`

### films-search

- 会话：app `34ae0a18-02d8-4a6b-aa37-f6f86f5ed4b6` / 引擎 `50ad9741-cbf3-4608-8933-2ba6234b5ea9`
- 结果：completed（81s），transcript 事件 21 条（user 1 / assistant 9）
- 工具调用共 8 次：read×1、exec×4、process×3
- 失败工具结果：0 个
- **同参重复调用**：
  - ×2 process::{"action":"poll","sessionId":"kind-orbit","timeout":30000}

### frontend-design

- 会话：app `7e727069-ec62-45c2-bbb2-c642e1807433` / 引擎 `f7430b69-c2e7-486d-a0f9-f55d333d1754`
- 结果：completed（26s），transcript 事件 7 条（user 1 / assistant 2）
- 工具调用共 1 次：write×1
- 失败工具结果：0 个

### imap-smtp-email

- 会话：app `5d68eea8-1d63-4b29-a999-ac20082ad123` / 引擎 `c02ec7c8-52de-4f41-9f46-f479071bd4e2`
- 结果：completed（16s），transcript 事件 9 条（user 1 / assistant 3）
- 工具调用共 2 次：read×1、exec×1
- 失败工具结果：0 个

### local-tools

- 会话：app `27b267d4-7f37-4ee6-8e18-651ef3f07cbe` / 引擎 `d051af17-fd86-4d43-8748-69aaa2ff2b92`
- 结果：completed（296s），transcript 事件 39 条（user 1 / assistant 18）
- 工具调用共 17 次：read×5、exec×9、process×3
- 失败工具结果：2 个
- **同参重复调用**：
  - ×2 process::{"action":"poll","sessionId":"clear-cloud","timeout":30000}
- main log 错误行（截选）：
  - `[2026-09-17 18:41:18.884] [info]  [OpenClaw stdout] 2026-09-17T18:41:18.884+08:00 [skills/workshop] experience review scheduled: session=agent:main:lobsterai:27b267d4-7f37-4ee6-8e18-651ef3f07cbe`

### music-search

- 会话：app `69c8d288-6b71-4db8-bb78-1d2acbd6923a` / 引擎 `5617e425-b1bc-4f64-b6f4-a0fc6550d707`
- 结果：completed（191s），transcript 事件 41 条（user 1 / assistant 17）
- 工具调用共 20 次：read×1、exec×3、process×4、web_search×5、web_fetch×7
- 失败工具结果：2 个
- **同参重复调用**：
  - ×3 process::{"action":"poll","sessionId":"tidal-cedar","timeout":30000}
- main log 错误行（截选）：
  - `[2026-09-17 18:44:42.566] [info]  [OpenClaw stdout] 2026-09-17T18:44:42.566+08:00 [skills/workshop] experience review scheduled: session=agent:main:lobsterai:69c8d288-6b71-4db8-bb78-1d2acbd6923a`

### pdf

- 会话：app `c808d8f9-9b85-431a-812c-61612aa18ad6` / 引擎 `592d8e6f-cf27-423f-a894-b132ef2f2ace`
- 结果：completed（93s），transcript 事件 23 条（user 1 / assistant 10）
- 工具调用共 9 次：read×1、write×1、exec×5、process×2
- 失败工具结果：0 个
- **同参重复调用**：
  - ×2 process::{"action":"poll","sessionId":"salty-haven","timeout":30000}
- main log 错误行（截选）：
  - `[2026-09-17 18:46:30.113] [info]  [OpenClaw stdout] 2026-09-17T18:46:30.113+08:00 [skills/workshop] experience review scheduled: session=agent:main:lobsterai:c808d8f9-9b85-431a-812c-61612aa18ad6`

### playwright

- 会话：app `5660718c-1c3f-4bfa-be03-233132b17f5f` / 引擎 `6ff338b4-f7a8-4987-a18c-db532b77a3ed`
- 结果：completed（72s），transcript 事件 15 条（user 1 / assistant 6）
- 工具调用共 5 次：browser×2、exec×3
- 失败工具结果：0 个
- **同参重复调用**：
  - ×2 exec::{"command":"dir \"C:\\Users\\cy599\\AppData\\Roaming\\NextWorkDev\\openclaw-8.1\\state\\media\\outbound\

### pptx

- 会话：app `72c8f464-b4af-465b-b7d5-26dbce682fb6` / 引擎 `5295d384-fe2f-439a-8b4a-3f1fe86f5e76`
- 结果：completed（244s），transcript 事件 52 条（user 1 / assistant 22）
- 工具调用共 26 次：read×5、exec×15、write×6
- 失败工具结果：0 个
- **同参重复调用**：
  - ×2 exec::{"command":"node shoot.js","timeoutSeconds":120,"workdir":"C:/Users/cy599/AppData/Roaming/NextWorkDev/op
- main log 错误行（截选）：
  - `[2026-09-17 18:52:15.029] [info]  [OpenClaw stdout] 2026-09-17T18:52:15.028+08:00 [skills/workshop] experience review scheduled: session=agent:main:lobsterai:72c8f464-b4af-465b-b7d5-26dbce682fb6`

### qwen-image

- 会话：app `abdd4320-c1ee-4b37-b4ff-8fda205046b7` / 引擎 `da27b0fb-0513-4722-b4bb-33e6726a17f5`
- 结果：timeout-no-outcome-line（耗时未知），transcript 事件 24 条（user 2 / assistant 10）
- 工具调用共 9 次：read×3、exec×4、secrets×1、ask_user×1
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `[2026-09-17 18:57:20.620] [error] [OpenClaw stderr] 2026-09-17T18:57:20.620+08:00 [diagnostic] stalled session: sessionId=da27b0fb-0513-4722-b4bb-33e6726a17f5 sessionKey=agent:main:lobsterai:abdd`
  - `[2026-09-17 18:57:50.625] [error] [OpenClaw stderr] 2026-09-17T18:57:50.625+08:00 [diagnostic] stalled session: sessionId=da27b0fb-0513-4722-b4bb-33e6726a17f5 sessionKey=agent:main:lobsterai:abdd`
  - `[2026-09-17 18:58:20.634] [error] [OpenClaw stderr] 2026-09-17T18:58:20.633+08:00 [diagnostic] stalled session: sessionId=da27b0fb-0513-4722-b4bb-33e6726a17f5 sessionKey=agent:main:lobsterai:abdd`
  - `[2026-09-17 18:58:50.638] [error] [OpenClaw stderr] 2026-09-17T18:58:50.638+08:00 [diagnostic] stalled session: sessionId=da27b0fb-0513-4722-b4bb-33e6726a17f5 sessionKey=agent:main:lobsterai:abdd`
  - `[2026-09-17 18:59:20.729] [error] [OpenClaw stderr] 2026-09-17T18:59:20.728+08:00 [diagnostic] stalled session: sessionId=da27b0fb-0513-4722-b4bb-33e6726a17f5 sessionKey=agent:main:lobsterai:abdd`
  - `[2026-09-17 18:59:50.687] [error] [OpenClaw stderr] 2026-09-17T18:59:50.686+08:00 [diagnostic] stalled session: sessionId=da27b0fb-0513-4722-b4bb-33e6726a17f5 sessionKey=agent:main:lobsterai:abdd`

### remotion

- 会话：app `0067fad1-7ed0-40de-bce8-8470f377be61` / 引擎 `e77c3fd8-ea92-4cbb-b379-20780702bb41`
- 结果：completed（161s），transcript 事件 26 条（user 1 / assistant 8）
- 工具调用共 14 次：read×3、exec×5、write×6
- 失败工具结果：0 个

### seedance

- 会话：app `976e5a25-f0fa-4992-85e3-ae086e81ce35` / 引擎 `06e06609-0068-49eb-b875-2d93debc5825`
- 结果：completed（120s），transcript 事件 19 条（user 1 / assistant 8）
- 工具调用共 7 次：read×3、exec×3、secrets×1
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `[2026-09-17 19:21:55.838] [debug] [Renderer][CoworkService] ignored streaming=false for non-current session 976e5a25-f0fa-4992-85e3-ae086e81ce35; current=none; reason=stream_error.`

### seedream

- 会话：app `1f417ea7-deff-48f6-bccc-528d2bcc2000` / 引擎 `cd745b14-4cdd-43d5-b121-1dae8f8717f6`
- 结果：completed（142s），transcript 事件 17 条（user 1 / assistant 6）
- 工具调用共 7 次：read×3、exec×3、secrets×1
- 失败工具结果：0 个

### skill-creator

- 会话：app `dd568874-fd1d-4791-9d64-6a2e35ee5daa` / 引擎 `7ce949af-18c7-4f16-bbfb-7e1625aa1731`
- 结果：completed（74s），transcript 事件 12 条（user 1 / assistant 4）
- 工具调用共 4 次：write×2、exec×2
- 失败工具结果：0 个

### skill-vetter

- 会话：app `f8b8c2ec-db44-425f-8a6a-fa4161170277` / 引擎 `8f945dcf-fd0d-4abc-aa7b-859c50e082bb`
- 结果：completed（86s），transcript 事件 18 条（user 1 / assistant 6）
- 工具调用共 8 次：read×1、exec×7
- 失败工具结果：0 个

### skin-creator

- 会话：app `801cb85e-789b-4441-8952-af4a675a243a` / 引擎 `549395e6-733a-40b9-8d5e-79fd35594640`
- 结果：completed（162s），transcript 事件 9 条（user 1 / assistant 3）
- 工具调用共 2 次：AskUserQuestion×1、lobsterai_skin_manage×1
- 失败工具结果：1 个
- main log 错误行（截选）：
  - `[2026-09-17 19:30:36.717] [debug] [Renderer][CoworkService] ignored streaming=false for non-current session 801cb85e-789b-4441-8952-af4a675a243a; current=none; reason=stream_error.`

### stock-analyzer

- 会话：app `5d342450-9a8b-4d68-b281-953525de8084` / 引擎 `bee33627-d404-4be6-bada-15c043d5b561`
- 结果：completed（74s），transcript 事件 18 条（user 1 / assistant 7）
- 工具调用共 7 次：read×1、exec×3、process×1、web_search×2
- 失败工具结果：0 个

### stock-announcements

- 会话：app `6bf137e7-18a6-4938-b57f-552af3bf4ee2` / 引擎 `b677154e-ed39-4a0e-8a81-194c2734baea`
- 结果：completed（37s），transcript 事件 9 条（user 1 / assistant 3）
- 工具调用共 2 次：read×1、web_search×1
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `[2026-09-17 19:32:56.935] [debug] [Renderer][CoworkService] ignored streaming=false for non-current session 6bf137e7-18a6-4938-b57f-552af3bf4ee2; current=none; reason=stream_error.`

### stock-explorer

- 会话：app `290a3b19-fddd-484b-a752-753d611b2444` / 引擎 `301687c0-a094-46ba-9350-300a9fe1bfa6`
- 结果：completed（25s），transcript 事件 10 条（user 1 / assistant 3）
- 工具调用共 3 次：read×1、exec×1、web_search×1
- 失败工具结果：0 个

### technology-news-search

- 会话：app `d0e09007-72ef-4caf-a118-9bd6aa34e619` / 引擎 `6bd0275d-189d-45e1-90cd-b91d98e51b29`
- 结果：completed（23s），transcript 事件 7 条（user 1 / assistant 2）
- 工具调用共 1 次：web_search×1
- 失败工具结果：0 个

### technology-search

- 会话：app `d3c9c102-b7fa-4d36-bf21-a795b27492e3` / 引擎 `fd7b4284-1d5f-448d-8883-abfbefcd8118`
- 结果：completed（25s），transcript 事件 7 条（user 1 / assistant 2）
- 工具调用共 1 次：web_search×1
- 失败工具结果：0 个

### web-search

- 会话：app `8c340825-2856-4d5a-8d10-6d07ca585636` / 引擎 `57ab46f0-b8ec-4d07-b5a5-602c3bc91b87`
- 结果：completed（21s），transcript 事件 7 条（user 1 / assistant 2）
- 工具调用共 1 次：web_search×1
- 失败工具结果：0 个

### xlsx

- 会话：app `d994a51c-4097-436f-9f4a-59a741d89804` / 引擎 `4dbe1155-e0bc-4e82-8423-6161311e3691`
- 结果：completed（61s），transcript 事件 17 条（user 1 / assistant 7）
- 工具调用共 6 次：read×1、write×1、exec×4
- 失败工具结果：0 个
- **同参重复调用**：
  - ×2 exec::{"command":"python .cowork-temp\\build_budget.py","workdir":"C:\\Users\\cy599\\AppData\\Roaming\\NextWor

### youdaonote

- 会话：app `ab8f9d75-d64a-4d7c-afd0-2f0b47eb0e4d` / 引擎 `61e91eac-e751-4534-b4f1-e36c64bc809a`
- 结果：timeout-no-outcome-line（耗时未知），transcript 事件 19 条（user 2 / assistant 7）
- 工具调用共 8 次：read×1、exec×5、web_fetch×1、secrets×1
- 失败工具结果：0 个
- main log 错误行（截选）：
  - `[2026-09-17 19:41:01.480] [error] [OpenClaw stderr] 2026-09-17T19:41:01.480+08:00 [diagnostic] stalled session: sessionId=61e91eac-e751-4534-b4f1-e36c64bc809a sessionKey=agent:main:lobsterai:ab8f`
  - `[2026-09-17 19:41:31.489] [error] [OpenClaw stderr] 2026-09-17T19:41:31.488+08:00 [diagnostic] stalled session: sessionId=61e91eac-e751-4534-b4f1-e36c64bc809a sessionKey=agent:main:lobsterai:ab8f`
  - `[2026-09-17 19:42:01.496] [error] [OpenClaw stderr] 2026-09-17T19:42:01.494+08:00 [diagnostic] stalled session: sessionId=61e91eac-e751-4534-b4f1-e36c64bc809a sessionKey=agent:main:lobsterai:ab8f`
  - `[2026-09-17 19:42:31.510] [error] [OpenClaw stderr] 2026-09-17T19:42:31.508+08:00 [diagnostic] stalled session: sessionId=61e91eac-e751-4534-b4f1-e36c64bc809a sessionKey=agent:main:lobsterai:ab8f`
  - `[2026-09-17 19:43:01.518] [error] [OpenClaw stderr] 2026-09-17T19:43:01.517+08:00 [diagnostic] stalled session: sessionId=61e91eac-e751-4534-b4f1-e36c64bc809a sessionKey=agent:main:lobsterai:ab8f`
  - `[2026-09-17 19:43:31.517] [error] [OpenClaw stderr] 2026-09-17T19:43:31.516+08:00 [diagnostic] stalled session: sessionId=61e91eac-e751-4534-b4f1-e36c64bc809a sessionKey=agent:main:lobsterai:ab8f`

### 88char-search

- 会话：app `a1ec1e20-a96b-4e8c-9f4a-9983a20552a4` / 引擎 `ca0ccc1a-04f2-4bd3-af3c-d4ae40231283`
- 结果：completed（80s），transcript 事件 19 条（user 1 / assistant 8）
- 工具调用共 7 次：read×1、exec×4、process×2
- 失败工具结果：0 个
- **同参重复调用**：
  - ×2 process::{"action":"poll","sessionId":"sharp-bison","timeout":30000}

## 三、给算法的问题清单（按实测行为归纳）

- **docx**：同参重复 1 组（最多 ×2）
- **article-writer**：main log 错误行 5 条
- **canvas-design**：同参重复 1 组（最多 ×2）；失败结果 1 个
- **content-planner**：main log 错误行 5 条
- **create-plan**：main log 错误行 5 条
- **daily-trending**：main log 错误行 5 条
- **develop-web-game**：main log 错误行 5 条
- **dingtalk-orchestrator**：main log 错误行 5 条
- **films-search**：同参重复 1 组（最多 ×2）
- **local-tools**：同参重复 1 组（最多 ×2）；失败结果 2 个
- **music-search**：同参重复 1 组（最多 ×3）；失败结果 2 个
- **pdf**：同参重复 1 组（最多 ×2）
- **playwright**：同参重复 1 组（最多 ×2）
- **pptx**：同参重复 1 组（最多 ×2）
- **qwen-image**：轮次超时 360s 未收敛——已定性：`nextclaw_image_generate` 工具当前实例不可用 + 模型误读 seedream/seedance 技能说明，最后 `ask_user` 挂起等用户回复，轮次无终态（**ask_user 类挂起无终态无超时兜底，引擎侧问题**）
- **seedance**：main log 错误行 1 条
- **skin-creator**：失败结果 1 个
- **stock-announcements**：main log 错误行 1 条
- **xlsx**：同参重复 1 组（最多 ×2）
- **youdaonote**：轮次超时 360s 未收敛——已定性：CLI 装好后发现本机没配 API Key，模型走 `secrets` 工具请求密钥后挂起（同上：等用户交互的轮次无终态）
- **88char-search**：同参重复 1 组（最多 ×2）——**非问题行为**：×2 是 `process poll` 轮询（等 pip install 完成），语义上就该同参；整轮形态健康（exec 失败 → 自装 requests → 验证 → 重跑成功，80s completed）