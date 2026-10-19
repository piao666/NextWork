# LobsterAI 瀹氭椂浠诲姟绯荤粺璁捐鏂囨。

## 鎬昏堪

LobsterAI 鐨勫畾鏃朵换鍔＄郴缁熸槸涓€濂楁í璺?**Renderer(UI) -> Main Process(IPC/涓氬姟閫昏緫) -> OpenClaw Gateway(璋冨害寮曟搸)** 涓夊眰鐨勭鍒扮鑷姩鍖栨墽琛屾鏋躲€傚畠鍏佽鐢ㄦ埛閫氳繃 UI 鐣岄潰銆両M 鑱婂ぉ鎴?Cowork 浼氳瘽鍒涘缓瀹氭椂浠诲姟锛岀敱 OpenClaw 鐨?Cron 寮曟搸杩涜璋冨害瑙﹀彂锛屽苟灏嗘墽琛岀粨鏋滈€氳繃 IM 閫氶亾鎴?Webhook 鎶曢€掔粰鐢ㄦ埛銆?

**鏍稿績璁捐鐞嗗康**锛?

1. **OpenClaw 椹卞姩** -- 鎵€鏈夊畾鏃朵换鍔＄殑璋冨害銆佹墽琛屻€佹姇閫掑潎鐢?OpenClaw Gateway 鍘熺敓瀹屾垚锛孡obsterAI 浣滀负涓婂眰搴旂敤鍙礋璐ｄ换鍔＄殑 CRUD 鍜?UI 灞曠ず锛屼笉鎺ョ娑堟伅鎶曢€掗€昏緫
2. **绛栫暐妯″紡(Policy Pattern)** -- 涓嶅悓鏉ユ簮鐨勪换鍔?UI/IM/Cowork/Legacy)鍚勮嚜鎷ユ湁鐙珛鐨勭瓥鐣ョ被锛屾帶鍒堕粯璁ゅ弬鏁般€佺粦瀹氬叧绯汇€佸彧璇诲瓧娈电瓑琛屼负
3. **鏉ユ簮鎺ㄦ柇(Origin Inference)** -- 閫氳繃 `sessionKey` 鐨勬牸寮忓弽鍚戞帹鏂换鍔℃潵婧愬拰鎵ц缁戝畾锛屽疄鐜颁笌鏃ф暟鎹殑鏃犵紳鍏煎
4. **娴佸紡杞** -- 閫氳繃 15 绉掗棿闅旂殑杞鏈哄埗灏?OpenClaw 鐨勪换鍔＄姸鎬佸彉鍖栧疄鏃舵帹閫佸埌 UI

### 绯荤粺鎬讳綋鏋舵瀯

```mermaid
graph TB
    subgraph Renderer["Renderer Process (React)"]
        UI["TaskForm / TaskList / TaskDetail"]
        Service["ScheduledTaskService"]
        Slice["scheduledTaskSlice (Redux)"]
        UI --> Service
        Service --> Slice
    end

    subgraph Main["Main Process (Electron)"]
        IPC["IPC Handlers<br/>scheduledTask:*"]
        CronSvc["CronJobService"]
        IMHandler["imScheduledTaskHandler"]
        IMCowork["imCoworkHandler"]
        ChannelSync["OpenClawChannelSessionSync"]
        IMHandler --> IMCowork
    end

    subgraph OpenClaw["OpenClaw Gateway"]
        CronEngine["Cron Scheduler"]
        AgentExec["Agent Execution"]
        Delivery["Delivery Engine"]
        ChannelAdapter["Channel Adapters<br/>(Feishu/DingTalk/Telegram/...)"]
        CronEngine --> AgentExec
        AgentExec --> Delivery
        Delivery --> ChannelAdapter
    end

    Service -->|"IPC invoke"| IPC
    IPC -->|"cron.add / cron.update / ..."| CronSvc
    CronSvc -->|"Gateway RPC"| CronEngine
    CronSvc -->|"polling 15s"| CronEngine
    CronSvc -->|"statusUpdate / runUpdate"| Slice
    IMCowork -->|"createScheduledTask callback"| IPC
    ChannelAdapter -->|"Feishu/DingTalk API"| IMTarget["IM 鐢ㄦ埛/缇ょ粍"]
```

---

## 鍒嗚堪锛氬悇妯″潡璇﹁В

---

### 1. 绫诲瀷绯荤粺 (`src/renderer/types/scheduledTask.ts`)

瀹氫箟浜嗗畾鏃朵换鍔＄殑鍏ㄩ儴鍓嶇绫诲瀷锛屾槸 Renderer 涓?Main Process 涔嬮棿 IPC 閫氫俊鐨勬暟鎹绾︺€?

#### 1.1 Schedule -- 璋冨害鏃堕棿

```typescript
type Schedule =
  | { kind: 'at'; at: string }              // 涓€娆℃€э細ISO 8601 鏃堕棿鎴?
  | { kind: 'every'; everyMs: number; anchorMs?: number }  // 鍥哄畾闂撮殧锛堟绉掞級
  | { kind: 'cron'; expr: string; tz?: string; staggerMs?: number }  // Cron 琛ㄨ揪寮?
```

#### 1.2 Payload -- 鎵ц鍐呭

```typescript
type ScheduledTaskPayload =
  | { kind: 'agentTurn'; message: string; timeoutSeconds?: number }   // Agent 瀵硅瘽杞
  | { kind: 'systemEvent'; text: string }                              // 绯荤粺浜嬩欢娉ㄥ叆
```

- `agentTurn`锛氬湪闅旂浼氳瘽涓墽琛屽畬鏁寸殑 Agent 瀵硅瘽杞锛屾敮鎸佽秴鏃舵帶鍒?
- `systemEvent`锛氬悜涓讳細璇濇敞鍏ヤ竴鏉＄郴缁熶簨浠舵秷鎭?

#### 1.3 Delivery -- 鎶曢€掗厤缃?

```typescript
interface ScheduledTaskDelivery {
  mode: 'none' | 'announce' | 'webhook';
  channel?: string;      // IM 閫氶亾鍚嶏細'feishu', 'dingtalk-connector', 'telegram' 绛?
  to?: string;           // 鐩爣鏍囪瘑锛氫細璇?ID 鎴?Webhook URL
  accountId?: string;    // 澶氳处鍙峰満鏅笅鐨勮处鍙锋爣璇?
  bestEffort?: boolean;  // 鎶曢€掑け璐ユ槸鍚﹀奖鍝嶄换鍔＄姸鎬?
}
```

#### 1.4 TaskState -- 杩愯鐘舵€?

