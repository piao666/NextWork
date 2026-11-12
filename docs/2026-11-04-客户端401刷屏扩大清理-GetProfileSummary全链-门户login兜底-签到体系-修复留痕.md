# 修复留痕：客户端 401 刷屏扩大清理——GetProfileSummary 全链 / 门户 login 兜底 / 签到·StartupCredit 活动体系

**日期**：2026-11-04
**分支**：fix/8.1-cron-consolidation
**提交**：d5efea969（40 files，+53 / −5525）
**前置**：41b621966（refresh 端点纠偏）、bb899036d（claim credits / quota 预热腿 / HtmlShare baseUrl）
**后端口径**：`/api/user/profile-summary`、门户 `/login`、签到 / StartupCredit 活动服务均不存在——「我们没有这玩意」「签到也删」。

## 为什么删（根因链）

1. **GetProfileSummary**：主进程 handler 用 `getServerApiBaseUrl()` 拼
   `/api/user/profile-summary`。`getServerApiBaseUrl()` 优先读 `newapi_config.apiUrl`，
   登录后被覆盖成 New-API 域名（model-api-test.maas.com.cn）——后端根本没这个路由，
   New-API 侧回 401，于是**每次启动、每次开账户菜单、每次配额变化/窗口聚焦必刷一条
   profile-summary 401**。这正是两台测试机（Mac 11-03、Windows 11-04）报障日志里的
   401 源头之一，也是「businessApiMeltdown 熔断器只认 404、401 永不熔断导致刷屏」
   判据的活证据。后端定案：接口不存在 → 整链删除，不是改 URL。
2. **门户 login 兜底**：`loginUrl || getServerApiBaseUrl()/login` 的兜底分支，
   后端没有这个页面；且 renderer 的 `fetchLoginUrl` 只信 overmind 下发地址、
   取不到时明确抛错，`loginUrl` 恒非空——兜底本就不可达，删掉走 fallback 深链。
3. **签到 / StartupCredit**：数据源走 `resolveActivityServerBaseUrl`（另一套域名），
   不在 401 链路里，但后端确认没有这套活动服务，UI 永远拿不到数据——全家删除。

## 删了什么（全链清单）

### GetProfileSummary 链
- `src/shared/auth/constants.ts`：`AuthIpcChannel.GetProfileSummary` 常量
- `src/main/main.ts`：IPC handler（含「误用 getServerApiBaseUrl()」定案注释）
- `src/main/preload.ts`：`getProfileSummary` 暴露
- `src/renderer/types/electron.d.ts`：声明 + CreditItem / CreditsResetCampaignStatusData /
  FreeCreditsRewardData / CampaignPresentationData / CreditsResetEntitlementData 类型块
- `src/renderer/store/slices/authSlice.ts`：ProfileSummary / CreditsResetCampaignStatus /
  CreditsResetEntitlement / FreeCreditsReward / CampaignPresentation / CreditItem 六个
  接口 + `state.profileSummary` 字段（5 处清空点）+ `setProfileSummary` reducer
- `src/renderer/services/auth.ts`：`fetchProfileSummary` 方法 + 7 处调用
  （quotaChanged / 窗口聚焦 / SMS 恢复 / exchange / refreshAuthState / checkQuota /
  UserMenu 挂载）
- `src/renderer/App.tsx`：authUser 变化时的拉取
- `src/renderer/components/LoginButton.tsx`：账户菜单积分区整块
  （CreditItemRow / 积分展开 / creditsTrailingContent / AccountPlanAction 套餐展示 /
  refreshProfileSummary 及 loading 态）；积分数据源没了，套餐展示（读 creditItems）
  连带成死代码
- `src/renderer/components/accountMenuState.ts`：getAccountPlanPresentation /
  getAccountPlanAnalyticsContext / getFinalRewards 及 AccountPlanAnalyticsTier 整套
  套餐层级派生（只留手机号掩码 + getAccountMenuDisplayName，EnterpriseAccountMenu 在用）

### 签到 / StartupCredit 体系（24 个文件）
- `src/main/ipcHandlers/activity/`（handlers + index + 测试）、`main.ts` 注册调用
- `src/main/libs/activity/`（activityClient + activityDevelopmentConfig + 测试）
- `src/shared/activity/constants.ts`
- `src/main/preload.ts` activity 命名空间、`electron.d.ts` activity 类型块
- `src/renderer/components/` 14 个组件/状态文件（DailyCheckInActivity / StartupCreditCampaign /
  CreditsFinalRewardModal / dailyCheckIn* / startupCreditCampaign* / useDailyCheckInActivity）
- `src/renderer/components/cowork/CoworkView.tsx` 顶栏「用户回馈活动」入口
- 3 个活动资产（startup-credit-action.png / startup-credit-poster.png /
  startup-credit-entry-gift.svg）
- `i18n.ts` 中英文两区 36 键死文案（dailyCheckIn* / startupCredit*）
- `index.css` 孤儿动画（.startup-credit-entry-gift + keyframes + reduced-motion 条目）

### 登录兜底
- `src/main/main.ts`：`const baseUrl = loginUrl;`（删 `|| ${getServerApiBaseUrl()}/login`）

## 验证

- `npm run compile:electron`（electron-tsconfig，覆盖 main / preload / shared）零报错
- `npx tsc --noEmit`（renderer 侧）零报错
- `npx vitest run accountMenuState / auth / enterpriseAccount-selectors` 3 文件 27 用例全绿
- 全仓 grep 复扫：dailyCheckIn / startupCredit / profileSummary / shared/activity /
  ipcHandlers/activity 仅剩删除注释，零活引用

## 本轮没有覆盖

- **GetQuota IPC 保留**：走 `getAppBackendBaseUrl()` 的正确形态，是「状态门」供数源
  （quota subscriptionStatus / mediaGenerationEntitled 等），不属于 401 链路。
- **LoginButton 其余 i18n key**（authCreditsRemaining / authZeroCredits / authExpiresAt
  等）：key 尚有共用消费者，未逐键裁决；i18nService 对缺失 key 返回 key 本身，无功能
  影响。后续清死文案时再收。
- **businessApiMeltdown 401 盲区**（熔断器只认 404）：401 大户（profile-summary /
  claim / quota 预热腿）已随本批与 bb899036d 删除，剩余 401 源头若再出现按
  `dws-presence` 同款思路单独立案。
- 引擎侧（openclaw）无对应改动——本批纯客户端。

## 别改回去

- **不要再给「积分」「套餐」「签到」加回 UI**：数据源（profile-summary / 活动服务）
  后端都不存在，任何恢复都会把 401 刷屏带回来。
- **登录必须只信 overmind 下发的 loginUrl**：不要恢复 `getServerApiBaseUrl()/login`
  兜底——那是打 New-API 域名的暗坑。
- `accountMenuState.ts` 只剩手机号掩码族函数，EnterpriseAccountMenu 在用
  `getAccountMenuDisplayName`——删它之前先看那个消费方。

## 踩坑记录（多会话共用工作区）

- `git rm` 后再 `git add <path>` 会因 pathspec 不匹配报 fatal——分两步：删除文件由
  git rm 入 index，修改文件单独 add。
- 共享文件（main.ts）混入另一会话两行注释改动：提交前临时摘除 → commit → 恢复，
  避免别人的 intent-routing 改动混进本提交。
- `git push`（无参数）在本仓库会打到 gitlab 的 **nextclaw-electron-web** remote 并
  报 behind；显式 `git push origin HEAD:fix/8.1-cron-consolidation` 才推到正确的
  **nextclaw-electron** 仓库。
