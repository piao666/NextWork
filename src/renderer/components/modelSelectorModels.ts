import { ProviderName } from '@shared/providers';

import type { Model } from '../store/slices/modelSlice';

export const SERVER_MODEL_CATEGORIES = ['顶级模型', '主力模型', '极速模型'] as const;
export type ServerModelCategory = typeof SERVER_MODEL_CATEGORIES[number];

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
    orderedModels: serverModels.length > 0
      ? [...orderedServerModels, ...orderedUserModels]
      : [
        ...availableModels.filter(model => !isRestricted(model)),
        ...availableModels.filter(isRestricted),
      ],
  };
}