```typescript
interface TaskState {
  nextRunAtMs: number | null;
  lastRunAtMs: number | null;
  lastStatus: 'success' | 'error' | 'skipped' | 'running' | null;
  lastError: string | null;
  lastDurationMs: number | null;
  runningAtMs: number | null;
  consecutiveErrors: number;
}
```

#### 1.5 鏍稿績绫诲瀷鍏崇郴

```mermaid
classDiagram
    class ScheduledTask {
        +string id
        +string name
        +string description
        +boolean enabled
        +Schedule schedule
        +string sessionTarget
        +string wakeMode
        +ScheduledTaskPayload payload
        +ScheduledTaskDelivery delivery
        +string|null agentId
        +string|null sessionKey
        +TaskState state
        +string createdAt
        +string updatedAt
    }

    class ScheduledTaskInput {
        +string name
        +string description
        +boolean enabled
        +Schedule schedule
        +string sessionTarget
        +string wakeMode
        +ScheduledTaskPayload payload
        +ScheduledTaskDelivery delivery
        +string|null agentId
        +string|null sessionKey
    }

    class ScheduledTaskRun {
        +string id
        +string taskId
        +string|null sessionId
        +string|null sessionKey
        +string status
        +string startedAt
        +string|null finishedAt
        +number|null durationMs
        +string|null error
    }

    ScheduledTask --> Schedule
    ScheduledTask --> ScheduledTaskPayload
    ScheduledTask --> ScheduledTaskDelivery
    ScheduledTask --> TaskState
    ScheduledTaskInput --> Schedule
    ScheduledTaskInput --> ScheduledTaskPayload
    ScheduledTaskInput --> ScheduledTaskDelivery
    ScheduledTaskRun --> ScheduledTask : taskId
```

---

### 2. 绛栫暐妯″紡 (`src/common/scheduledTaskPolicies/`)

绛栫暐妯″紡鏄畾鏃朵换鍔＄郴缁熺殑鏍稿績璁捐鎶借薄锛岀敤浜庡鐞嗕笉鍚屾潵婧愪换鍔＄殑宸紓鍖栬涓恒€?

#### 2.1 TaskPolicy 鎺ュ彛

```typescript
interface TaskPolicy {
  readonly kind: TaskOriginKind;
  getCreateDefaults(origin: TaskOrigin): Partial<PolicyTaskInput>;
  normalizeDraft(draft: PolicyTaskModel): PolicyTaskModel;
  onDeliveryChanged(draft: PolicyTaskModel, newDelivery: PolicyDelivery): PolicyTaskModel;
  toWireBinding(binding: ExecutionBinding): WireBinding;
  describeRunBehavior(task: PolicyTaskModel): string;
  getReadonlyFields(): string[];
}
```

姣忎釜鏂规硶鐨勮亴璐ｏ細

| 鏂规硶 | 鑱岃矗 |
|------|------|
| `getCreateDefaults` | 杩斿洖璇ユ潵婧愪换鍔＄殑榛樿鍙傛暟 |
| `normalizeDraft` | 淇濆瓨鍓嶇殑褰掍竴鍖栨牎楠岋紙鑷姩濉厖銆佺粦瀹氫竴鑷存€э級 |
| `onDeliveryChanged` | 鐢ㄦ埛淇敼鎶曢€掗厤缃椂鑱斿姩鏇存柊缁戝畾鍏崇郴 |
| `toWireBinding` | 灏嗛鍩熸ā鍨嬬殑 `ExecutionBinding` 鏄犲皠涓?OpenClaw 鐨?`sessionTarget`/`sessionKey` |
| `describeRunBehavior` | 鐢熸垚浜虹被鍙鐨勮繍琛岃涓烘弿杩?|
| `getReadonlyFields` | 杩斿洖 UI 涓笉鍙紪杈戠殑瀛楁鍒楄〃 |

#### 2.2 鍥涚绛栫暐瀹炵幇

```mermaid
classDiagram
    class TaskPolicy {
        <<interface>>
        +kind: TaskOriginKind
        +getCreateDefaults()
        +normalizeDraft()
        +onDeliveryChanged()
        +toWireBinding()
        +describeRunBehavior()
        +getReadonlyFields()
    }

    class ManualTaskPolicy {
        +kind = 'manual'
        sessionTarget: isolated
        delivery: announce to last
    }

    class IMTaskPolicy {
        +kind = 'im'
        sessionTarget: main
        delivery: announce to origin platform
    }

    class CoworkTaskPolicy {
        +kind = 'cowork'
        sessionTarget: main
        delivery: announce to last
    }

    class LegacyTaskPolicy {
        +kind = 'legacy'
        sessionTarget: main
        wakeMode: next-heartbeat
    }

    class TaskPolicyRegistry {
        -policies: Map~string, TaskPolicy~
        +get(origin: TaskOrigin): TaskPolicy
    }

    TaskPolicy <|.. ManualTaskPolicy
    TaskPolicy <|.. IMTaskPolicy
    TaskPolicy <|.. CoworkTaskPolicy
    TaskPolicy <|.. LegacyTaskPolicy
    TaskPolicyRegistry --> TaskPolicy
```

**鍚勭瓥鐣ラ粯璁ゅ弬鏁板姣旓細**

| 绛栫暐 | sessionTarget | wakeMode | delivery.mode | delivery.channel | 鍙瀛楁 |
|------|--------------|----------|---------------|-----------------|---------|
| ManualTaskPolicy | `isolated` | `now` | `announce` | `last` | 鏃?|
| IMTaskPolicy | `main` | `now` | `announce` | 鏉ユ簮骞冲彴 | `origin` |
| CoworkTaskPolicy | `main` | `now` | `announce` | `last` | `origin` |
| LegacyTaskPolicy | `main` | `next-heartbeat` | -- | -- | `origin` |

**绛栫暐鍒囨崲 delivery 鏃剁殑缁戝畾鑱斿姩锛?*

- **ManualTaskPolicy**锛氬綋鐢ㄦ埛閫夋嫨 IM 閫氶亾鎶曢€掓椂锛岃嚜鍔ㄥ皢 binding 鍒囨崲涓?`im_session`锛涘彇娑?IM 鎶曢€掓椂锛岄噸缃负 `new_session`
- **IMTaskPolicy**锛氭姇閫掗€氶亾濮嬬粓閿佸畾鍦ㄦ潵婧?IM 骞冲彴锛涘垏鎹负 `none`/`webhook` 鏃堕噸缃负 `new_session`
- **CoworkTaskPolicy**锛氭姇閫掑彉鏇翠笉褰卞搷缁戝畾锛堝缁堢粦瀹氬師濮嬩細璇濓級
- **LegacyTaskPolicy**锛氬吋瀹规棫浠诲姟锛屾姇閫掍负 IM 鏃惰嚜鍔ㄥ垱寤?`im_session` 缁戝畾

