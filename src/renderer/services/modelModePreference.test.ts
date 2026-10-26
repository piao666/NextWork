import { afterEach, expect, test, vi } from 'vitest';

import { buildHomeModelContext } from '../components/cowork/agentModelSelection';
import type { Model } from '../store/slices/modelSlice';
import {
  forgetSessionModelMode,
  HOME_CONTEXT_KEY,
  isManualModelSelectionForSession,
  readRecentManualModel,
  readSessionManualModel,
  readSessionModelMode,
  rememberRecentManualModel,
  rememberSessionManualModel,
  resolveHomeContextManualMode,
  resolveManualModelMode,
  writeSessionModelMode,
} from './modelModePreference';

/**
 * 2026-10-26 之二 / 之三：新建对话上下文的模型档位，用户逐条钉死的**四条口径**。
 *
 * ① 主 agent 的新建对话 = auto（它的 `model` 是 auto 的意图分类基线，不是用户的选择）；
 * ② 已有对话维持既有判定（override 为空仍是 auto —— 09-29 之四那次「历史对话集体跟着
 *    agent 默认模型漂」的报障不能重现）；
 * ③ 数字员工**配置了模型**（`agents.model` 非空且能解析）→ 显示并执行该模型；
 * ④ 数字员工**没有 model**（空 / 解析不出来）→ auto，且用户关掉 auto 时回显"我最近一次
 *    手选的模型（跨对话）"。
 *
 * ⚠️ ③④ 的判据当天晚上改过一次：曾用「`agents.model` 等于 auto 基线就算没设置过」，被真机
 * 证伪 —— 服务端清单里唯一 `isDefaultText=1` 的 `qwen3.6-flash` 同时又是新建/预设员工被
 * **自动填**的默认模型，于是数字员工设置页明明白白写着这个模型、进新对话却显示 auto
 * （用户原话：「我当前不是数字员工么？我的模型默认是3.6qwen，为我开始对话，这块是auto？」）。
 * 现在只认"字段非空 + 能解析"，渲染层显示的值与设置页恒等；代价是所有配了模型的员工新对话
 * 都按手选走、不再走 auto 的复杂度升降档。理由与取证见 modelModePreference.ts 文件头
 * 2026-10-26 之三。
 *
 * ⚠️ 当晚再补「之四」：`agents.model` 的语义改成"**这个员工最后一次的档位**"（空 = auto），
 * 由写回侧维护 —— 切模型就写、拨到 auto 就清空、**主 agent 一律不写**。判据本身
 * （本文件测的这些）一个字没改，之三那个代价却没了：auto 与手选两态都能表达。
 * 写回侧是 CoworkPromptInput 里的 persistAgentModelChoice / clearAgentModelChoice
 * （组件内联函数，不在这份单测里）。
 *
 * 另钉一条易错处：显示态（resolveHomeContextManualMode / resolveManualModelMode）与
 * 提交态（isManualModelSelectionForSession）必须同源，否则界面显示模型名、主进程按 auto
 * 把它交给复杂度路由换档。
 */

const BASELINE_MODEL = 'lobsterai-server/qwen3.6-flash';
const PICKED_MODEL = 'lobsterai-server/kimi-k2.5';

/** 清单里两个可访问的服务端文本模型：第一个是 isDefault（= auto 基线）。 */
const AVAILABLE_MODELS = [
  { id: 'qwen3.6-flash', providerKey: 'lobsterai-server', isServerModel: true, isDefault: true, modelType: 1, accessible: true },
  { id: 'kimi-k2.5', providerKey: 'lobsterai-server', isServerModel: true, isDefault: false, modelType: 1, accessible: true },
] as unknown as Model[];

const createStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string): string | null => map.get(key) ?? null,
    setItem: (key: string, value: string): void => { map.set(key, value); },
    removeItem: (key: string): void => { map.delete(key); },
    clear: (): void => { map.clear(); },
    key: (index: number): string | null => [...map.keys()][index] ?? null,
    get length(): number { return map.size; },
  };
};

const stubWindow = (): void => {
  vi.stubGlobal('window', { localStorage: createStorage() });
};

