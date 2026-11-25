import { type AnyAction,combineReducers, configureStore } from '@reduxjs/toolkit';

import enterpriseAccountReducer from '../features/enterpriseAccount/enterpriseAccountSlice';
import { libraryArtifactListener } from './libraryArtifactListener';
import agentReducer from './slices/agentSlice';
import artifactReducer from './slices/artifactSlice';
import asrQuotaReducer from './slices/asrQuotaSlice';
import authReducer from './slices/authSlice';
import coworkReducer from './slices/coworkSlice';
import imageEditorReducer from './slices/imageEditorSlice';
import imReducer from './slices/imSlice';
import kitReducer from './slices/kitSlice';
import loginReducer from './slices/loginSlice';
import mcpReducer from './slices/mcpSlice';
import modelReducer from './slices/modelSlice';
import quickActionReducer from './slices/quickActionSlice';
import scheduledTaskReducer from './slices/scheduledTaskSlice';
import skillReducer from './slices/skillSlice';

const appReducer = combineReducers({
  model: modelReducer,
  cowork: coworkReducer,
  skill: skillReducer,
  mcp: mcpReducer,
  im: imReducer,
  imageEditor: imageEditorReducer,
  quickAction: quickActionReducer,
  scheduledTask: scheduledTaskReducer,
  agent: agentReducer,
  asrQuota: asrQuotaReducer,
  auth: authReducer,
  enterpriseAccount: enterpriseAccountReducer,
  artifact: artifactReducer,
  kit: kitReducer,
  login: loginReducer,
});

/** 账号切换时用来重建初始状态的哨兵 action（不派发，只喂给 appReducer(undefined, …)）。 */
const AccountScopeReset = 'accountScope/reset';

/**
 * 账号切换时集中清空上一个账号的数据。
 *
 * 主进程的读侧已经按 owner_account_key 过滤了（会话、数字员工、MCP、定时任务…），
 * 但渲染层这些 slice 是常驻内存的：登出或换账号后、新账号的数据还没拉回来之前，
 * 界面显示的是上一个账号的会话标题、数字员工、定时任务与运行历史 —— 这就是"数据
 * 没隔离"最直观的观感来源。逐处清（每个 slice 加一个 reset、每个组件补一次依赖
 * 重拉）漏一处就漏一处，所以闸设在根 reducer：`auth.accountGeneration` 一变就把
 * 账号数据整体打回初始值，随后由各组件的重拉 effect 填上新账号的数据。
 *
 * 刻意保留的 slice：auth / login（登录流程自己维护），model / quickAction / skill /
 * kit / im（模型清单、快捷指令、技能目录、能力包、渠道配置都是设备级共享 —— 用户
 * 给测试的口径就是"技能插件装在本地、不按账号区分"，清掉只会让界面闪一下空白）。
 */
const rootReducer = (
  state: ReturnType<typeof appReducer> | undefined,
  action: AnyAction,
): ReturnType<typeof appReducer> => {
  const previousGeneration = state?.auth.accountGeneration;
  const nextState = appReducer(state, action);
  if (previousGeneration === undefined || nextState.auth.accountGeneration === previousGeneration) {
    return nextState;
  }
  const pristine = appReducer(undefined, { type: AccountScopeReset });
  return {
    ...pristine,
    auth: nextState.auth,
    login: nextState.login,
    model: nextState.model,
    quickAction: nextState.quickAction,
    skill: nextState.skill,
    kit: nextState.kit,
    im: nextState.im,
  };
};

export const store = configureStore({
  reducer: rootReducer,
  middleware: getDefaultMiddleware => (
    getDefaultMiddleware().prepend(libraryArtifactListener.middleware)
  ),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch; 