#### 2.3 TaskPolicyRegistry

```typescript
const taskPolicyRegistry = new TaskPolicyRegistry([
  new LegacyTaskPolicy(),
  new IMTaskPolicy(),
  new CoworkTaskPolicy(),
  new ManualTaskPolicy(),
]);
```

閫氳繃 `registry.get(origin)` 鑾峰彇瀵瑰簲绛栫暐锛涘鏋?origin 涓嶅尮閰嶏紝fallback 鍒?`ManualTaskPolicy`銆?

---

### 3. 鏉ユ簮涓庣粦瀹氭帹鏂?(`src/common/scheduledTaskOrigin.ts`)

瀹氫箟浜嗕换鍔＄殑**鏉ユ簮(Origin)**鍜?*鎵ц缁戝畾(Binding)**涓や釜鏍稿績姒傚康銆?

#### 3.1 TaskOrigin -- 浠诲姟浠庡摢閲屾潵

```typescript
type TaskOrigin =
  | { kind: 'legacy' }                                         // 鏃х増浠诲姟
  | { kind: 'im'; platform: string; conversationId: string }   // IM 鍒涘缓
  | { kind: 'cowork'; sessionId: string }                      // Cowork 浼氳瘽鍒涘缓
  | { kind: 'manual' }                                         // UI 鎵嬪姩鍒涘缓
```

#### 3.2 ExecutionBinding -- 浠诲姟濡備綍鎵ц

```typescript
type ExecutionBinding =
  | { kind: 'new_session' }                                      // 姣忔瑙﹀彂鍒涘缓鏂颁細璇?
  | { kind: 'ui_session'; sessionId: string }                    // 鍦ㄦ寚瀹?UI 浼氳瘽涓墽琛?
  | { kind: 'im_session'; platform: string; conversationId: string; sessionId?: string }  // IM 浼氳瘽缁戝畾
  | { kind: 'session_key'; sessionKey: string }                  // 浣跨敤鏄惧紡 sessionKey
```

#### 3.3 inferOriginAndBinding -- 鍙嶅悜鎺ㄦ柇

`inferOriginAndBinding()` 鍑芥暟閫氳繃瑙ｆ瀽 `sessionKey` 鐨勬牸寮忔潵鍙嶅悜鎺ㄦ柇浠诲姟鐨勬潵婧愬拰缁戝畾锛岀敤浜庡吋瀹规病鏈夊瓨鍌ㄥ厓鏁版嵁鐨勬棫浠诲姟锛?

```mermaid
flowchart TD
    A["杈撳叆: task.sessionKey"] --> B{sessionKey 瀛樺湪?}
    B -->|No| G["origin: manual<br/>binding: new_session"]
    B -->|Yes| C{鏄?managed key?<br/>agent:main:lobsterai:*}
    C -->|Yes| D{delivery 鎸囧悜 IM 閫氶亾?}
    D -->|Yes| E["origin: im<br/>binding: im_session"]
    D -->|No| F["origin: cowork<br/>binding: ui_session"]
    C -->|No| H{鏄?channel key?<br/>agent:*:platform:*}
    H -->|Yes| I["origin: im<br/>binding: im_session"]
    H -->|No| J["origin: cowork<br/>binding: session_key"]
```

**SessionKey 鏍煎紡璇存槑锛?*

| 鏍煎紡 | 绀轰緥 | 鍚箟 |
|------|------|------|
| `agent:main:lobsterai:{sessionId}` | `agent:main:lobsterai:abc123` | 鎵樼浼氳瘽锛圲I/Cowork 鍒涘缓锛?|
| `agent:{agentId}:{platform}:{subtype}:{conversationId}` | `agent:main:feishu:direct:ou_xxx` | IM 閫氶亾浼氳瘽 |
| `cron:{jobId}` | `cron:job-456` | 闅旂鐨?Cron 浼氳瘽 |

---

### 4. TaskModelMapper (`src/common/taskModelMapper.ts`)

璐熻矗**绾挎牸寮?Wire Format)**涓?*棰嗗煙妯″瀷(Domain Model)**涔嬮棿鐨勫弻鍚戣浆鎹€?

```mermaid
flowchart LR
    Wire["WireTask<br/>(IPC 浼犺緭鏍煎紡)"] -->|"fromWire()"| Domain["PolicyTaskModel<br/>(鍚?origin + binding)"]
    Domain -->|"toWireInput()"| Input["PolicyTaskInput<br/>(IPC 鍐欏叆鏍煎紡)"]
    Origin["TaskOrigin + defaults"] -->|"createDraft()"| Domain
```

涓変釜鏍稿績鏂规硶锛?

| 鏂规硶 | 杈撳叆 | 杈撳嚭 | 鐢ㄩ€?|
|------|------|------|------|
| `fromWire()` | `WireTask` + 鍙€?`meta` | `PolicyTaskModel` | 浠?IPC 鏁版嵁杩樺師棰嗗煙妯″瀷 |
| `toWireInput()` | `PolicyTaskModel` + `TaskPolicy` | `PolicyTaskInput` | 淇濆瓨鏃惰浆涓?IPC 鏍煎紡 |
| `createDraft()` | `TaskOrigin` + `defaults` | `PolicyTaskModel` | 鍒涘缓绌虹櫧鑽夌 |

---

### 5. 鎻愰啋鏂囨湰瑙ｆ瀽 (`src/common/scheduledReminderText.ts`)

澶勭悊涓夌涓嶅悓鏍煎紡鐨勫畾鏃舵彁閱掓枃鏈紝鎻愪緵缁熶竴鐨勮В鏋愭帴鍙ｃ€?

**鏀寔鐨勬牸寮忥細**