/** 非主 agent、配了模型的员工（口径 ③ 的那一档）。 */
const pickedAgentContext = () => buildHomeModelContext({
  agentId: 'agent-writer',
  agentIsDefault: false,
  agentModel: PICKED_MODEL,
  availableModels: AVAILABLE_MODELS,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('口径③：员工配置了模型 → 判手选，显示并按它执行', () => {
  stubWindow();

  const homeContext = pickedAgentContext();
  // 显示态（胶囊）：判手选 → 显示该员工的模型名而不是 "auto"。
  expect(resolveHomeContextManualMode(homeContext)).toBe(true);
  expect(resolveManualModelMode({ agentDefaultModel: PICKED_MODEL, homeContext })).toBe(true);
  // 提交态：同源，否则主进程按 auto 走复杂度路由把员工点名的模型换掉。
  expect(isManualModelSelectionForSession(undefined, undefined, homeContext)).toBe(true);
});

test('口径①：主 agent 的新建对话恒 auto（哪怕它的 model 偏离基线）', () => {
  stubWindow();

  const homeContext = buildHomeModelContext({
    agentId: 'main',
    agentIsDefault: true,
    agentModel: PICKED_MODEL,
    availableModels: AVAILABLE_MODELS,
  });
  expect(resolveHomeContextManualMode(homeContext)).toBe(false);
  expect(isManualModelSelectionForSession(undefined, undefined, homeContext)).toBe(false);

  // isDefault 标记（而不是 id 字面量）也认：预设主 agent 的 id 可能不是 'main'。
  expect(resolveHomeContextManualMode(buildHomeModelContext({
    agentId: 'agent-primary',
    agentIsDefault: true,
    agentModel: PICKED_MODEL,
    availableModels: AVAILABLE_MODELS,
  }))).toBe(false);
});

test('口径③：员工的 model 恰好等于平台默认模型时，仍显示它自己的模型（1026 之三）', () => {
  stubWindow();

  // 真机现场：服务端清单里唯一 isDefaultText=1 的就是 qwen3.6-flash，而它又是新建员工的
  // 自动填充值 —— 数字员工设置页写着「默认模型 qwen3.6-flash」，进新对话必须也显示它，
  // 不能因为"等于基线"被判成没设置过而显示 auto。
  const homeContext = buildHomeModelContext({
    agentId: 'agent-writer',
    agentIsDefault: false,
    agentModel: BASELINE_MODEL,
    availableModels: AVAILABLE_MODELS,
  });
  expect(resolveHomeContextManualMode(homeContext)).toBe(true);
  expect(isManualModelSelectionForSession(undefined, undefined, homeContext)).toBe(true);
});

test('口径④：员工压根没有 model（字段为空）→ auto', () => {
  stubWindow();

  const homeContext = buildHomeModelContext({
    agentId: 'agent-writer',
    agentModel: '',
    availableModels: AVAILABLE_MODELS,
  });
  expect(resolveHomeContextManualMode(homeContext)).toBe(false);
  expect(isManualModelSelectionForSession(undefined, undefined, homeContext)).toBe(false);
});

test('之四：`agents.model` 是档位记忆 —— 切模型写回、拨 auto 清空，两态都能表达', () => {
  stubWindow();

  const forAgent = (agentModel: string) => buildHomeModelContext({
    agentId: 'agent-writer',
    agentIsDefault: false,
    agentModel,
    availableModels: AVAILABLE_MODELS,
  });

  // 用户在别处切了模型 → 写回侧把 agents.model 写成它 → 点这个员工进新对话就是手选。
  expect(resolveHomeContextManualMode(forAgent(PICKED_MODEL))).toBe(true);
  // 用户拨到 auto → 写回侧清空 agents.model → 这个员工回到 auto（复杂度升降档回来了）。
  expect(resolveHomeContextManualMode(forAgent(''))).toBe(false);
  // 再切回模型 → 又是手选。往返不丢状态。
  expect(resolveHomeContextManualMode(forAgent(PICKED_MODEL))).toBe(true);

  // 主 agent 不参与这条记账：它的 model 被 failover 改成什么，新建对话都还是 auto。
  expect(resolveHomeContextManualMode(buildHomeModelContext({
    agentId: 'main',
    agentIsDefault: true,
    agentModel: PICKED_MODEL,
    availableModels: AVAILABLE_MODELS,
  }))).toBe(false);
});

test('员工 model 写成非限定 id 也照判手选（能解析就行，不再和基线比）', () => {
  stubWindow();

  expect(resolveHomeContextManualMode(buildHomeModelContext({
    agentId: 'agent-writer',
    agentModel: 'qwen3.6-flash',
    availableModels: AVAILABLE_MODELS,
  }))).toBe(true);
});

test('模型清单为空（未登录）时解析不出来 → auto，交给 auto 自愈链修基线', () => {
  stubWindow();

  expect(resolveHomeContextManualMode(buildHomeModelContext({
    agentId: 'agent-writer',
    agentModel: PICKED_MODEL,
    availableModels: [],
  }))).toBe(false);
});

test('员工模型解析不出来（上游下架）时按 auto，交给 auto 自愈链修基线', () => {
  stubWindow();

  expect(resolveHomeContextManualMode(buildHomeModelContext({
    agentId: 'agent-writer',
    agentModel: 'lobsterai-server/retired',
    availableModels: AVAILABLE_MODELS,
  }))).toBe(false);
});

test('用户在这个新建对话里拨过开关时，记录压过员工模型（两个方向都算）', () => {
  stubWindow();

  const homeContext = pickedAgentContext();
  writeSessionModelMode(HOME_CONTEXT_KEY, 'auto');
  expect(resolveHomeContextManualMode(homeContext)).toBe(false);

  writeSessionModelMode(HOME_CONTEXT_KEY, 'manual');
  // 手选记录直接采信：哪怕员工没模型、模型解析不出来，也是手选态。
  expect(resolveHomeContextManualMode(buildHomeModelContext({ availableModels: [] }))).toBe(true);
});

test('口径②：已有会话不按员工模型判 —— override 为空仍是 auto', () => {
  stubWindow();

  expect(resolveManualModelMode({
    sessionId: 'session-1',
    sessionModelOverride: '',
    agentDefaultModel: PICKED_MODEL,
    homeContext: pickedAgentContext(),
  })).toBe(false);
  expect(isManualModelSelectionForSession('session-1', '')).toBe(false);
});

test('口径④的回显：关掉 auto 时用"最近一次手选的模型"（跨对话存档）', () => {
  stubWindow();

  // 用户在别处点过一次模型 → 写下这枚 app 级存档。
  expect(readRecentManualModel()).toBe(null);
  rememberRecentManualModel(PICKED_MODEL);
  expect(readRecentManualModel()).toBe(PICKED_MODEL);
  // 空引用不写（避免把空串当成"选过"）。
  rememberRecentManualModel('');
  expect(readRecentManualModel()).toBe(PICKED_MODEL);

  // 这个新对话自己没有存档时，回显就该取它（CoworkPromptInput 的 home 分支：
  // home 存档 → recent → 当前显示模型）。
  expect(readSessionManualModel(HOME_CONTEXT_KEY)).toBe(null);
  expect(readRecentManualModel()).toBe(PICKED_MODEL);
});

test('home 存档优先于跨对话的"最近一次"（刚在这个新对话里选过就听它）', () => {
  stubWindow();

  rememberRecentManualModel(PICKED_MODEL);
  rememberSessionManualModel(HOME_CONTEXT_KEY, BASELINE_MODEL);
  expect(readSessionManualModel(HOME_CONTEXT_KEY)).toBe(BASELINE_MODEL);
  expect(readRecentManualModel()).toBe(PICKED_MODEL);
});

test('换员工时清掉新建上下文的两份存档，判定回落到新员工的模型', () => {
  stubWindow();

  writeSessionModelMode(HOME_CONTEXT_KEY, 'auto');
  rememberSessionManualModel(HOME_CONTEXT_KEY, PICKED_MODEL);
  expect(readSessionModelMode(HOME_CONTEXT_KEY)).toBe('auto');

  forgetSessionModelMode(HOME_CONTEXT_KEY);
  expect(readSessionModelMode(HOME_CONTEXT_KEY)).toBe(null);
  // 两枚键的口径必须一致：模式记录清了、手选存档还留着的话，新员工会继承上一个
  // 上下文选的模型。
  expect(readSessionManualModel(HOME_CONTEXT_KEY)).toBe(null);
  // 跨对话那份**不**跟着清 —— 它是"我"的，不是某个上下文的。
  expect(readRecentManualModel()).toBe(null);

  expect(resolveHomeContextManualMode(pickedAgentContext())).toBe(true);
});