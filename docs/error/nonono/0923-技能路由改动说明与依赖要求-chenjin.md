# 技能路由段：改动说明与「禁止删除」要求

- **提交人**：caoxuyang
- **日期**：2026-09-23
- **对象**：陈京
- **结论先行**：`8.1-merge-initial` 合并 `8.1-merge-initial-style` 时，你在 `977eecd5e` 里删掉/替换掉的**在线技能路由整链（27 处）已全部恢复**。这是 auto 模式意图分类器改造的组成部分，**是我们的模块，后续请不要再单方删除或替换**。需要调整请先在群里对齐。

---

## 一、这次恢复的范围（合并 `feature/8.1-merge-initial-style` → `feature/8.1-merge-initial`）

git 只报了 1 个冲突（`openclawRuntimeAdapter.ts` 的技能路由段），但你的删除有 **27 处被静默采纳**——因为「文件在 base 有、你删、我没改」git 判为单方删除，一个字都不提示。我逐处核对后全部恢复。

### 1.1 整文件恢复（4 个）

| 文件 | 说明 |
|---|---|
| `src/main/libs/agentEngine/turnSkillRouter.ts` | 两阶段路由实现（shortlist → route） |
| `src/main/libs/agentEngine/turnSkillRouter.test.ts` | 同上测试 |
| `src/shared/skillRouting.ts` | 被你删掉的 5 行（共享类型/常量） |
| `src/scheduledTask/enginePrompt.ts` + `.test.ts` | 你删的整文件，当前**无任何引用**，按「删的都加回」原则恢复 |

### 1.2 四段传递链恢复（渲染层 → preload → main → adapter → runTurn）

`allowAutomaticSkillRouting` 是一条**完整链路**，任何一段断了都恒为假、路由永远不生效。已恢复：

| # | 文件 | 恢复内容 |
|---|---|---|
| 1 | `src/main/main.ts` | `getEnabledSkillIndex: () => getSkillManager()...` 注入；`startSession`/`continueSession` 的类型字段 + 传参（共 5 处） |
| 2 | `src/main/libs/agentEngine/types.ts` | `RunTurnOptions.allowAutomaticSkillRouting` ×2 |
| 3 | `src/main/preload.ts` | 两个 IPC 签名各 1 处 |
| 4 | `src/renderer/types/cowork.ts` | 同上 ×2 |
| 5 | `src/renderer/types/electron.d.ts` | 同上 ×2 |
| 6 | `src/renderer/services/cowork.ts` | 透传 ×1 |
| 7 | `src/shared/cowork/steer.ts` | 排队跟进的 steer 类型 ×1 |
| 8 | `src/main/libs/agentEngine/openclawRuntimeAdapter.ts` | `startSession`/`continueSession` → `runTurn` 的**末段传参** ×2（你删的是这一段，前面 7 项恢复了也白搭） |
| 9 | `src/renderer/services/coworkQueuedFollowUpCoordinator.ts` | 排队跟进透传 ×1 |

### 1.3 判定函数：你替换掉的那个（重点）

**这不是删除，是替换**——`src/renderer/services/coworkCapabilitySelection.ts` 里，你把

```ts
export const shouldAllowAutomaticSkillRouting = (
  agentId: string, runtimeSkillIds: string[], kitIds: string[], isPlanMode: boolean,
): boolean => (
  agentId === AgentId.Main && !isPlanMode
  && runtimeSkillIds.length === 0 && kitIds.length === 0
);
```

换成了 `shouldUseSkillCatalogDiscovery`（无视 `agentId`，且 `isPlanMode` 返回 `true`）。

已恢复为 `shouldAllowAutomaticSkillRouting`，并同步回全部调用点：

| 文件 | 恢复内容 |
|---|---|
| `coworkCapabilitySelection.ts` | 函数定义 + `AgentId` 的 import |
| `CoworkView.tsx` | import、`const allowAutomaticSkillRouting = ...`、`directEligible = !allowAutomaticSkillRouting && ...`、`startSession` 与 `continueSession` 两处传参（共 5 处） |
| `CoworkPromptInput.tsx` | import + 排队跟进传参（共 2 处） |
| `coworkCapabilitySelection.test.ts` | import + `describe('shouldAllowAutomaticSkillRouting')` 块 |

