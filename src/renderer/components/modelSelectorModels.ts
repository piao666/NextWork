import { ProviderName } from '@shared/providers';

import type { Model } from '../store/slices/modelSlice';

export const SERVER_MODEL_CATEGORIES = ['顶级模型', '主力模型', '极速模型'] as const;
export type ServerModelCategory = typeof SERVER_MODEL_CATEGORIES[number];

/**
 * 手选专用（manual-only）模型：自部署模型，服务端目录不下发（/modellist 里没有它），
 * auto 的一切自动选择也已被主进程闸门挡住（coworkAutoFailover.ts 的
 * AUTO_FAILOVER_MANUAL_ONLY_MODELS，2026-11-09 用户口径「不要进入 auto 模型了，
 * 要使用的话让用户手动选」）。本列表与主进程那份清单同源：新增/删除时两处同步。
 *
 * 2026-11-16：渲染层补「非 auto（手选）模式下可见」——此前主进程只做了
 * 「auto 不选它」，渲染层列表来自服务端下发，用户想手动选也看不到入口，
 * 只能靠分身配置/会话 override 钉死（HR 会话 13b2fd26 的现场）。列表项
 * 追加在服务端分组末尾、独立小节，auto 模式下不显示（用户拍板口径）。
 */
export const MANUAL_ONLY_MODELS: Model[] = [
  {
    id: 'xjyh-ds-flash',
    name: 'xjyh-ds-flash',
    provider: 'NextWork',
    providerKey: ProviderName.LobsteraiServer,
    isServerModel: true,
    description: '自部署模型，容量有限，不参与 Auto 自动选择',
  },
];

/**
 * 服务端清单并上手选专用模型。服务端已下发同 id 的条目时以服务端那条为准、
 * 不再追加静态条目（2026-12-02 会话 cf85302b 报障）：服务端后来开始下发
 * xjyh-ds-flash（带 iconUrl / 倍率 / 分组），静态条目若照样追加，redux 里就有
 * 两条同 id 的服务端模型 —— 选择器两处都打勾，消息底部按裸 id 解析撞上歧义
 * 返回 null，图标回落成通用立方体。
 */
export function mergeManualOnlyModels(serverModels: Model[]): Model[] {
  const deliveredIds = new Set(serverModels.map(model => model.id));
  return [
    ...serverModels,
    ...MANUAL_ONLY_MODELS.filter(model => !deliveredIds.has(model.id)),
  ];
}

export function getServerModelCategory(model: Model): ServerModelCategory | null {
  if (model.group === '3') return '顶级模型';
  if (model.group === '2') return '主力模型';
  if (model.group === '1') return '极速模型';
  return null;
}

export function getModelSelectorModels(availableModels: Model[]) {
  const serverModels = availableModels.filter(
    model => model.isServerModel && !model.hideInUI && (model.modelType == null || model.modelType === 1),
  );
  const userModels = availableModels.filter(model => !model.isServerModel);
  const serverModelsByCategory: Record<ServerModelCategory, Model[]> = {
    '顶级模型': [],
    '主力模型': [],
    '极速模型': [],
  };

  serverModels.forEach(model => {
    const category = getServerModelCategory(model);
    if (category) serverModelsByCategory[category].push(model);
  });

  SERVER_MODEL_CATEGORIES.forEach(category => {
    serverModelsByCategory[category].sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
  });

  const orderedServerModels = SERVER_MODEL_CATEGORIES.flatMap(category => serverModelsByCategory[category]);
  // 「自部署模型」小节只列服务端分组里还没出现的手选专用模型，避免同一模型列两遍。
  const categorizedIds = new Set(orderedServerModels.map(model => model.id));
  const manualOnlyModels = MANUAL_ONLY_MODELS.filter(model => !categorizedIds.has(model.id));
  const isRestricted = (model: Model) => (
    model.accessible === false && model.providerKey !== ProviderName.LobsteraiServer
  );
  const orderedUserModels = [
    ...userModels.filter(model => !isRestricted(model)),
    ...userModels.filter(isRestricted),
  ];

  return {
    serverModels,
    userModels,
    serverModelsByCategory,
    manualOnlyModels,
    orderedModels: serverModels.length > 0
      ? [...orderedServerModels, ...orderedUserModels]
      : [
        ...availableModels.filter(model => !isRestricted(model)),
        ...availableModels.filter(isRestricted),
      ],
  };
}