| 鏍煎紡 | 绀轰緥 | 瑙ｆ瀽鍑芥暟 |
|------|------|---------|
| 缁撴瀯鍖栨彁绀?| `A scheduled reminder has been triggered. The reminder content is: ...` | `parseScheduledReminderPrompt()` |
| Legacy 绯荤粺娑堟伅 | `System: [2026-03-21 09:00] 鈴?鏌ョ湅閭` | `parseLegacyScheduledReminderSystemMessage()` |
| 绠€鍗?emoji 鏍煎紡 | `鈴?鎻愰啋锛氭煡鐪嬮偖绠盽 | `parseSimpleScheduledReminderText()` |

缁熶竴鍏ュ彛 `getScheduledReminderDisplayText()` 鎸変紭鍏堢骇渚濇灏濊瘯涓夌瑙ｆ瀽鍣紝杩斿洖绾枃鏈彁閱掑唴瀹广€?

---

### 6. Renderer 灞?-- UI 涓庣姸鎬佺鐞?

#### 6.1 缁勪欢缁撴瀯

```mermaid
graph TD
    STV["ScheduledTasksView<br/>(涓诲鍣?"] --> TL["TaskList<br/>(浠诲姟鍒楄〃)"]
    STV --> TF["TaskForm<br/>(鍒涘缓/缂栬緫琛ㄥ崟)"]
    STV --> TD["TaskDetail<br/>(璇︽儏+鍘嗗彶)"]
    STV --> ARH["AllRunsHistory<br/>(璺ㄤ换鍔¤繍琛屽巻鍙?"]
    TD --> TRH["TaskRunHistory<br/>(鍗曚换鍔¤繍琛岃褰?"]
    TD --> RSM["RunSessionModal<br/>(浼氳瘽璇︽儏寮圭獥)"]
```

#### 6.2 ScheduledTaskService (`src/renderer/services/scheduledTask.ts`)

灏佽鎵€鏈?IPC 璋冪敤骞舵ˉ鎺?Redux dispatch锛?

```typescript
class ScheduledTaskService {
  // CRUD 鎿嶄綔
  async loadTasks()                          // IPC: scheduledTask:list
  async createTask(input)                    // IPC: scheduledTask:create
  async updateTaskById(id, partial)          // IPC: scheduledTask:update
  async deleteTask(id)                       // IPC: scheduledTask:delete
  async toggleTask(id, enabled)              // IPC: scheduledTask:toggle

  // 鎵ц鎿嶄綔
  async runManually(id)                      // IPC: scheduledTask:runManually
  async stopTask(id)                         // IPC: scheduledTask:stop

  // 鏌ヨ鎿嶄綔
  async loadRuns(taskId, limit?, offset?)    // IPC: scheduledTask:listRuns
  async loadAllRuns(limit?, offset?)         // IPC: scheduledTask:listAllRuns
  async listChannels()                       // IPC: scheduledTask:listChannels
  async listChannelConversations(channel)    // IPC: scheduledTask:listChannelConversations
}
```

#### 6.3 Redux Slice (`scheduledTaskSlice.ts`)

```typescript
interface ScheduledTaskState {
  tasks: ScheduledTask[];
  selectedTaskId: string | null;
  viewMode: 'list' | 'create' | 'edit' | 'detail';
  runs: Record<string, ScheduledTaskRun[]>;
  allRuns: ScheduledTaskRunWithName[];
  loading: boolean;
  error: string | null;
}
```

鐘舵€佹洿鏂版潵婧愶細
- **鐢ㄦ埛鎿嶄綔** -> Service 璋冪敤 -> IPC 杩斿洖 -> dispatch action
- **杞鎺ㄩ€?* -> IPC 浜嬩欢鐩戝惉 -> dispatch action锛坄updateTaskState`, `addOrUpdateRun`锛?

---

### 7. Main Process -- IPC 澶勭悊涓庝笟鍔￠€昏緫

#### 7.1 IPC 閫氶亾鎬昏

鍏?14 涓?`scheduledTask:*` invoke 閫氶亾 + 3 涓箍鎾簨浠讹細

| 閫氶亾 | 鏂瑰悜 | 鍔熻兘 |
|------|------|------|
| `scheduledTask:list` | Request-Reply | 鑾峰彇鍏ㄩ儴浠诲姟 |
| `scheduledTask:get` | Request-Reply | 鑾峰彇鍗曚釜浠诲姟 |
| `scheduledTask:create` | Request-Reply | 鍒涘缓浠诲姟锛堝惈 IM delivery 褰掍竴鍖栵級 |
| `scheduledTask:update` | Request-Reply | 鏇存柊浠诲姟锛堝惈 IM delivery 褰掍竴鍖栵級 |
| `scheduledTask:delete` | Request-Reply | 鍒犻櫎浠诲姟 |
| `scheduledTask:toggle` | Request-Reply | 鍚敤/绂佺敤浠诲姟 |
| `scheduledTask:runManually` | Request-Reply | 鎵嬪姩瑙﹀彂鎵ц |
| `scheduledTask:stop` | Request-Reply | 鍋滄鎵ц锛圢o-op锛?|
| `scheduledTask:listRuns` | Request-Reply | 鑾峰彇浠诲姟杩愯鍘嗗彶 |
| `scheduledTask:countRuns` | Request-Reply | 鑾峰彇杩愯娆℃暟 |
| `scheduledTask:listAllRuns` | Request-Reply | 鑾峰彇鍏ㄥ眬杩愯鍘嗗彶 |
| `scheduledTask:resolveSession` | Request-Reply | 鑾峰彇鐬€佷細璇濆唴瀹?|
| `scheduledTask:listChannels` | Request-Reply | 鍒楀嚭鍙敤 IM 閫氶亾 |
| `scheduledTask:listChannelConversations` | Request-Reply | 鍒楀嚭閫氶亾涓嬬殑浼氳瘽 |
| `scheduledTask:statusUpdate` | Broadcast | 浠诲姟鐘舵€佸彉鏇存帹閫?|
| `scheduledTask:runUpdate` | Broadcast | 杩愯璁板綍鏇存柊鎺ㄩ€?|
| `scheduledTask:refresh` | Broadcast | 鍏ㄩ噺鍒锋柊淇″彿 |

#### 7.2 Create/Update 鐨?IM Delivery 褰掍竴鍖?

褰?`delivery.mode === 'announce'` 涓旀寚瀹氫簡 IM 閫氶亾鏃讹紝IPC handler 鎵ц浠ヤ笅褰掍竴鍖栵細

```mermaid
flowchart TD
    A["鎺ユ敹 ScheduledTaskInput"] --> B{delivery.mode === 'announce'<br/>涓?channel + to 瀛樺湪?}
    B -->|No| G["鐩存帴浼犻€掔粰 CronJobService"]
    B -->|Yes| C["瑙ｆ瀽骞冲彴: CHANNEL_PLATFORM_MAP[channel]"]
    C --> D["璁剧疆 sessionTarget = 'isolated'"]
    D --> E["鍓ョ IM 瀛愮被鍨嬪墠缂€<br/>direct:ou_xxx -> ou_xxx<br/>group:oc_xxx -> oc_xxx"]
    E --> F{骞冲彴鏄?DingTalk?}
    F -->|Yes| H["璋冪敤 primeConversationReplyRoute<br/>棰勬敞鍐屽嚭绔欏洖澶嶈矾鐢?]
    F -->|No| I["鏃犻渶棰濆澶勭悊"]
    H --> G
    I --> G
```