`shouldUseSkillCatalogDiscovery` 的**定义与它的测试我保留着没删**（避免打断你侧的引用），但它已不在运行链路上。

---

## 二、为什么必须保留

1. **它是 auto 模式意图分类器改造（Phase 1）的组成部分**，不是可独立丢弃的优化。撤掉它，下面第 2 条的正确性保证也一并消失。
2. **`automaticSkillRoutingAllowed` 只算一次**：原先「前置门」与「终门」各算一遍，两处判据一旦漂移就会出现「门开了却没路由」的暗坑。前移后这个门只在 turn 起始处算一次，**单一事实源**。
3. **`skillRoutePromise` 并发**：路由的 promise 在 turn 起始处创建、在原位置 await，与分类器 race、model sync、gateway warm-up 并发。分类器超时回 `null` 是常态，串行时最坏路径 = 分类器耗时 + 路由耗时；并发后只取较大者，**不叠加**。
4. 我们改的是「这段代码在哪跑、什么时候跑」，`turnSkillRouter.ts` 的判定算法**一行没动**。

---

## 三、请不要再单方删除

1. **`skillCatalog` 与在线路由是两套并行方案**。要推进 catalog 替代在线路由，请先对齐它如何与 `skillRoutePromise` 共存或替换——**单方删除会直接打断我们的编译与关键路径**（这次合并就是实例：27 处静默丢失，`tsc` 12 个报错）。
2. **Phase 2/3 计划**：分类器一次调用同时回答「哪个模型档」与「哪个技能」（`ClassifyDirectOptions` 加 `skillIndex`、输出加 `skillId`）。这一步天然要动技能路由模块，届时需要你配合设计；原设计里「写入必须留在 `automaticSkillRoutingAllowed` 内」的前提，在门被删除后已不成立。
3. **跨模块的改动请分提交**。`4a77aaa6a` 里混进了路由前移（本职）、watchdog 10s→20s、MCP 预热等无关改动；你的 `977eecd5e` 里混进了 skillCatalog（本职）与整条路由链的删除。归属不清是这次静默丢失的直接原因。

---

## 四、我们持续依赖的接口契约

```ts
// OpenClawRuntimeAdapterOptions
getEnabledSkillIndex?: () => readonly TurnSkillIndexEntry[];
getSkillRouterPort?: () => number | null;      // 缺省回落 getOpenClawTokenProxyPort()
routeTurnSkill?: (options: RouteTurnSkillOptions) => Promise<string | null>;
shortlistTurnSkills?: (options: ShortlistTurnSkillsOptions) => Promise<TurnSkillIndexEntry[]>;

// RunTurnOptions
allowAutomaticSkillRouting?: boolean;
```

**两条路由语义契约**（与 `turnSkillIds` 的写法绑定，不能随手改）：

- 无技能信息 → **省略** `skillFilter`
- 显式 `[]` → `skillFilter: []`

---

## 五、需要你确认的 1 项

`coworkCapabilitySelection.ts` 的 `resolveCoworkRuntimeSkillFilter`，你把主 Agent 无技能时的返回从

```ts
return agentId === AgentId.Main ? [] : undefined;   // 改前
return undefined;                                    // 改后（当前）
```

**这一处我没有动**（它是「改」不是「删」，且改后 `tsc` 正常）。但它改变了第 4 节的第二条语义契约（显式 `[]` 变成了「省略」）。

请你确认这是有意为之还是合并副作用。**如果是有意的，请说明理由并同步给我**，我们这边要据此调整 `skillFilter` 的写入逻辑。

---

## 六、核验命令

```bash
# 我们在路由段做了什么
git show 4a77aaa6a -- src/main/libs/agentEngine/openclawRuntimeAdapter.ts | \
  grep -E "^[+-].*(automaticSkillRoutingAllowed|skillRoutePromise|enabledSkillIndex|shortlistTurnSkills)"

# 那次删除的范围
git show 977eecd5e --stat

# 本次合并已恢复的链路（应全部有输出）
git grep -n "allowAutomaticSkillRouting" -- src/ | wc -l
git grep -n "shouldAllowAutomaticSkillRouting" -- src/
```

**类型检查**（主进程与渲染层是两套配置，都要过）：

```bash
npx tsc --project electron-tsconfig.json     # 主进程
npx tsc --noEmit -p tsconfig.json            # 渲染层
```

当前两者均 `exit 0`。