**涓轰粈涔堣鍓ョ鍓嶇紑锛?*

LobsterAI 鐨?`imStore` 涓瓨鍌ㄧ殑 `conversationId` 甯︽湁 IM 瀛愮被鍨嬪墠缂€锛堝 `direct:ou_xxx` 琛ㄧず椋炰功绉佽亰锛宍group:oc_xxx` 琛ㄧず椋炰功缇よ亰锛夈€備絾 OpenClaw 鐨勯涔︽彃浠朵腑 `normalizeFeishuTarget()` 涓嶈瘑鍒?`direct:` 鍓嶇紑锛屼細灏?`direct:ou_xxx` 鍘熸牱浼犻€掔粰椋炰功 API锛屽鑷?400 閿欒銆傚洜姝ゅ湪浼犻€掔粰 OpenClaw 涔嬪墠闇€瑕佸墺绂绘鍓嶇紑銆?

---

### 8. CronJobService (`src/main/libs/cronJobService.ts`)

#### 8.1 鑱岃矗

`CronJobService` 鏄?LobsterAI 涓?OpenClaw Gateway 涔嬮棿鐨?**閫傞厤鍣ㄥ眰**锛屽皝瑁呬簡鎵€鏈?Cron RPC 璋冪敤銆?

```mermaid
classDiagram
    class CronJobService {
        -getGatewayClient() GatewayClientLike
        -ensureGatewayReady() Promise~void~
        -pollInterval: NodeJS.Timeout
        -lastStateHashes: Map~string, string~
        -lastRunAtMap: Map~string, number~
        -jobNameCache: Map~string, string~
        +addJob(input) Promise~ScheduledTask~
        +updateJob(id, input) Promise~ScheduledTask~
        +removeJob(id) Promise~void~
        +toggleJob(id, enabled) Promise~ScheduledTask~
        +runJob(id) Promise~void~
        +listJobs() Promise~ScheduledTask[]~
        +listRuns(jobId, limit, offset) Promise~ScheduledTaskRun[]~
        +listAllRuns(limit, offset) Promise~ScheduledTaskRunWithName[]~
        +startPolling() void
        +stopPolling() void
        -pollOnce() Promise~void~
        -emitStatusUpdate(taskId, state) void
        -emitRunUpdate(run) void
        -emitFullRefresh() void
    }

    class GatewayClient {
        +request(method, params) Promise~any~
    }

    CronJobService --> GatewayClient : "cron.add / cron.update / ..."
```

#### 8.2 Gateway RPC 鏂规硶鏄犲皠

| CronJobService 鏂规硶 | Gateway RPC | 璇存槑 |
|---------------------|------------|------|
| `addJob()` | `cron.add` | 鍒涘缓 Cron Job |
| `updateJob()` | `cron.update` | 鏇存柊 Cron Job锛坧atch 妯″紡锛?|
| `removeJob()` | `cron.remove` | 鍒犻櫎 Cron Job |
| `toggleJob()` | `cron.update` | 鏇存柊 enabled 瀛楁 |
| `runJob()` | `cron.run` | 绔嬪嵆瑙﹀彂鎵ц |
| `listJobs()` | `cron.list` | 鍒楀嚭鎵€鏈?Job锛堝惈 disabled锛?|
| `listRuns()` | `cron.runs` | 鏌ヨ Job 鐨勮繍琛屽巻鍙?|
| `listAllRuns()` | `cron.runs` | 鏌ヨ鍏ㄥ眬杩愯鍘嗗彶 |

#### 8.3 杞鏈哄埗

```mermaid
sequenceDiagram
    participant CS as CronJobService
    participant GW as OpenClaw Gateway
    participant Win as BrowserWindow

    loop 姣?15 绉?
        CS->>GW: cron.list (includeDisabled: true)
        GW-->>CS: GatewayJob[]
        CS->>CS: 璁＄畻姣忎釜 Job 鐨勭姸鎬佸搱甯?
        alt 鐘舵€佸搱甯屽彉鍖?
            CS->>Win: scheduledTask:statusUpdate
        end
        alt lastRunAtMs 澧炲姞
            CS->>GW: cron.runs (scope: 'job', limit: 1)
            GW-->>CS: 鏈€鏂?RunLogEntry
            CS->>Win: scheduledTask:runUpdate
        end
        alt 棣栨杞
            CS->>Win: scheduledTask:refresh
        end
    end
```

#### 8.4 绫诲瀷鏄犲皠

CronJobService 鍦?LobsterAI 鍓嶇绫诲瀷鍜?OpenClaw Gateway 绫诲瀷涔嬮棿杩涜鍙屽悜杞崲锛?

| 鍓嶇绫诲瀷 | Gateway 绫诲瀷 | 杞崲鍑芥暟 |
|---------|-------------|---------|
| `Schedule` | `GatewaySchedule` | `mapGatewaySchedule()` / `toGatewaySchedule()` |
| `ScheduledTaskPayload` | `GatewayPayload` | `toGatewayPayload()` |
| `ScheduledTaskDelivery` | `GatewayDelivery` | `toGatewayDelivery()` |
| `TaskState` | `GatewayJobState` | `mapGatewayTaskState()` |
| `ScheduledTask` | `GatewayJob` | `mapGatewayJob()` |

---

### 9. IM 瀹氭椂浠诲姟妫€娴?(`src/main/im/imScheduledTaskHandler.ts`)

#### 9.1 妫€娴嬫祦绋?

褰撶敤鎴烽€氳繃 IM 鍙戦€佹秷鎭椂锛岀郴缁熶細鑷姩妫€娴嬫槸鍚﹀寘鍚畾鏃舵彁閱掕姹傦細

```mermaid
sequenceDiagram
    participant User as IM 鐢ㄦ埛
    participant IMH as imCoworkHandler
    participant Det as ScheduledTaskDetector
    participant LLM as LLM API
    participant IPC as create IPC handler

    User->>IMH: "鏄庡ぉ涓婂崍9鐐规彁閱掓垜鏌ユ敹閭欢"
    IMH->>Det: looksLikeIMScheduledTaskCandidate(text)
    Det-->>IMH: true (姝ｅ垯鍖归厤鍒板叧閿瘝)
    IMH->>Det: detectScheduledTaskRequest(message)
    Det->>LLM: 鎻愬彇缁撴瀯鍖栨彁閱掕姹?
    LLM-->>Det: { shouldCreateTask: true, scheduleAt, reminderBody, taskName }
    Det->>Det: normalizeDetectedScheduledTaskRequest()
    Det-->>IMH: ParsedIMScheduledTaskRequest
    IMH->>IPC: createScheduledTask({ sessionId, message, request })
    IPC-->>IMH: { success: true, taskId }
    IMH->>User: "濂界殑锛屽凡璁剧疆濂芥彁閱掞紒1澶╁悗锛?9:00锛変細鎻愰啋浣?.."
```

#### 9.2 妫€娴嬬閬?

1. **姝ｅ垯棰勮繃婊?* (`looksLikeIMScheduledTaskCandidate`)锛氭鏌ユ秷鎭槸鍚﹀寘鍚椂闂寸浉鍏冲叧閿瘝锛坄鎻愰啋`, `瀹氭椂`, `闂归挓`, `remind`, `schedule`, `tomorrow` 绛夛級
2. **LLM 缁撴瀯鍖栨彁鍙?*锛氳皟鐢?LLM 灏嗚嚜鐒惰瑷€瑙ｆ瀽涓?`{ shouldCreateTask, scheduleAt, reminderBody, taskName }`
3. **褰掍竴鍖?* (`normalizeDetectedScheduledTaskRequest`)锛氶獙璇佹椂闂存湁鏁堟€с€佺敓鎴愪换鍔″悕绉般€佹牸寮忓寲纭鏂囨湰

#### 9.3 IM 鍒涘缓鐨勬秷鎭簭鍒?

鐩存帴妫€娴嬪埌瀹氭椂鎻愰啋璇锋眰鍚庯紝`imCoworkHandler` 浼氳褰曚互涓嬫秷鎭簭鍒楀埌 Cowork 浼氳瘽涓細

```
[USER]       "鏄庡ぉ涓婂崍9鐐规彁閱掓垜鏌ユ敹閭欢"
[TOOL_USE]   { toolName: "cron", action: "add", job: { name, schedule, payload } }
[TOOL_RESULT] { id, name, agentId, sessionKey, payloadText, scheduleAt }
[ASSISTANT]  "濂界殑锛屽凡璁剧疆濂芥彁閱掞紒1澶╁悗锛?9:00锛変細鎻愰啋浣?.."
```

---

### 10. 浼氳瘽閿鐞?(`src/main/libs/openclawChannelSessionSync.ts`)

#### 10.1 SessionKey 鏍煎紡

OpenClaw 浣跨敤 `sessionKey` 鏉ユ爣璇嗗拰绠＄悊浼氳瘽銆侺obsterAI 瀹氫箟浜嗕笁绉嶆牸寮忥細

| 绫诲瀷 | 鏍煎紡 | 绀轰緥 | 鐢ㄩ€?|
|------|------|------|------|
| 鎵樼浼氳瘽 | `agent:{agentId}:lobsterai:{sessionId}` | `agent:main:lobsterai:abc123` | UI/Cowork 鍒涘缓鐨勪細璇?|
| 閫氶亾浼氳瘽 | `agent:{agentId}:{platform}:{subtype}:{conversationId}` | `agent:main:feishu:direct:ou_xxx` | IM 骞冲彴鐨勪細璇?|
| Cron 浼氳瘽 | `cron:{jobId}` | `cron:job-456` | 闅旂 Cron 浠诲姟鐨勭嫭绔嬩細璇?|

#### 10.2 骞冲彴鏄犲皠

```typescript
const CHANNEL_PLATFORM_MAP: Record<string, IMPlatform> = {
  'dingtalk-connector': 'dingtalk',
  'feishu': 'feishu',
  'telegram': 'telegram',
  'discord': 'discord',
  'netease-im': 'netease-im',
  'netease-bee': 'netease-bee',
};

const PLATFORM_TO_CHANNEL_MAP: Record<IMPlatform, string> = {
  'dingtalk': 'dingtalk-connector',
  'feishu': 'feishu',
  'telegram': 'telegram',
  'discord': 'discord',
  'netease-im': 'netease-im',
  'netease-bee': 'netease-bee',
};
```

#### 10.3 delivery.to 鏍煎紡杞崲閾?

```mermaid
flowchart LR
    A["imStore 瀛樺偍<br/>direct:ou_xxx"] -->|"UI TaskForm 閫夋嫨"| B["ScheduledTaskInput<br/>delivery.to = direct:ou_xxx"]
    B -->|"IPC handler 鍓ョ鍓嶇紑"| C["CronJobService<br/>delivery.to = ou_xxx"]
    C -->|"Gateway RPC"| D["OpenClaw CronJob<br/>delivery.to = ou_xxx"]
    D -->|"瑙﹀彂鏃?announce"| E["Feishu Plugin<br/>normalizeFeishuTarget(ou_xxx)"]
    E -->|"Feishu API"| F["receive_id = ou_xxx<br/>receive_id_type = open_id"]
```

---

### 11. OpenClaw Cron 璋冨害寮曟搸

OpenClaw Gateway 鍐呯疆 Cron 璋冨害寮曟搸锛岃礋璐ｅ畾鏃朵换鍔＄殑瀛樺偍銆佽皟搴﹁Е鍙戙€佷細璇濆垱寤恒€丄gent 鎵ц鍜岀粨鏋滄姇閫掋€?

#### 11.1 Cron Job 鏁版嵁妯″瀷

```typescript
interface CronJob {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  schedule: CronSchedule;           // at | every | cron
  sessionTarget: 'main' | 'isolated';
  wakeMode: 'now' | 'next-heartbeat';
  payload: CronPayload;            // systemEvent | agentTurn
  delivery?: CronDelivery;         // announce | webhook | none
  failureAlert?: CronFailureAlert;
  agentId?: string | null;
  sessionKey?: string | null;
  deleteAfterRun?: boolean;        // 涓€娆℃€т换鍔¤嚜鍔ㄥ垹闄?
  state: CronJobState;
  createdAtMs: number;
  updatedAtMs: number;
}
```

#### 11.2 涓ゆ潯鎵ц璺緞

```mermaid
flowchart TD
    Trigger["Cron 瑙﹀彂"] --> Check{sessionTarget?}

    Check -->|"main"| MainPath["涓讳細璇濊矾寰?]
    MainPath --> ME["灏?systemEvent 娉ㄥ叆涓讳細璇濇椂闂寸嚎"]
    ME --> MW{wakeMode?}
    MW -->|"now"| MN["绔嬪嵆瑙﹀彂涓嬩竴娆″績璺?]
    MW -->|"next-heartbeat"| MH["绛夊緟涓嬩竴娆″績璺冲懆鏈?]
    MN --> MP["涓?Agent 澶勭悊绯荤粺浜嬩欢"]
    MH --> MP
    MP --> MR["缁撴灉鐣欏湪涓昏亰澶╄褰曚腑"]

    Check -->|"isolated"| IsoPath["闅旂浼氳瘽璺緞"]
    IsoPath --> IS["鍒涘缓鐙珛浼氳瘽<br/>cron:{jobId}"]
    IS --> IE["Agent 鎵ц (鐙珛涓婁笅鏂?"]
    IE --> ID{delivery.mode?}

    ID -->|"announce"| DA["閫氳繃 Channel Adapter 鎶曢€?]
    DA --> DAS["鍚屾椂鍚戜富浼氳瘽鍙戦€佹憳瑕?br/>(鍙?wakeMode 鎺у埗)"]
    ID -->|"webhook"| DW["HTTP POST 鍒扮洰鏍?URL"]
    ID -->|"none"| DN["缁撴灉浠呬繚鐣欏湪鍐呴儴"]
```

#### 11.3 Announce 鎶曢€掕瑙?

褰撻殧绂讳换鍔″畬鎴愪笖 `delivery.mode = 'announce'` 鏃讹細

1. **Channel 璺敱**锛氭牴鎹?`delivery.channel` 閫夋嫨瀵瑰簲鐨?Channel Adapter锛團eishu銆丏ingTalk銆乀elegram 绛夛級
2. **鐩爣瑙ｆ瀽**锛歚delivery.to` 鎸囧畾鍏蜂綋鐨勬帴鏀惰€咃紙鐢ㄦ埛 ID銆佺兢缁?ID銆乄ebhook URL 绛夛級
3. **娑堟伅鍒嗗潡**锛氶暱娑堟伅鑷姩鍒嗗潡锛岄€傞厤鍚?IM 骞冲彴鐨勬秷鎭暱搴﹂檺鍒?
4. **鍘婚噸**锛氬鏋滈殧绂讳細璇濊繍琛屾湡闂村凡缁忓悜鍚屼竴鐩爣鍙戦€佽繃娑堟伅锛岃烦杩囨姇閫掗伩鍏嶉噸澶?
5. **蹇冭烦杩囨护**锛氱函蹇冭烦鍝嶅簲锛坄HEARTBEAT_OK`锛変笉鎶曢€?
6. **涓讳細璇濇憳瑕?*锛氬悜涓讳細璇濆彂閫佺畝瑕佹憳瑕侊紝鏃舵満鐢?`wakeMode` 鎺у埗

#### 11.4 閲嶈瘯涓庨敊璇鐞?

**鐬€侀敊璇紙鑷姩閲嶈瘯锛夛細**
- 閫熺巼闄愬埗 (429)
- 缃戠粶閿欒 (timeout, ECONNRESET)
- 鏈嶅姟鍣ㄩ敊璇?(5xx)

**姘镐箙閿欒锛堢珛鍗崇鐢級锛?*
- 璁よ瘉澶辫触锛圓PI Key 鏃犳晥锛?
- 閰嶇疆/楠岃瘉閿欒

**閲嶈瘯绛栫暐锛?*

| 浠诲姟绫诲瀷 | 閲嶈瘯娆℃暟 | 閫€閬跨瓥鐣?| 澶辫触鍚庤涓?|
|---------|---------|---------|-----------|
| 涓€娆℃€?(`at`) | 鏈€澶?3 娆?| 30s -> 1m -> 5m | 绂佺敤鎴栧垹闄?|
| 寰幆 (`cron`/`every`) | 涓嶉檺娆?| 30s -> 1m -> 5m -> 15m -> 60m | 淇濇寔鍚敤锛岄€€閬垮欢闀?|

#### 11.5 瀛樺偍涓庢竻鐞?

| 瀛樺偍椤?| 璺緞 | 娓呯悊绛栫暐 |
|-------|------|---------|
| Job 瀹氫箟 | `~/.openclaw/cron/jobs.json` | 鎵嬪姩鍒犻櫎 |
| 杩愯鍘嗗彶 | `~/.openclaw/cron/runs/{jobId}.jsonl` | `runLog.maxBytes` (2MB) + `runLog.keepLines` (2000) |
| 闅旂浼氳瘽 | OpenClaw sessions | `sessionRetention` (榛樿 24h) |

**涓€娆℃€т换鍔＄敓鍛藉懆鏈燂細** `schedule.kind = at` 鍦ㄦ湭鏄惧紡鎸囧畾鏃剁敱 OpenClaw 璁剧疆
`deleteAfterRun = true`銆備换鍔℃垚鍔熸墽琛屽悗浼氫粠 Job 瀹氫箟涓垹闄わ紝鍥犳涓嶅啀鍑虹幇鍦ㄤ换鍔″垪琛紱
瀵瑰簲杩愯璁板綍浠嶇敱鐙珛鐨勮繍琛屽巻鍙插瓨鍌ㄤ繚鐣欍€傛墽琛屽け璐ョ殑浠诲姟浼氭寜绛栫暐閲嶈瘯锛岄噸璇曡€楀敖鍚庣鐢ㄥ苟淇濈暀锛屼究浜庢帓鏌ャ€?

---

## 瀹屾暣鐢熷懡鍛ㄦ湡锛氱鍒扮娴佺▼

### 鍦烘櫙涓€锛歎I 鍒涘缓 + 椋炰功鎶曢€?

```mermaid
sequenceDiagram
    actor User
    participant UI as TaskForm (React)
    participant Svc as ScheduledTaskService
    participant IPC as IPC Handler (Main)
    participant Cron as CronJobService
    participant GW as OpenClaw Gateway
    participant Feishu as Feishu Plugin

    User->>UI: 濉啓琛ㄥ崟<br/>姣忓ぉ 9:00 / announce / feishu / direct:ou_xxx
    UI->>Svc: createTask(input)
    Svc->>IPC: IPC invoke: scheduledTask:create

    Note over IPC: IM delivery 褰掍竴鍖?
    IPC->>IPC: sessionTarget = 'isolated'
    IPC->>IPC: delivery.to: 'direct:ou_xxx' -> 'ou_xxx'

    IPC->>Cron: addJob(normalizedInput)
    Cron->>GW: cron.add({ ..., delivery: { mode: 'announce', channel: 'feishu', to: 'ou_xxx' } })
    GW-->>Cron: GatewayJob (id, state)
    Cron-->>IPC: ScheduledTask
    IPC-->>Svc: { success: true, task }
    Svc->>UI: dispatch(addTask(task))

    Note over GW: === 姣忓ぉ 9:00 瑙﹀彂 ===
    GW->>GW: 鍒涘缓闅旂浼氳瘽 cron:{jobId}
    GW->>GW: Agent 鎵ц payload
    GW->>Feishu: announce 鎶曢€?br/>normalizeFeishuTarget('ou_xxx')
    Feishu->>Feishu: Feishu API: message.create<br/>receive_id='ou_xxx', type='open_id'

    Note over Cron: === 杞妫€娴?===
    Cron->>GW: cron.list (15s interval)
    GW-->>Cron: 鐘舵€佸凡鍙樻洿
    Cron->>UI: scheduledTask:statusUpdate
    Cron->>GW: cron.runs (limit: 1)
    GW-->>Cron: 鏈€鏂拌繍琛岃褰?
    Cron->>UI: scheduledTask:runUpdate
```

### 鍦烘櫙浜岋細椋炰功娑堟伅鍒涘缓瀹氭椂鎻愰啋

```mermaid
sequenceDiagram
    actor User
    participant FS as 椋炰功 App
    participant IMH as imCoworkHandler
    participant Det as ScheduledTaskDetector
    participant LLM as LLM
    participant CB as createScheduledTask callback
    participant Cron as CronJobService
    participant GW as OpenClaw Gateway

    User->>FS: "鏄庡ぉ涓婂崍9鐐规彁閱掓垜鏌ユ敹閭欢"
    FS->>IMH: processMessage(message)
    IMH->>Det: looksLikeIMScheduledTaskCandidate(text)
    Det-->>IMH: true
    IMH->>Det: detectScheduledTaskRequest(message)
    Det->>LLM: 缁撴瀯鍖栨彁鍙?
    LLM-->>Det: { shouldCreateTask: true, scheduleAt: '2026-03-22T09:00:00+08:00', reminderBody: '鏌ユ敹閭欢', taskName: '鏌ユ敹閭欢鎻愰啋' }
    Det-->>IMH: ParsedIMScheduledTaskRequest

    IMH->>CB: createScheduledTask({ sessionId, message, request })
    Note over CB: 妫€娴?IM 閫氶亾淇℃伅
    CB->>CB: hasChannel = true (feishu + conversationId)
    CB->>CB: sessionTarget = 'isolated'
    CB->>CB: delivery = { mode: 'announce', channel: 'feishu', to: 'ou_xxx' }
    CB->>CB: payload = { kind: 'agentTurn', message: '...' }
    CB->>Cron: addJob(input)
    Cron->>GW: cron.add(...)
    GW-->>Cron: GatewayJob
    Cron-->>CB: ScheduledTask
    CB-->>IMH: { success: true, taskId }

    IMH->>IMH: 璁板綍娑堟伅搴忓垪 (USER/TOOL_USE/TOOL_RESULT/ASSISTANT)
    IMH->>FS: 纭娑堟伅: "濂界殑锛屽凡璁剧疆濂芥彁閱掞紒1澶╁悗锛?9:00锛変細鎻愰啋浣犳煡鏀堕偖浠?
    FS->>User: 鏄剧ず纭娑堟伅

    Note over GW: === 娆℃棩 9:00 瑙﹀彂 ===
    GW->>GW: 鍒涘缓闅旂浼氳瘽 + Agent 鎵ц
    GW->>FS: announce 鎶曢€掓彁閱掓秷鎭?
    FS->>User: "鈴?鎻愰啋锛氭煡鏀堕偖浠?
```

---

## 鎬荤粨

LobsterAI 鐨勫畾鏃朵换鍔＄郴缁熼€氳繃涓夊眰鏋舵瀯瀹炵幇浜嗗畬鏁寸殑鑷姩鍖栨墽琛岃兘鍔涳細

1. **鍓嶇灞傦紙Renderer锛?*锛氭彁渚涚洿瑙傜殑 UI 鐣岄潰鐢ㄤ簬浠诲姟鐨?CRUD 绠＄悊锛岄€氳繃 Redux + 杞瀹炵幇瀹炴椂鐘舵€佹洿鏂?
2. **涓氬姟灞傦紙Main Process锛?*锛氶€氳繃 IPC handler + CronJobService 灏佽涓氬姟閫昏緫锛岃礋璐?IM delivery 鐨勫綊涓€鍖栧鐞嗗拰绫诲瀷鏄犲皠
3. **寮曟搸灞傦紙OpenClaw Gateway锛?*锛氭壙鎷呮墍鏈夎皟搴︺€佹墽琛屻€佹姇閫掔殑鏍稿績宸ヤ綔锛岀‘淇?LobsterAI 涓嶉渶瑕佽嚜琛屽疄鐜版秷鎭姇閫掗€昏緫

**鍏抽敭璁捐鍐崇瓥锛?*

| 鍐崇瓥 | 鐞嗙敱 |
|------|------|
| 绛栫暐妯″紡鍖哄垎浠诲姟鏉ユ簮 | 涓嶅悓鏉ユ簮鐨勯粯璁ゅ弬鏁般€佺粦瀹氬叧绯汇€佸彧璇诲瓧娈靛悇涓嶇浉鍚岋紝绛栫暐妯″紡閬垮厤浜嗗ぇ閲?if-else |
| 鏉ユ簮鎺ㄦ柇鑰岄潪瀛樺偍 | 閫氳繃 sessionKey 鏍煎紡鍙嶆帹鏉ユ簮锛屾棤闇€淇敼 OpenClaw 鐨勬暟鎹ā鍨嬪嵆鍙吋瀹规棫鏁版嵁 |
| 鍓嶇紑鍓ョ鑰岄潪淇敼 OpenClaw | LobsterAI 鐨?`imStore` 闇€瑕佸甫鍓嶇紑鐨?ID 鍋氬唴閮ㄨ矾鐢憋紝浣?OpenClaw 鐨?Feishu 鎻掍欢涓嶈瘑鍒鍓嶇紑锛屽洜姝ゅ湪浼犻€掔粰 OpenClaw 鍓嶅墺绂?|
| 15 绉掕疆璇㈣€岄潪 WebSocket | OpenClaw Gateway 涓嶆毚闇插疄鏃朵簨浠舵祦锛岃疆璇㈡槸鏈€绠€鍗曞彲闈犵殑鐘舵€佸悓姝ユ柟寮?|
| `isolated` + `announce` 浣滀负 IM 鎶曢€掓爣鍑嗘ā寮?| 闅旂浼氳瘽閬垮厤姹℃煋涓昏亰澶╄褰曪紝announce 妯″紡璁?OpenClaw 鍘熺敓澶勭悊娑堟伅鎶曢€掞紝淇濇寔 OpenClaw 椹卞姩鐨勮璁＄悊蹇?|
