import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { canonicalizeMediaModelId, GPT_IMAGE_2_MODEL_ID, mediaModelDisplayName } from '@shared/mediaModelAliases';
import { ProviderName } from '@shared/providers';
import Lottie from 'lottie-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { getProviderIcon, ProviderIconId } from '../../providers/uiRegistry';
import { apiGet } from '../../services/apiClient';
import { authService } from '../../services/auth';
import { getModelChannelsUrl } from '../../services/endpoints';
import { i18nService } from '../../services/i18n';
import { localStore } from '../../services/store';
import { RootState } from '../../store';
import { setMediaModels, setMediaSelection } from '../../store/slices/coworkSlice';
import type { MediaGenerationMode, MediaGenerationSelection, MediaModel } from '../../types/mediaGeneration';
import mediaGenAnimation from '../icons/MediaGenIcon.json';
import { resolveSplitMediaPickerState } from './mediaModelPickerInteraction';

interface SavedMediaSelection {
  image?: { modelId: string; modelName: string };
  video?: { modelId: string; modelName: string };
}

type MediaSelectionEntry = { modelId: string; modelName: string };

/** 服务端模型列表里的默认图模型：先认 isDefaultImage 标记，再退回 qwen 兜底链。 */
const findServerDefaultImageModel = (imageModels: MediaModel[]): MediaModel | undefined =>
  imageModels.find(m => m.isDefaultImage)
  || imageModels.find(m => {
    const id = m.modelId.toLowerCase();
    return id === 'qwen2.0' || id === 'qwen-2.0';
  })
  || imageModels.find(m => m.modelId.toLowerCase().includes('qwen'));

/** 服务端模型列表里的默认视频模型：只认 isDefaultVideo 标记，不猜。 */
const findServerDefaultVideoModel = (videoModels: MediaModel[]): MediaModel | undefined =>
  videoModels.find(m => m.isDefaultVideo);

const toSelectionEntry = (model?: MediaModel): MediaSelectionEntry | undefined =>
  model ? { modelId: model.modelId, modelName: model.displayName } : undefined;

/**
 * 拼一处媒体选择：**用户已经选上的那一侧原样保留**，缺的那一侧用**服务端下发的
 * 默认模型**补上（图 = isDefaultImage / qwen 兜底链，视频 = isDefaultVideo）。
 *
 * 2026-09-28 现场：用户说「帮我生成一个韩立 3s 的视频动画」，那一轮 selection 是
 * `{mode:'image', modelId:'wan2.7-image-pro', imageModelId:'', videoModelId:''}`
 * —— 只有图、视频侧整个空着。于是 gate 按 WRONG_MEDIA_TYPE 拒掉视频工具，模型
 * 自己退化成调 image 工具出了一张 PNG，全程没报错（主日志 20:17）。
 * 根因不是服务端缺数据：视频列表里 `doubao-seedance-2-0-260128` 明确带
 * `isDefaultVideo:1`，是这里在"只有一侧有来源"时把另一侧直接丢了。
 *
 * 现在两侧都补：只要对侧有服务端默认就一起带上、mode 升为 auto —— 用户要图走图、
 * 要视频走视频，都用服务端默认。这**不是"自主切换"**（已选上的那一侧一个字都不动，
 * 手选记忆照旧只写 localStore，这里不碰），而是"先走默认"。
 * 对侧确实没有默认时才退回单类型形态，由 gate 兜底把选择权交回用户。
 * 返回 undefined = 两侧都没有可填来源（调用方保持现状不动 selection）。
 */
const buildMediaSelection = (input: {
  imageModels: MediaModel[];
  videoModels: MediaModel[];
  imageEntry?: MediaSelectionEntry;
  videoEntry?: MediaSelectionEntry;
}): MediaGenerationSelection | undefined => {
  const image = input.imageEntry ?? toSelectionEntry(findServerDefaultImageModel(input.imageModels));
  const video = input.videoEntry ?? toSelectionEntry(findServerDefaultVideoModel(input.videoModels));
  if (!image && !video) return undefined;
  if (image && video) {
    return {
      mode: 'auto',
      modelId: image.modelId,
      modelName: image.modelName,
      imageModelId: image.modelId,
      videoModelId: video.modelId,
    };
  }
  if (image) {
    return { mode: 'image', modelId: image.modelId, modelName: image.modelName };
  }
  return { mode: 'video', modelId: video!.modelId, modelName: video!.modelName };
};

/**
 * auto 模式（文本模型开关 ON）的媒体模型自主选择：纯服务端默认驱动，
 * 不看手选记忆。返回 undefined = 没有任何默认可填（调用方保持现状不动 selection）。
 */
const buildAutoMediaSelection = (
  imageModels: MediaModel[],
  videoModels: MediaModel[],
): MediaGenerationSelection | undefined => buildMediaSelection({ imageModels, videoModels });

/**
 * 非 auto 档的媒体选择来源：**localStore 手选记忆 → 服务端默认**。
 *
 * 手选记忆里的那一侧必须仍然出现在服务端列表里才算数，缺的那一侧由
 * buildMediaSelection 用服务端默认补齐；一条有效记忆都没有时直接退回服务端
 * 默认图模型（isDefaultImage → qwen 兜底链），并把它写进手选记忆。
 * 返回 undefined = 两侧都没有可填来源（列表空 / 未登录）。
 *
 * 抽出来是因为有**两个**入口都要用它：打开弹层时的 fetchModels，以及
 * auto 档切回手选档时的回填 effect（2026-10-09 现场，见下方那条 effect）。
 */
const resolveStoredMediaSelection = async (
  imageModels: MediaModel[],
  videoModels: MediaModel[],
): Promise<MediaGenerationSelection | undefined> => {
  const rawSaved = await localStore.getItem<SavedMediaSelection>(MEDIA_SELECTION_KV_KEY);
  const saved = normalizeSavedMediaSelection(rawSaved);
  if (!isSameSavedMediaSelection(rawSaved, saved)) {
    void localStore.setItem(MEDIA_SELECTION_KV_KEY, saved);
  }

  const validImageEntry = saved.image && imageModels.some(m => m.modelId === saved.image!.modelId)
    ? saved.image
    : undefined;
  const validVideoEntry = saved.video && videoModels.some(m => m.modelId === saved.video!.modelId)
    ? saved.video
    : undefined;

  if (validImageEntry || validVideoEntry) {
    return buildMediaSelection({
      imageModels,
      videoModels,
      imageEntry: validImageEntry,
      videoEntry: validVideoEntry,
    });
  }

  const defaultImageModel = findServerDefaultImageModel(imageModels);
  const defaultSelection = buildMediaSelection({ imageModels, videoModels });
  if (!defaultImageModel || !defaultSelection) return undefined;
  void localStore.setItem(MEDIA_SELECTION_KV_KEY, {
    image: { modelId: defaultImageModel.modelId, modelName: defaultImageModel.displayName },
  });
  return defaultSelection;
};

interface MediaModelListResponseItem {
  name?: unknown;
  type?: unknown;
  description?: unknown;
  iconUrl?: unknown;
  iconUrlDark?: unknown;
  group?: unknown;
  priceIndex?: unknown;
  sortOrder?: unknown;
  enabled?: unknown;
  isDefaultImage?: unknown;
  isDefaultVideo?: unknown;
  provider?: unknown;
  providerLabel?: unknown;
  pricing?: unknown;
  pricingDescription?: unknown;
  capabilities?: unknown;
  unitCredits?: unknown;
  unitLabel?: unknown;
  generationTimeout?: unknown;
  price?: unknown; // 价格字段
}

interface MediaModelListResponse {
  code?: number;
  data?: MediaModelListResponseItem[];
  msg?: string | null;
  success?: boolean;
}

const MEDIA_SELECTION_KV_KEY = 'media_selection';
const DEFAULT_MEDIA_GENERATION_TIMEOUT = 120000;
const MEDIA_MODEL_ROW_HEIGHT = 36;
const MEDIA_MODEL_LIST_VERTICAL_PADDING = 8;
const MEDIA_MODEL_LIST_MAX_VISIBLE_COUNT = 6;
// 弹层列表区固定高度：图片/视频内容条数不同也不会让弹层收缩，
// 保证点"视频"切 tab 时鼠标不因弹层变矮而瞬间落到弹层外触发误关闭。
const MEDIA_MODEL_LIST_HEIGHT = (MEDIA_MODEL_ROW_HEIGHT * MEDIA_MODEL_LIST_MAX_VISIBLE_COUNT) + MEDIA_MODEL_LIST_VERTICAL_PADDING;

type MediaIconKey = ProviderName | ProviderIconId;

const normalizeMediaModel = (model: MediaModel): MediaModel => {
  const modelId = canonicalizeMediaModelId(model.modelId);
  const displayName = mediaModelDisplayName(modelId, model.displayName);
  if (modelId === model.modelId && displayName === model.displayName) {
    return model;
  }
  return { ...model, modelId, displayName };
};

const normalizeSavedMediaSelectionEntry = (
  entry: { modelId: string; modelName: string } | undefined,
): { modelId: string; modelName: string } | undefined => {
  if (!entry) return undefined;
  const modelId = canonicalizeMediaModelId(entry.modelId);
  return {
    modelId,
    modelName: mediaModelDisplayName(modelId, entry.modelName),
  };
};

const normalizeSavedMediaSelection = (saved: SavedMediaSelection | null | undefined): SavedMediaSelection => {
  const image = normalizeSavedMediaSelectionEntry(saved?.image);
  const video = normalizeSavedMediaSelectionEntry(saved?.video);
  return {
    ...(image ? { image } : {}),
    ...(video ? { video } : {}),
  };
};

const isSameSavedMediaSelection = (
  left: SavedMediaSelection | null | undefined,
  right: SavedMediaSelection,
): boolean => (
  left?.image?.modelId === right.image?.modelId
  && left?.image?.modelName === right.image?.modelName
  && left?.video?.modelId === right.video?.modelId
  && left?.video?.modelName === right.video?.modelName
);

const MEDIA_ICON_HINTS: Array<{ pattern: RegExp; iconKey: MediaIconKey }> = [
  { pattern: /gpt[\s-]*image[\s-]*2|canvas[\s-]*20/i, iconKey: ProviderName.OpenAI },
  { pattern: /nano[\s-]*banana[\s-]*(?:2|pro)|nano[\s-]*banan[\s-]*(?:2|pro)|banana[\s-]*(?:2|pro)/i, iconKey: ProviderIconId.Banana },
  { pattern: /doubao|seedream|豆包/i, iconKey: ProviderIconId.Doubao },
  { pattern: /minimax/i, iconKey: ProviderName.Minimax },
  { pattern: /qwen|qwq|wan2\.7|z-image/i, iconKey: ProviderName.Qwen },
  { pattern: /kling/i, iconKey: ProviderIconId.Kling },
  { pattern: /happyhorse|happy.horse/i, iconKey: ProviderIconId.HappyHorse },
];

interface MediaPricingTierConfig {
  label?: string;
  resolution?: string;
  duration?: number;
  audio?: boolean;
  hasVideoInput?: boolean;
  outputPixelsMin?: number | string;
  outputPixelsMax?: number | string;
  costYuan?: number | string;
  outputCostYuan?: number | string;
  credits?: number | string;
  outputCredits?: number | string;
  pricePerMillionTokens?: number | string;
}

interface MediaPricingConfig {
  billingUnit?: string;
  adapterType?: string;
  currency?: string;
  pricingModel?: string;
  usdToCny?: number | string;
  unitLabel?: string;
  upstreamModelId?: string;
  inputCostYuan?: number | string;
  inputCredits?: number | string;
  freeInputImageCount?: number | string;
  inputFreeCount?: number | string;
  freeInputImages?: number | string;
  outputCostYuan?: number | string;
  outputCredits?: number | string;
  usagePricing?: TokenUsagePricing;
  estimatedUsage?: EstimatedTokenUsage;
  defaultParams?: Record<string, unknown>;
  tiers?: MediaPricingTierConfig[];
}

interface TokenUsagePricing {
  textInputUsdPerMillion?: number;
  imageInputUsdPerMillion?: number;
  cachedInputUsdPerMillion?: number;
  cachedImageInputUsdPerMillion?: number;
  textOutputUsdPerMillion?: number;
  imageOutputUsdPerMillion?: number;
  thinkingOutputUsdPerMillion?: number;
}

interface EstimatedTokenUsage {
  textInputTokens?: number;
  imageInputTokensPerImage?: number;
  cachedInputTokens?: number;
  cachedImageInputTokens?: number;
  textOutputTokens?: number;
  imageOutputTokensPerImage?: number;
  thinkingOutputTokens?: number;
}

const CREDITS_PER_CNY = 100;
const DEFAULT_USD_TO_CNY = 7;
const BANANA_2_MODEL_ID = 'banana-2';
const BANANA_PRO_MODEL_ID = 'banana-pro';
const BANANA_2_ESTIMATE_KEYS = new Set([
  BANANA_2_MODEL_ID,
  'banana2',
  'banana 2',
  'nano banana 2',
  'g3.1-flash-image-preview',
  'gemini-3.1-flash-image',
  'gemini-3.1-flash-image-preview',
]);
const BANANA_PRO_ESTIMATE_KEYS = new Set([
  BANANA_PRO_MODEL_ID,
  'banana pro',
  'nanobanana pro',
  'nano banana pro',
  'gemini3proimage',
  'g3-pro-image-preview',
  'gemini-3-pro-image',
  'gemini-3-pro-image-preview',
]);

interface ClientEstimateUsagePart {
  tokens: number;
  creditsPerMillion: number;
  zhLabel: string;
  enLabel: string;
}

interface ClientEstimateConfig {
  credits: number;
  discountLabel?: string;
  inputImageCount: number;
  outputImageCount: number;
  usageParts: ClientEstimateUsagePart[];
}

const CLIENT_ESTIMATE_CONFIGS: Record<string, ClientEstimateConfig> = {
  [GPT_IMAGE_2_MODEL_ID]: {
    credits: 30,
    discountLabel: '6折',
    inputImageCount: 1,
    outputImageCount: 1,
    usageParts: [
      { tokens: 83, creditsPerMillion: 2100, zhLabel: '文本 token', enLabel: 'text tokens' },
      { tokens: 1050, creditsPerMillion: 5600, zhLabel: '图片输入 token', enLabel: 'image-input tokens' },
      { tokens: 1900, creditsPerMillion: 12600, zhLabel: '图片输出 token', enLabel: 'image-output tokens' },
    ],
  },
  [BANANA_2_MODEL_ID]: {
    credits: 49,
    inputImageCount: 0,
    outputImageCount: 1,
    usageParts: [
      { tokens: 60, creditsPerMillion: 350, zhLabel: '文本 token', enLabel: 'text tokens' },
      { tokens: 1120, creditsPerMillion: 42000, zhLabel: '图片输出 token', enLabel: 'image-output tokens' },
      { tokens: 922, creditsPerMillion: 2100, zhLabel: '思考输出 token', enLabel: 'thinking-output tokens' },
    ],
  },
  [BANANA_PRO_MODEL_ID]: {
    credits: 94,
    inputImageCount: 0,
    outputImageCount: 1,
    usageParts: [
      { tokens: 60, creditsPerMillion: 1400, zhLabel: '文本 token', enLabel: 'text tokens' },
      { tokens: 1120, creditsPerMillion: 84000, zhLabel: '图片输出 token', enLabel: 'image-output tokens' },
    ],
  },
};

const TOKEN_PRICING_FIELDS: Array<{ key: keyof TokenUsagePricing; labelKey: string }> = [
  { key: 'textInputUsdPerMillion', labelKey: 'mediaTokenPricingTextInput' },
  { key: 'imageInputUsdPerMillion', labelKey: 'mediaTokenPricingImageInput' },
  { key: 'cachedInputUsdPerMillion', labelKey: 'mediaTokenPricingCachedInput' },
  { key: 'cachedImageInputUsdPerMillion', labelKey: 'mediaTokenPricingCachedImageInput' },
  { key: 'textOutputUsdPerMillion', labelKey: 'mediaTokenPricingTextOutput' },
  { key: 'imageOutputUsdPerMillion', labelKey: 'mediaTokenPricingImageOutput' },
  { key: 'thinkingOutputUsdPerMillion', labelKey: 'mediaTokenPricingThinkingOutput' },
];

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

const countArrayParam = (value: unknown): number => Array.isArray(value) ? value.length : 0;

const getPricingConfig = (model: MediaModel): MediaPricingConfig | undefined => {
  if (!model.pricing || typeof model.pricing !== 'object') return undefined;
  return model.pricing as MediaPricingConfig;
};

const isTokenBillingModel = (model: MediaModel): boolean => {
  return getPricingConfig(model)?.billingUnit === 'per_token';
};

const isImageIoBillingModel = (model: MediaModel): boolean => {
  return getPricingConfig(model)?.billingUnit === 'per_image_io';
};

const getNormalizedClientEstimateKeys = (model: MediaModel): string[] => {
  const pricing = getPricingConfig(model);
  return [
    model.modelId,
    canonicalizeMediaModelId(model.modelId),
    model.displayName,
    pricing?.adapterType,
    pricing?.pricingModel,
    pricing?.upstreamModelId,
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .map(value => value.trim().toLowerCase());
};

const getClientEstimateConfig = (model: MediaModel): ClientEstimateConfig | undefined => {
  const estimateKeys = getNormalizedClientEstimateKeys(model);
  if (estimateKeys.includes(GPT_IMAGE_2_MODEL_ID)) return CLIENT_ESTIMATE_CONFIGS[GPT_IMAGE_2_MODEL_ID];
  if (estimateKeys.some(key => BANANA_2_ESTIMATE_KEYS.has(key))) return CLIENT_ESTIMATE_CONFIGS[BANANA_2_MODEL_ID];
  if (estimateKeys.some(key => BANANA_PRO_ESTIMATE_KEYS.has(key))) return CLIENT_ESTIMATE_CONFIGS[BANANA_PRO_MODEL_ID];
  return undefined;
};

const getCreditsPerUsd = (pricing?: MediaPricingConfig): number => {
  const usdToCny = toFiniteNumber(pricing?.usdToCny) ?? DEFAULT_USD_TO_CNY;
  return usdToCny * CREDITS_PER_CNY;
};

const usageCostCredits = (tokens: number | undefined, usdPerMillion: number | undefined, creditsPerUsd: number): number => {
  if (!tokens || !usdPerMillion) return 0;
  return tokens * usdPerMillion / 1_000_000 * creditsPerUsd;
};

const getDefaultOutputImageCount = (defaultParams?: Record<string, unknown>): number => {
  const count = toFiniteNumber(defaultParams?.n) ?? toFiniteNumber(defaultParams?.count) ?? 1;
  return Math.max(1, Math.floor(count));
};

const getDefaultInputImageCount = (defaultParams?: Record<string, unknown>): number => {
  if (!defaultParams) return 0;
  return countArrayParam(defaultParams.images)
    + countArrayParam(defaultParams.referenceImages)
    + countArrayParam(defaultParams.imageUrls);
};

const calculateEstimatedTokenCredits = (model: MediaModel): number | undefined => {
  const pricing = getPricingConfig(model);
  const usagePricing = pricing?.usagePricing;
  const estimatedUsage = pricing?.estimatedUsage;
  if (!usagePricing || !estimatedUsage) return undefined;

  const defaultParams = pricing?.defaultParams;
  const creditsPerUsd = getCreditsPerUsd(pricing);
  const outputImages = getDefaultOutputImageCount(defaultParams);
  const inputImages = getDefaultInputImageCount(defaultParams);

  const credits =
    usageCostCredits(estimatedUsage.textInputTokens, usagePricing.textInputUsdPerMillion, creditsPerUsd)
    + usageCostCredits(
      inputImages * (estimatedUsage.imageInputTokensPerImage ?? 0),
      usagePricing.imageInputUsdPerMillion,
      creditsPerUsd,
    )
    + usageCostCredits(estimatedUsage.cachedInputTokens, usagePricing.cachedInputUsdPerMillion, creditsPerUsd)
    + usageCostCredits(
      estimatedUsage.cachedImageInputTokens,
      usagePricing.cachedImageInputUsdPerMillion,
      creditsPerUsd,
    )
    + usageCostCredits(estimatedUsage.textOutputTokens, usagePricing.textOutputUsdPerMillion, creditsPerUsd)
    + usageCostCredits(
      outputImages * (estimatedUsage.imageOutputTokensPerImage ?? 0),
      usagePricing.imageOutputUsdPerMillion,
      creditsPerUsd,
    )
    + usageCostCredits(estimatedUsage.thinkingOutputTokens, usagePricing.thinkingOutputUsdPerMillion, creditsPerUsd);

  return credits > 0 ? credits : undefined;
};

const getEstimatedRequestCredits = (model: MediaModel): number | undefined => {
  const clientEstimate = getClientEstimateConfig(model);
  if (clientEstimate) return clientEstimate.credits;
  if (!isTokenBillingModel(model)) return undefined;
  const unitCredits = toFiniteNumber(model.unitCredits);
  if (unitCredits && unitCredits > 0) return unitCredits;
  return calculateEstimatedTokenCredits(model);
};

const formatCreditAmount = (credits: number): string => {
  if (Number.isInteger(credits)) return credits.toString();
  return credits.toFixed(2).replace(/\.?0+$/, '');
};

const formatEstimatedCredits = (credits: number): string => {
  return Math.max(1, Math.round(credits)).toString();
};

const pricingCredits = (creditsValue: unknown, costYuanValue: unknown): number | undefined => {
  const directCredits = toFiniteNumber(creditsValue);
  if (directCredits != null) return directCredits;
  const costYuan = toFiniteNumber(costYuanValue);
  if (costYuan != null) return costYuan * CREDITS_PER_CNY;
  return undefined;
};

const tierCredits = (tier: MediaPricingTierConfig): number => {
  const credits = pricingCredits(tier.outputCredits ?? tier.credits, tier.outputCostYuan ?? tier.costYuan);
  if (credits != null) return credits;
  const pricePerMillionTokens = toFiniteNumber(tier.pricePerMillionTokens);
  if (pricePerMillionTokens != null) return pricePerMillionTokens * CREDITS_PER_CNY;
  return 0;
};

const formatPixelCount = (pixels: number): string => {
  if (i18nService.getLanguage() === 'zh') {
    if (pixels >= 10_000) return `${formatCreditAmount(pixels / 10_000)}万`;
    return formatCreditAmount(pixels);
  }
  if (pixels >= 1_000_000) return `${formatCreditAmount(pixels / 1_000_000)}M`;
  if (pixels >= 1_000) return `${formatCreditAmount(pixels / 1_000)}K`;
  return formatCreditAmount(pixels);
};

const formatOutputPixelTierLabel = (tier: MediaPricingTierConfig): string => {
  if (tier.label) return tier.label;
  const min = toFiniteNumber(tier.outputPixelsMin);
  const max = toFiniteNumber(tier.outputPixelsMax);
  const isZh = i18nService.getLanguage() === 'zh';
  if (min != null && max != null) {
    return isZh
      ? `输出图${formatPixelCount(min)}-${formatPixelCount(max)}像素`
      : `Output ${formatPixelCount(min)}-${formatPixelCount(max)} pixels`;
  }
  if (max != null) {
    return isZh
      ? `输出图≤${formatPixelCount(max)}像素`
      : `Output ≤ ${formatPixelCount(max)} pixels`;
  }
  if (min != null) {
    return isZh
      ? `输出图>${formatPixelCount(min - 1)}像素`
      : `Output > ${formatPixelCount(min - 1)} pixels`;
  }
  return isZh ? '输出图' : 'Output image';
};

const getImageIoOutputTierCredits = (pricing?: MediaPricingConfig): number[] => {
  const tierCreditsList = pricing?.tiers
    ?.map(tier => tierCredits(tier))
    .filter(credits => credits > 0) ?? [];
  if (tierCreditsList.length > 0) return tierCreditsList;
  const outputCredits = pricingCredits(pricing?.outputCredits, pricing?.outputCostYuan);
  return outputCredits != null && outputCredits > 0 ? [outputCredits] : [];
};

const getFreeInputImageCount = (pricing?: MediaPricingConfig): number => {
  const freeCount = toFiniteNumber(
    pricing?.freeInputImageCount ?? pricing?.inputFreeCount ?? pricing?.freeInputImages,
  );
  if (freeCount == null || freeCount <= 0) return 0;
  return Math.floor(freeCount);
};

export const getModelPriceLabel = (model: MediaModel): string | null => {
  if (model.mediaType !== 'image') return null;
  if (isTokenBillingModel(model)) {
    const estimatedCredits = getEstimatedRequestCredits(model);
    if (!estimatedCredits) return null;
    return `≈${formatEstimatedCredits(estimatedCredits)} ${i18nService.t('authCreditsUnit')}/${model.unitLabel || '次'}`;
  }
  if (isImageIoBillingModel(model)) {
    const outputTierCredits = getImageIoOutputTierCredits(getPricingConfig(model));
    if (outputTierCredits.length === 0) return null;
    const minCredits = Math.min(...outputTierCredits);
    const maxCredits = Math.max(...outputTierCredits);
    const creditRange = minCredits === maxCredits
      ? formatCreditAmount(minCredits)
      : `${formatCreditAmount(minCredits)}-${formatCreditAmount(maxCredits)}`;
    return `x${creditRange} ${i18nService.t('authCreditsUnit')}/${model.unitLabel || '张输出图'}`;
  }
  const unitCredits = toFiniteNumber(model.unitCredits);
  if (!unitCredits || unitCredits <= 0) return null;
  return `x${formatCreditAmount(unitCredits)} ${i18nService.t('authCreditsUnit')}/${model.unitLabel || '张'}`;
};

export const getModelDiscountLabel = (model: MediaModel): string | null => {
  return getClientEstimateConfig(model)?.discountLabel ?? null;
};

const normalizeModelDescription = (description?: string): string | undefined => {
  if (!description) return undefined;
  const normalized = description.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').trim();
  return normalized || undefined;
};

export const getTokenPricingRows = (model: MediaModel): Array<{ label: string; creditsPerMillion: number }> => {
  const pricing = getPricingConfig(model);
  if (pricing?.billingUnit !== 'per_token' || !pricing.usagePricing) return [];
  const creditsPerUsd = getCreditsPerUsd(pricing);
  return TOKEN_PRICING_FIELDS
    .map(({ key, labelKey }) => {
      const usdPerMillion = toFiniteNumber(pricing.usagePricing?.[key]);
      if (!usdPerMillion || usdPerMillion <= 0) return null;
      return {
        label: i18nService.t(labelKey),
        creditsPerMillion: usdPerMillion * creditsPerUsd,
      };
    })
    .filter((row): row is { label: string; creditsPerMillion: number } => row !== null);
};

const getImageIoPricingRows = (model: MediaModel): Array<{ label: string; credits: number; unitLabel: string }> => {
  const pricing = getPricingConfig(model);
  if (pricing?.billingUnit !== 'per_image_io') return [];
  const rows: Array<{ label: string; credits: number; unitLabel: string }> = [];
  const inputCredits = pricingCredits(pricing.inputCredits, pricing.inputCostYuan);
  if (inputCredits != null && inputCredits > 0) {
    const freeInputImageCount = getFreeInputImageCount(pricing);
    rows.push({
      label: (() => {
        const isZh = i18nService.getLanguage() === 'zh';
        if (freeInputImageCount === 1) return isZh ? '输入图（首张免费）' : 'Input image (first free)';
        if (freeInputImageCount > 1) return isZh
          ? `输入图（前${freeInputImageCount}张免费）`
          : `Input image (first ${freeInputImageCount} free)`;
        return isZh ? '输入图' : 'Input image';
      })(),
      credits: inputCredits,
      unitLabel: i18nService.getLanguage() === 'zh' ? '张输入图' : 'input image',
    });
  }

  const outputUnitLabel = model.unitLabel || pricing.unitLabel || (i18nService.getLanguage() === 'zh' ? '张输出图' : 'output image');
  pricing.tiers?.forEach((tier) => {
    const credits = tierCredits(tier);
    if (credits <= 0) return;
    rows.push({
      label: formatOutputPixelTierLabel(tier),
      credits,
      unitLabel: outputUnitLabel,
    });
  });

  if (!pricing.tiers || pricing.tiers.length === 0) {
    const outputCredits = pricingCredits(pricing.outputCredits, pricing.outputCostYuan);
    if (outputCredits != null && outputCredits > 0) {
      rows.push({
        label: i18nService.getLanguage() === 'zh' ? '输出图' : 'Output image',
        credits: outputCredits,
        unitLabel: outputUnitLabel,
      });
    }
  }
  return rows;
};

const formatChineseEstimateScope = (config: ClientEstimateConfig): string => {
  const parts: string[] = [];
  if (config.inputImageCount > 0) parts.push(`${config.inputImageCount} 张输入图`);
  if (config.outputImageCount > 0) parts.push(`${config.outputImageCount} 张输出图`);
  return parts.length > 0 ? `按 ${parts.join('和 ')}估算` : '按默认参数估算';
};

const formatEnglishImageCount = (count: number, label: string): string => {
  return `${count} ${label} image${count === 1 ? '' : 's'}`;
};

const formatEnglishEstimateScope = (config: ClientEstimateConfig): string => {
  const parts: string[] = [];
  if (config.inputImageCount > 0) parts.push(formatEnglishImageCount(config.inputImageCount, 'input'));
  if (config.outputImageCount > 0) parts.push(formatEnglishImageCount(config.outputImageCount, 'output'));
  return parts.length > 0 ? `assumes ${parts.join(' and ')}` : 'assumes default parameters';
};

export const getTokenBillingEstimateNotes = (model: MediaModel): string[] => {
  const clientEstimate = getClientEstimateConfig(model);
  if (!clientEstimate) {
    return [i18nService.t('mediaTokenBillingEstimateNote')];
  }

  const creditsUnit = i18nService.t('authCreditsUnit');
  const formula = clientEstimate.usageParts
    .map(part => `${formatCreditAmount(part.tokens)}×${formatCreditAmount(part.creditsPerMillion)}/1M`)
    .join(' + ');

  if (i18nService.getLanguage() === 'zh') {
    const usage = clientEstimate.usageParts
      .map(part => `${formatCreditAmount(part.tokens)} ${part.zhLabel}`)
      .join('、');
    return [
      `预估计算：${formatChineseEstimateScope(clientEstimate)}，约 ${usage}：${formula} ≈ ${formatEstimatedCredits(clientEstimate.credits)} ${creditsUnit}。`,
      '实际扣费按本次输入和输出 token 计算，输入图片数量、尺寸、输出复杂度不同，会与预估存在差异。',
    ];
  }

  const usage = clientEstimate.usageParts
    .map(part => `${formatCreditAmount(part.tokens)} ${part.enLabel}`)
    .join(', ');
  return [
    `Estimate: ${formatEnglishEstimateScope(clientEstimate)}, about ${usage}: ${formula} ≈ ${formatEstimatedCredits(clientEstimate.credits)} ${creditsUnit}.`,
    'Actual billing is calculated from the request input and output tokens. Image count, size, and output complexity can make actual cost differ from the estimate.',
  ];
};

const resolveMediaModelIcon = (model: MediaModel): React.ReactNode => {
  const text = `${model.displayName} ${model.modelId}`;
  const hint = MEDIA_ICON_HINTS.find(({ pattern }) => pattern.test(text));
  return getProviderIcon(hint?.iconKey ?? ProviderName.Custom);
};

const renderMediaModelIcon = (model: MediaModel, compact: boolean): React.ReactNode => {
  const sizeClassName = compact ? 'h-3.5 w-3.5' : 'h-5 w-5';
  if (model.iconUrl || model.iconUrlDark) {
    return (
      <span className={`${sizeClassName} flex shrink-0 items-center justify-center`}>
        <img
          src={model.iconUrl || model.iconUrlDark}
          alt={model.displayName}
          className={`${sizeClassName} rounded object-cover dark:hidden`}
        />
        <img
          src={model.iconUrlDark || model.iconUrl}
          alt=""
          aria-hidden="true"
          className={`${sizeClassName} hidden rounded object-cover dark:block`}
        />
      </span>
    );
  }

  return (
    <span className={`${sizeClassName} shrink-0 [&_svg]:h-full [&_svg]:w-full`}>
      {resolveMediaModelIcon(model)}
    </span>
  );
};

const readString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
);

const readNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

const getDepartmentId = (): string => {
  const userInfo = authService.getUserInfo();
  const deptId = userInfo?.deptId;
  if (typeof deptId === 'number') return String(deptId);
  if (typeof deptId === 'string') return deptId.trim();
  return '';
};

const isMediaModelItemMatch = (
  item: MediaModelListResponseItem,
  mediaType: 'image' | 'video',
): boolean => {
  const modelType = readNumber(item.type);
  const isDefaultImage = item.isDefaultImage === true || readNumber(item.isDefaultImage) === 1;

  if (mediaType === 'image') {
    if (modelType != null) return modelType === 2 || isDefaultImage;
    return true;
  }

  if (modelType != null) {
    return modelType !== 1 && modelType !== 2 && modelType !== 3;
  }

  return true;
};

const mapPlatformModelToMediaModel = (
  item: MediaModelListResponseItem,
  mediaType: 'image' | 'video',
): MediaModel | null => {
  const modelId = readString(item.name);
  if (!modelId) return null;

  const provider = readString(item.providerLabel)
    || readString(item.provider)
    || readString(item.group)
    || 'LobsterAI';

  return normalizeMediaModel({
    modelId,
    displayName: modelId,
    provider,
    mediaType,
    generationTimeout: readNumber(item.generationTimeout) ?? DEFAULT_MEDIA_GENERATION_TIMEOUT,
    pricing: typeof item.pricing === 'object' && item.pricing !== null
      ? item.pricing as Record<string, unknown>
      : {},
    pricingDescription: readString(item.pricingDescription),
    capabilities: readString(item.capabilities),
    description: readString(item.description),
    isDefaultImage: item.isDefaultImage === true || readNumber(item.isDefaultImage) === 1,
    isDefaultVideo: item.isDefaultVideo === true || readNumber(item.isDefaultVideo) === 1,
    unitCredits: readNumber(item.unitCredits) ?? readNumber(item.priceIndex),
    unitLabel: readString(item.unitLabel),
    price: readNumber(item.price), // 映射价格字段
    iconUrl: readString(item.iconUrl), // 映射头像URL字段
    iconUrlDark: readString(item.iconUrlDark), // 映射深色模式头像URL字段
  });
};

const fetchPlatformMediaModels = async (
  mediaType: 'image' | 'video',
): Promise<MediaModel[]> => {
  const departmentId = getDepartmentId();
  if (!departmentId) {
    throw new Error('缺少部门信息，暂时无法获取可用模型。');
  }

  const typeLabel = mediaType === 'image' ? '图片生成' : '视频生成';
  const url = `${getModelChannelsUrl()}?type=${encodeURIComponent(typeLabel)}&departmentId=${encodeURIComponent(departmentId)}`;
  const response = await apiGet<MediaModelListResponse>(url);
  const result = response.data;

  if (!result?.success || result.code !== 0) {
    throw new Error(result?.msg || `获取${typeLabel}模型失败`);
  }

  if (!Array.isArray(result.data)) {
    return [];
  }

  return result.data
    .filter(item => item.enabled !== 0)
    .filter(item => isMediaModelItemMatch(item, mediaType))
    .map(item => mapPlatformModelToMediaModel(item, mediaType))
    .filter((item): item is MediaModel => item !== null);
};

interface MediaModelPickerProps {
  draftKey: string;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 作为"＋"菜单内子菜单项渲染（菜单行 + 右侧弹出下拉） */
  menuEntry?: boolean;
  /** auto 模式（文本模型开关 ON）：媒体模型自主选择——用平台默认
   * 图/视频模型填充 selection，不写手选记忆（localStore），列表禁选；
   * OFF 时恢复现有手选行为。 */
  autoModelMode?: boolean;
  /** 首页同时展示独立的图片生成、视频生成入口。 */
  splitTriggers?: boolean;
}

const MediaModelPicker: React.FC<MediaModelPickerProps> = ({
  draftKey,
  disabled,
  menuEntry = false,
  autoModelMode = false,
  splitTriggers = false,
  onOpenChange,
}) => {
  const useSeparateModelList = splitTriggers || menuEntry;
  const dispatch = useDispatch();
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'image' | 'video'>('image');
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const activeSplitTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuEntryRef = useRef<HTMLDivElement>(null);
  const splitTriggerRef = useRef<HTMLDivElement>(null);
  const [hoveredModel, setHoveredModel] = useState<MediaModel | null>(null);
  const [hoverCardStyle, setHoverCardStyle] = useState<React.CSSProperties>({});
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // "＋"菜单内子菜单为纯 hover 触发：移出菜单项/弹层时延迟关闭，期间移回可取消
  const menuEntryCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isLoggedIn = useSelector((state: RootState) => (
    state.login.isLoggedIn
    || !!state.login.userInfo
    || state.auth.isLoggedIn
  ));
  const mediaModels = useSelector((state: RootState) => state.cowork.mediaModels);
  const selection = useSelector((state: RootState) => state.cowork.mediaSelection[draftKey]);

  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);

  const fetchModels = useCallback(async () => {
    const hasCachedModels = mediaModels.image.length > 0 || mediaModels.video.length > 0;
    if (!hasCachedModels) {
      setIsLoading(true);
    }
    setLoadError(null);
    try {
      const [imageModels, videoModels] = await Promise.all([
        fetchPlatformMediaModels('image'),
        fetchPlatformMediaModels('video'),
      ]);
      dispatch(setMediaModels({
        image: imageModels,
        video: videoModels,
      }));
      const currentSelection = selectionRef.current;
      if (!autoModelMode && (!currentSelection || currentSelection.mode === 'none')) {
        // 手选记忆 → 服务端默认，口径与下面那条回填 effect 完全一致（同一个函数）。
        const selection = await resolveStoredMediaSelection(imageModels, videoModels);
        if (selection) {
          dispatch(setMediaSelection({ draftKey, selection }));
          if (selection.mode === 'video') {
            setActiveTab('video');
          }
        }
      }
    } catch (err) {
      console.error('[MediaModelPicker] Failed to fetch models:', err);
      setLoadError(err instanceof Error ? err.message : '获取媒体模型失败');
    } finally {
      setIsLoading(false);
    }
  }, [autoModelMode, dispatch, draftKey, mediaModels.image.length, mediaModels.video.length]);

  useEffect(() => {
    if (isOpen && isLoggedIn) {
      fetchModels();
    }
  }, [isOpen, isLoggedIn, fetchModels]);

  /**
   * 换 draft 时主动拉一次模型列表。
   *
   * 2026-09-28 现场（回归脚本 22:13 的 video 用例，会话 7044f884）：界面上没有
   * 任何错误条，但视频根本没生成出来 —— 模型被 gate 拒了三次，最后回了一句
   * 「当前会话未配备视频生成模型」。根因就在这条守卫上：
   *
   * 它原来是 `if (!isLoggedIn || (selection && selection.mode !== 'none')) return;`
   * ——「这个 draft 已经有选择就不拉了」。可 `selection` 是被**下面那条手选记忆
   * 恢复 effect 抢先填上的**（localStore 的 `media_selection` 只存了 image，
   * 恢复出来就是 `{mode:'image', modelId:'wan2.7-image-pro'}`），于是这条 effect
   * 每次都在第一行早退 → `state.cowork.mediaModels` 恒为 `{image:[], video:[]}`
   * （全仓唯一写入点是 fetchModels 里的 dispatch(setMediaModels)，见 1577 行切片）。
   * 列表空 → buildMediaSelection 拿不到 `isDefaultVideo` 的服务端默认视频模型 →
   * 补不出对侧 → 升级 effect 判 `upgraded.mode === current.mode` 直接返回 →
   * selection 永远停在单类型 image → 视频工具被 gate 按 WRONG_MEDIA_TYPE 拒。
   *
   * 所以「已有选择就不拉」这个早退是错的：**单类型 selection 恰恰是最需要列表的
   * 场景**（要靠列表补对侧默认模型）。同时加一条 store 缓存短路 —— mediaModels 是
   * 全局单例，别的实例拉过一次就直接复用，不再重复打网络。
   */
  const autoLoadedDraftKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isLoggedIn) return;
    if (mediaModels.image.length > 0 || mediaModels.video.length > 0) return;
    if (autoLoadedDraftKeyRef.current === draftKey) return;

    autoLoadedDraftKeyRef.current = draftKey;
    void fetchModels();
  }, [draftKey, fetchModels, isLoggedIn, mediaModels.image.length, mediaModels.video.length]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node) &&
          buttonRef.current && !buttonRef.current.contains(e.target as Node) &&
          (!menuEntryRef.current || !menuEntryRef.current.contains(e.target as Node)) &&
          (!splitTriggerRef.current || !splitTriggerRef.current.contains(e.target as Node))) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setIsOpen(false);
      const trigger = activeSplitTriggerRef.current ?? buttonRef.current;
      queueMicrotask(() => trigger?.focus());
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen]);

  // auto 模式媒体模型自主选择（2026-09-16）：ON = 用平台默认图/视频模型
  // 覆盖 selection（绝不写 localStore——手选记忆原样保留，拨回 OFF 即恢复）；
  // OFF = 若当前 selection 仍是 auto 覆盖值（ON 期间禁选不可能被改动）重置为
  // mode:'none'，让上方 localStore 恢复 effect 接管（没有记忆就等价"从未选过"）。
  // 模型列表未拉到（未登录/加载中）时不动 selection。
  const lastAutoSelectionRef = useRef<MediaGenerationSelection | null>(null);
  useEffect(() => {
    if (autoModelMode) {
      const auto = buildAutoMediaSelection(mediaModels.image, mediaModels.video);
      if (auto) {
        lastAutoSelectionRef.current = auto;
        const current = selectionRef.current;
        const unchanged = current
          && current.mode === auto.mode
          && current.modelId === auto.modelId
          && current.imageModelId === auto.imageModelId
          && current.videoModelId === auto.videoModelId;
        if (!unchanged) {
          dispatch(setMediaSelection({ draftKey, selection: auto }));
        }
      }
      return;
    }
    const lastAuto = lastAutoSelectionRef.current;
    if (lastAuto) {
      const current = selectionRef.current;
      const stillAuto = current
        && current.mode === lastAuto.mode
        && current.modelId === lastAuto.modelId
        && current.imageModelId === lastAuto.imageModelId
        && current.videoModelId === lastAuto.videoModelId;
      if (stillAuto) {
        dispatch(setMediaSelection({ draftKey, selection: { mode: 'none' } }));
      }
      lastAutoSelectionRef.current = null;
    }
  }, [autoModelMode, draftKey, dispatch, mediaModels.image, mediaModels.video]);

  /**
   * 模型列表到位后，给"只带一侧"的媒体选择补上**服务端默认的另一侧**
   * （见 buildMediaSelection 注释里的 2026-09-28 现场：用户要视频、selection
   * 却只有图 → 视频工具被 gate 拒 → 模型自己出了张 PNG）。
   *
   * 单独放一个 effect、而不是塞进上面那几条一次性路径里，是因为模型列表**晚于**
   * 选择到位是常态（未登录 / 加载中 / 换会话建 draft），而那些路径只跑一次、
   * 拿不到后来才到的列表。这里只升级单类型形态：`none` 是"用户没选"（不动），
   * `auto` 已经两侧都有了（不动）。
   * dispatch 之后 selection 变成 auto，本 effect 重跑即早退，不会自激。
   */
  useEffect(() => {
    const current = selectionRef.current;
    if (!current || current.mode === 'none' || current.mode === 'auto') return;
    const currentEntry: MediaSelectionEntry | undefined = current.modelId
      ? { modelId: current.modelId, modelName: current.modelName ?? current.modelId }
      : undefined;
    const upgraded = buildMediaSelection({
      imageModels: mediaModels.image,
      videoModels: mediaModels.video,
      imageEntry: current.mode === 'image' ? currentEntry : undefined,
      videoEntry: current.mode === 'video' ? currentEntry : undefined,
    });
    if (!upgraded || upgraded.mode === current.mode) return;
    dispatch(setMediaSelection({ draftKey, selection: upgraded }));
  }, [draftKey, dispatch, mediaModels.image, mediaModels.video, selection]);

  /**
   * 非 auto 档的媒体选择回填（2026-10-09）。
   *
   * 现场：用户在首页手选了 deepseek-v4-pro（文本模型离开 auto），随后说「生成一张
   * 粉色大海的图片」——那一轮 mediaSelection 是空的，主进程据此注入
   * [LobsterAI media generation - not selected]（明确要求"直接告诉用户本会话不能
   * 用媒体生成"），模型照指令回答「本会话未启用媒体生成能力」；可界面上「图片模型」
   * 明明勾着 qwen-image-2.0-pro。
   *
   * 根因：回填只挂在 draftKey 上。auto 档切回手选档时，上面那条 auto effect 会把仍是
   * auto 覆盖值的 selection 重置成 {mode:'none'}（注释写着"让上方 localStore 恢复
   * effect 接管"），而那条"恢复 effect"就是本 effect —— 它的依赖数组里没有
   * autoModelMode，切档根本不重跑，selection 于是永久停在 none。
   *
   * 现在：依赖 autoModelMode（切档即重跑）与模型列表（列表晚于选择到位也能补），
   * 回填口径与 fetchModels 完全一致（手选记忆 → 服务端默认）。
   */
  useEffect(() => {
    if (autoModelMode) return;
    if (selection && selection.mode !== 'none') return;
    // 列表还没到位（未登录 / 加载中）：不动 selection，等 setMediaModels 之后再补。
    if (mediaModels.image.length === 0 && mediaModels.video.length === 0) return;

    let cancelled = false;
    void (async () => {
      const restored = await resolveStoredMediaSelection(mediaModels.image, mediaModels.video);
      if (cancelled || !restored) return;
      dispatch(setMediaSelection({ draftKey, selection: restored }));
      if (restored.mode === 'video') {
        setActiveTab('video');
      }
    })();
    return () => { cancelled = true; };
  }, [autoModelMode, draftKey, dispatch, mediaModels.image, mediaModels.video, selection]);

  const handleSelect = async (mode: MediaGenerationMode, model?: MediaModel) => {
    // auto 模式媒体模型自主选择——列表只读展示（勾的是平台默认），手选入口关闭
    if (autoModelMode) return;
    const saved = normalizeSavedMediaSelection(await localStore.getItem<SavedMediaSelection>(MEDIA_SELECTION_KV_KEY));
    const currentModelId = mode === 'image'
      ? canonicalizeMediaModelId(selection?.imageModelId ?? (selection?.mode === 'image' ? selection?.modelId : undefined))
      : canonicalizeMediaModelId(selection?.videoModelId ?? (selection?.mode === 'video' ? selection?.modelId : undefined));
    const isDeselect = model && currentModelId === model.modelId;

    if (isDeselect) {
      // 默认选中项不可取消选中
      return;
    } else if (model) {
      saved[mode as 'image' | 'video'] = { modelId: model.modelId, modelName: model.displayName };
    }
    localStore.setItem(MEDIA_SELECTION_KV_KEY, saved);
    setIsOpen(false);

    const hasImage = !!saved.image;
    const hasVideo = !!saved.video;

    if (hasImage && hasVideo) {
      dispatch(setMediaSelection({
        draftKey,
        selection: {
          mode: 'auto',
          modelId: saved[mode as 'image' | 'video']?.modelId,
          modelName: saved[mode as 'image' | 'video']?.modelName,
          imageModelId: saved.image!.modelId,
          videoModelId: saved.video!.modelId,
        },
      }));
    } else if (hasImage) {
      dispatch(setMediaSelection({
        draftKey,
        selection: { mode: 'image', modelId: saved.image!.modelId, modelName: saved.image!.modelName },
      }));
    } else if (hasVideo) {
      dispatch(setMediaSelection({
        draftKey,
        selection: { mode: 'video', modelId: saved.video!.modelId, modelName: saved.video!.modelName },
      }));
    } else {
      dispatch(setMediaSelection({ draftKey, selection: { mode: 'none' } }));
    }
  };

  const handleLogin = async () => {
    setIsOpen(false);
    await authService.login();
  };

  const openSplitDropdown = (
    mediaType: 'image' | 'video',
    trigger: HTMLButtonElement,
  ) => {
    const nextState = resolveSplitMediaPickerState({ activeTab, isOpen }, mediaType);
    activeSplitTriggerRef.current = trigger;
    setActiveTab(nextState.activeTab);
    if (!nextState.isOpen) {
      setIsOpen(false);
      return;
    }

    const rect = trigger.getBoundingClientRect();
    const dropdownWidth = 320;
    const viewportPadding = 8;
    setDropdownStyle({
      position: 'fixed',
      zIndex: 10001,
      left: Math.max(
        viewportPadding,
        Math.min(rect.left, window.innerWidth - dropdownWidth - viewportPadding),
      ),
      bottom: window.innerHeight - rect.top + 12,
      maxHeight: Math.max(96, rect.top - 20),
    });
    setIsOpen(true);
  };

  const handleModelHover = (model: MediaModel, event: React.MouseEvent<HTMLButtonElement>) => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    const itemRect = event.currentTarget.getBoundingClientRect();
    hoverTimerRef.current = setTimeout(() => {
      const dropdownEl = dropdownRef.current;
      if (!dropdownEl) return;
      const dropdownRect = dropdownEl.getBoundingClientRect();
      const spaceRight = window.innerWidth - dropdownRect.right;
      const cardWidth = useSeparateModelList ? 240 : 280;
      const style: React.CSSProperties = {
        position: 'fixed',
        zIndex: 10001,
      };
      const cardHeight = useSeparateModelList ? 144 : 300;
      if (itemRect.top + cardHeight > window.innerHeight) {
        style.bottom = 8;
      } else {
        style.top = itemRect.top;
      }
      if (spaceRight >= cardWidth + 8) {
        style.left = dropdownRect.right + 8;
      } else {
        style.right = window.innerWidth - dropdownRect.left + 8;
      }
      setHoverCardStyle(style);
      setHoveredModel(model);
    }, 200);
  };

  const handleModelHoverEnd = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoveredModel(null);
  };

  const cancelMenuEntryClose = useCallback(() => {
    if (menuEntryCloseTimerRef.current) {
      clearTimeout(menuEntryCloseTimerRef.current);
      menuEntryCloseTimerRef.current = null;
    }
  }, []);

  const scheduleMenuEntryClose = useCallback(() => {
    if (menuEntryCloseTimerRef.current) {
      clearTimeout(menuEntryCloseTimerRef.current);
    }
    menuEntryCloseTimerRef.current = setTimeout(() => {
      menuEntryCloseTimerRef.current = null;
      // 弹层高度已固定（图片/视频同高），点 tab 不会收缩、也不会有假 mouseleave，
      // 这里只需纯 hover 语义：仍停在弹层/菜单行上就不关，离开就关。
      const rowEl = menuEntryRef.current ?? buttonRef.current;
      const dropdownEl = dropdownRef.current;
      const rowHover = !!rowEl?.matches(':hover');
      const dropdownHover = !!dropdownEl?.matches(':hover');
      if (rowHover || dropdownHover) {
        return;
      }
      setIsOpen(false);
    }, 150);
  }, []);

  useEffect(() => {
    if (!isOpen) setHoveredModel(null);
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (menuEntryCloseTimerRef.current) clearTimeout(menuEntryCloseTimerRef.current);
    };
  }, []);

  const renderHoverCard = () => {
    if (!hoveredModel) return null;
    const desc = normalizeModelDescription(hoveredModel.description || hoveredModel.capabilities || hoveredModel.pricingDescription);
    const unitLabel = hoveredModel.unitLabel || (hoveredModel.mediaType === 'image' ? '张' : '个');
    const pricing = getPricingConfig(hoveredModel);
    const discountLabel = getModelDiscountLabel(hoveredModel);
    const tiers = pricing?.tiers;
    const billingUnit = pricing?.billingUnit;
    const tokenPricingRows = getTokenPricingRows(hoveredModel);
    const imageIoPricingRows = getImageIoPricingRows(hoveredModel);
    const tokenBillingEstimateNotes = getTokenBillingEstimateNotes(hoveredModel);

    if (useSeparateModelList) {
      const multiplier = hoveredModel.unitCredits ?? hoveredModel.price;
      return createPortal(
        <div
          style={hoverCardStyle}
          className={`pointer-events-none w-[240px] rounded-2xl border-[0.5px] border-[#EAEAEA] bg-white p-4 shadow-[0_4px_12px_0_rgba(0,0,0,0.08)] dark:border-border dark:bg-surface ${
            multiplier != null && multiplier > 0 ? 'h-[144px]' : ''
          }`}
        >
          <div className="flex h-full flex-col">
            <div className="truncate text-sm font-medium leading-5 text-[#181818] dark:text-foreground">
              {hoveredModel.displayName}
            </div>
            {desc && (
              <div className="mt-1 line-clamp-2 text-xs leading-[18px] text-[#585858] dark:text-secondary">
                {desc}
              </div>
            )}
            {multiplier != null && multiplier > 0 && (
              <div className="mt-auto border-t border-[#EAEAEA] pt-3 dark:border-border">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[13px] leading-5 text-[#181818] dark:text-foreground">
                    {i18nService.t('modelConsumptionSpeedLabel')}
                  </span>
                  <span className="text-xs leading-4 text-[#868686] dark:text-secondary">
                    {i18nService.t('modelMultiplierValue').replace('{value}', formatCreditAmount(multiplier))}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>,
        document.body,
      );
    }

    const formatTierLabel = (tier: MediaPricingTierConfig) => {
      if (tier.label) return tier.label;
      if (tier.outputPixelsMin != null || tier.outputPixelsMax != null) return formatOutputPixelTierLabel(tier);
      const parts: string[] = [];
      if (tier.resolution) parts.push(tier.resolution);
      if (tier.duration) parts.push(`${tier.duration}秒`);
      if (tier.audio) parts.push('有声音');
      if (tier.hasVideoInput === true) parts.push('含视频输入');
      if (tier.hasVideoInput === false) parts.push('不含视频输入');
      return parts.join(' ') || '-';
    };

    const tierUnitSuffix = billingUnit === 'per_second' ? '秒'
      : billingUnit === 'per_video' ? '个'
      : billingUnit === 'per_token' ? '百万tokens'
      : unitLabel;

    const hasVideoInputTiers = tiers && tiers.some(t => t.hasVideoInput !== undefined);
    const tierRows = (() => {
      if (!tiers || tiers.length <= 1) return null;
      if (!hasVideoInputTiers) return null;
      const resolutions = [...new Set(tiers.map(t => t.resolution).filter(Boolean))] as string[];
      return resolutions.map(res => {
        const withVideo = tiers.find(t => t.resolution === res && t.hasVideoInput === true);
        const withoutVideo = tiers.find(t => t.resolution === res && t.hasVideoInput === false);
        return { resolution: res, withVideo, withoutVideo };
      });
    })();

    const card = (
      <div style={hoverCardStyle} className="w-[280px] rounded-xl border border-border bg-surface shadow-popover p-3 pointer-events-none">
        <div className="flex items-center gap-2">
          <div className="min-w-0 truncate text-[13px] font-semibold text-foreground leading-5">{hoveredModel.displayName}</div>
          {discountLabel && (
            <span className="shrink-0 rounded bg-red-500/10 px-1 py-0.5 text-[9px] font-medium leading-3 text-red-500">
              {discountLabel}
            </span>
          )}
        </div>
        {desc && (
          <div className="mt-1 whitespace-pre-line text-[11px] text-secondary leading-4">
            {desc}
          </div>
        )}
        {imageIoPricingRows.length > 0 ? (
          <>
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-2">{i18nService.t('mediaTierSpecLabel')}</th>
                  <th className="text-right font-medium py-0.5">{i18nService.t('authCreditsUnit')}</th>
                </tr>
              </thead>
              <tbody>
                {imageIoPricingRows.map((row) => (
                  <tr key={`${row.label}-${row.unitLabel}`}>
                    <td className="py-0.5 pr-2">{row.label}</td>
                    <td className="text-right py-0.5">
                      {formatCreditAmount(row.credits)}/{row.unitLabel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-1.5 text-[9px] leading-3 text-tertiary">
              {i18nService.getLanguage() === 'zh'
                ? '输出图按实际返回的图片尺寸分层计费。'
                : 'Output image billing is tiered by the actual returned image size.'}
            </div>
          </>
        ) : tokenPricingRows.length > 0 ? (
          <>
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-2">{i18nService.t('mediaTierSpecLabel')}</th>
                  <th className="text-right font-medium py-0.5">
                    {i18nService.t('authCreditsUnit')}/{i18nService.t('mediaMillionTokensUnit')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {tokenPricingRows.map((row) => (
                  <tr key={row.label}>
                    <td className="py-0.5 pr-2">{row.label}</td>
                    <td className="text-right py-0.5">{formatCreditAmount(row.creditsPerMillion)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-1.5 space-y-1 text-[9px] leading-3 text-tertiary">
              {tokenBillingEstimateNotes.map((note, index) => (
                <div key={index}>{note}</div>
              ))}
            </div>
          </>
        ) : tiers && tiers.length > 1 ? (
          tierRows ? (
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-1"></th>
                  <th className="text-right font-medium py-0.5 px-1">含视频输入</th>
                  <th className="text-right font-medium py-0.5">不含视频输入</th>
                </tr>
              </thead>
              <tbody>
                {tierRows.map((row) => (
                  <tr key={row.resolution}>
                    <td className="py-0.5 pr-1">{row.resolution}</td>
                    <td className="text-right py-0.5 px-1">{row.withVideo ? tierCredits(row.withVideo) : '-'}</td>
                    <td className="text-right py-0.5">{row.withoutVideo ? tierCredits(row.withoutVideo) : '-'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border/50">
                  <td colSpan={3} className="text-right pt-0.5 text-[9px] text-tertiary">
                    {i18nService.t('authCreditsUnit')}/{tierUnitSuffix}
                  </td>
                </tr>
              </tfoot>
            </table>
          ) : (
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-2">{i18nService.t('mediaTierSpecLabel')}</th>
                  <th className="text-right font-medium py-0.5">{i18nService.t('authCreditsUnit')}/{tierUnitSuffix}</th>
                </tr>
              </thead>
              <tbody>
                {tiers.map((tier, i) => (
                  <tr key={i}>
                    <td className="py-0.5 pr-2">{formatTierLabel(tier)}</td>
                    <td className="text-right py-0.5">{tierCredits(tier)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : hoveredModel.unitCredits != null && hoveredModel.unitCredits > 0 ? (
          <div className="mt-2 text-[11px] text-secondary">
            ({i18nService.t('modelCostMultiplierLabel')} {hoveredModel.unitCredits} {i18nService.t('authCreditsUnit')}/{unitLabel})
          </div>
        ) : null}
      </div>
    );
    return createPortal(card, document.body);
  };

  const currentModels = activeTab === 'image' ? mediaModels.image : mediaModels.video;

  const triggerIcon = (
    <span
      aria-hidden="true"
      className="block h-4 w-4 bg-current"
      style={{
        WebkitMaskImage: `url(${import.meta.env.BASE_URL}image.svg)`,
        WebkitMaskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        WebkitMaskSize: 'contain',
        maskImage: `url(${import.meta.env.BASE_URL}image.svg)`,
        maskRepeat: 'no-repeat',
        maskPosition: 'center',
        maskSize: 'contain',
      }}
    />
  );

  const renderPromptPanel = (title: string, desc: string, btnLabel: string, onBtn: () => void, secondaryLabel?: string, onSecondary?: () => void) => (
    <div className="px-4 py-5">
      <div className="flex justify-center mb-3">
        <Lottie
          animationData={mediaGenAnimation}
          loop={false}
          autoplay={true}
          style={{ width: 80, height: 80 }}
          key={Date.now()}
        />
      </div>
      <div className="text-[13px] font-medium text-foreground text-center">{title}</div>
      <div className="text-[12px] text-secondary mt-1 text-center">{desc}</div>
      <button
        type="button"
        onClick={onBtn}
        className="mt-3 w-full rounded-lg bg-primary px-3 py-1.5 text-[12px] font-medium text-white hover:bg-primary/90 transition-colors"
      >
        {btnLabel}
      </button>
      {secondaryLabel && onSecondary && (
        <div
          onClick={onSecondary}
          className="mt-2 text-center text-[12px] text-secondary hover:text-foreground cursor-pointer transition-colors"
        >
          {secondaryLabel}
        </div>
      )}
    </div>
  );

  const handleTabSwitch = (tab: 'image' | 'video') => {
    // 切 tab 可能带出一次多余的 mouseleave 调度，click 到达时先清掉，
    // 保证点完 tab 弹窗继续开着（弹层高度固定，切换不会收缩触发假关闭）。
    cancelMenuEntryClose();
    setActiveTab(tab);
  };

  const renderDropdownContent = () => {
    if (!isLoggedIn) {
      return renderPromptPanel(
        i18nService.t('mediaLoginTitle'),
        i18nService.t('mediaLoginDesc'),
        i18nService.t('mediaLoginBtn'),
        handleLogin,
      );
    }

    return (
      <>
        {/* auto 模式提示行：媒体模型自主选择中（列表只读，勾的是平台默认） */}
        {autoModelMode && !useSeparateModelList && (
          <div className="flex items-center gap-2 border-b border-border/60 bg-surface-raised/60 px-3 py-2 text-[12px] leading-4 text-secondary">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              className="h-3.5 w-3.5 shrink-0"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456Z"
              />
            </svg>
            <span className="truncate">Auto 模式：已自动使用平台默认模型，关闭 auto 后可手动选择</span>
          </div>
        )}
        {/* Tabs */}
        {!useSeparateModelList && (
          <div className="border-b border-border/60 p-2">
            <div className="flex rounded-lg bg-surface-raised p-0.5" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'image'}
              onClick={() => handleTabSwitch('image')}
              className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-center text-[12px] font-medium leading-4 transition-colors ${
                activeTab === 'image'
                  ? 'bg-surface text-foreground shadow-sm dark:bg-[#313640] dark:text-white'
                  : 'text-secondary hover:text-foreground dark:text-[#8B8FA4]'
              }`}
            >
              <span className="truncate">{i18nService.t('mediaImage')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'video'}
              onClick={() => handleTabSwitch('video')}
              className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-center text-[12px] font-medium leading-4 transition-colors ${
                activeTab === 'video'
                  ? 'bg-surface text-foreground shadow-sm dark:bg-[#313640] dark:text-white'
                  : 'text-secondary hover:text-foreground dark:text-[#8B8FA4]'
              }`}
            >
              <span className="truncate">{i18nService.t('mediaVideo')}</span>
            </button>
            </div>
          </div>
        )}

        {/* Model List */}
        <div
          className={useSeparateModelList ? 'overflow-x-hidden overflow-y-auto' : 'overflow-y-auto px-2 py-1'}
          style={useSeparateModelList ? undefined : { height: MEDIA_MODEL_LIST_HEIGHT }}
        >
          {isLoading ? (
            <div className="px-2 py-3 text-center text-xs text-secondary">
              {i18nService.t('mediaLoadingModels')}
            </div>
          ) : loadError ? (
            <div className="px-3 py-3 text-center text-xs text-secondary">
              <div>{loadError}</div>
              <button
                type="button"
                onClick={() => { void fetchModels(); }}
                className="mt-2 rounded-md border border-border px-2 py-1 text-[11px] text-foreground transition-colors hover:bg-surface-raised"
              >
                重试
              </button>
            </div>
          ) : currentModels.length === 0 ? (
            <div className="px-2 py-3 text-center text-xs text-secondary">
              {i18nService.t('mediaNoModels')}
            </div>
          ) : (
            currentModels.map((model) => {
              const isSelected = activeTab === 'image'
                ? (canonicalizeMediaModelId(selection?.imageModelId) === model.modelId
                  || (selection?.mode === 'image' && canonicalizeMediaModelId(selection?.modelId) === model.modelId))
                : (canonicalizeMediaModelId(selection?.videoModelId) === model.modelId
                  || (selection?.mode === 'video' && canonicalizeMediaModelId(selection?.modelId) === model.modelId));
              return (
                <button
                  key={model.modelId}
                  type="button"
                  onClick={() => handleSelect(activeTab, model)}
                  onMouseEnter={(e) => handleModelHover(model, e)}
                  onMouseLeave={handleModelHoverEnd}
                  className={`${useSeparateModelList
                    ? 'flex h-8 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm leading-6 transition-colors hover:bg-[rgba(225,227,232,0.5)] dark:hover:bg-white/[0.08]'
                    : 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors'} ${
                    autoModelMode ? 'cursor-not-allowed' : ''
                  } ${
                    !useSeparateModelList && isSelected
                      ? 'bg-[#D9E5FF] dark:bg-[#212C46]'
                      : useSeparateModelList ? '' : 'hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                  }`}
                >
                  {/* 模型头像 */}
                  {renderMediaModelIcon(model, useSeparateModelList)}
                  {/* 模型名称 */}
                  <span className={useSeparateModelList
                    ? 'min-w-0 truncate text-sm font-normal leading-6 text-[#181818] dark:text-foreground'
                    : 'min-w-0 truncate text-[13px] font-normal leading-5'}
                  >
                    {model.displayName}
                  </span>
                  <span className="flex-1" />
                  {/* 价格显示 */}
                  {model.price !== undefined && model.price > 0 && (
                    <span
                      className={useSeparateModelList
                        ? 'flex shrink-0 items-center whitespace-nowrap text-xs leading-6 text-[#868686] dark:text-secondary'
                        : `flex shrink-0 items-center whitespace-nowrap rounded px-[6px] py-[3px] text-xs leading-3 ${
                        isSelected 
                          ? 'bg-white/80 text-[#294AFB] border border-white dark:border-transparent dark:bg-white/[0.56]' 
                          : 'bg-surface-raised text-secondary'
                      }`}
                      style={useSeparateModelList ? undefined : {
                        fontFamily: 'PingFang SC',
                        letterSpacing: '0px',
                        borderRadius: '4px',
                      }}
                    >
                      {model.price.toFixed(2)}元/{model.unitLabel || (activeTab === 'image' ? '张' : '个')}
                    </span>
                  )}
                  <span className={`flex shrink-0 items-center justify-center ${useSeparateModelList ? 'h-4 w-4' : 'h-5 w-5'}`}>
                    {isSelected && (
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 20 20"
                        fill="none"
                        className="h-4 w-4 text-[#294AFB] dark:text-white"
                      >
                        <path
                          d="M16.25 5.75 8.5 13.5 4.75 9.75"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </>
    );
  };

  return (
    <div className={menuEntry ? 'relative w-full' : 'relative'}>
      {menuEntry ? (
        <div
          ref={menuEntryRef}
          onMouseLeave={scheduleMenuEntryClose}
          className="w-full"
        >
          {(['image', 'video'] as const).map((mediaType) => (
            <button
              key={mediaType}
              ref={mediaType === 'image' ? buttonRef : undefined}
              type="button"
              disabled={disabled}
              onMouseEnter={() => {
                cancelMenuEntryClose();
                setActiveTab(mediaType);
                setIsOpen(true);
              }}
              onFocus={() => {
                cancelMenuEntryClose();
                setActiveTab(mediaType);
                setIsOpen(true);
              }}
              aria-haspopup="menu"
              aria-expanded={isOpen && activeTab === mediaType}
              className="flex h-10 w-full items-center gap-2.5 rounded-lg px-2 py-2.5 text-left text-sm text-foreground transition-colors hover:bg-[#F0F1F4] focus:bg-[#F0F1F4] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-[#242830] dark:focus:bg-[#242830]"
            >
              <i
                aria-hidden="true"
                className={`iconfont ${mediaType === 'image' ? 'icon-Nw_icon_tupianshengcheng' : 'icon-Nw_icon_shipinshengcheng'} inline-flex h-5 w-5 shrink-0 items-center justify-center text-secondary`}
                style={{ fontSize: 16, lineHeight: 1 }}
              />
              <span className="min-w-0 flex-1 truncate">
                {i18nService.t(mediaType === 'image' ? 'mediaImageModels' : 'mediaVideoModels')}
              </span>
              <ChevronRightIcon className="h-4 w-4 shrink-0 text-secondary" />
            </button>
          ))}
        </div>
      ) : splitTriggers ? (
        <div ref={splitTriggerRef} className="flex items-center gap-1.5">
          {(['image', 'video'] as const).map((mediaType) => (
            <button
              key={mediaType}
              ref={mediaType === 'image' ? buttonRef : undefined}
              type="button"
              disabled={disabled}
              onClick={event => openSplitDropdown(mediaType, event.currentTarget)}
              aria-label={i18nService.t(mediaType === 'image' ? 'mediaImageModels' : 'mediaVideoModels')}
              aria-haspopup="menu"
              aria-expanded={isOpen && activeTab === mediaType}
              className={`flex h-8 w-[116px] shrink-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-[#000000] transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50 dark:text-foreground ${
                isOpen && activeTab === mediaType ? 'bg-surface-raised' : ''
              }`}
            >
              <i
                aria-hidden="true"
                className={`iconfont ${mediaType === 'image' ? 'icon-Nw_icon_tupianshengcheng' : 'icon-Nw_icon_shipinshengcheng'}`}
                style={{ fontSize: 16, lineHeight: 1 }}
              />
              <span className="whitespace-nowrap">
                {i18nService.t(mediaType === 'image' ? 'mediaImageModels' : 'mediaVideoModels')}
              </span>
              <i aria-hidden="true" className="iconfont icon-icon_xiala ml-auto inline-flex h-3 w-3 items-center justify-center" style={{ fontSize: 12, lineHeight: 1 }} />
            </button>
          ))}
        </div>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          disabled={disabled}
          onClick={() => setIsOpen(!isOpen)}
          aria-label={i18nService.t('mediaModelPicker')}
          className={`prompt-toolbar-btn ${
            disabled ? 'opacity-50 cursor-not-allowed' : ''
          }`}
        >
          {triggerIcon}
        </button>
      )}

      {isOpen && (splitTriggers ? createPortal(
        <div
          ref={dropdownRef}
          style={dropdownStyle}
          className="w-[320px] overflow-x-hidden overflow-y-auto rounded-2xl border-[0.5px] border-[#EAEAEA] bg-white p-2 shadow-[0_4px_12px_0_rgba(0,0,0,0.08)] dark:border-border dark:bg-surface"
        >
          {renderDropdownContent()}
        </div>,
        document.body,
      ) : (
        <div
          ref={dropdownRef}
          onMouseEnter={menuEntry ? cancelMenuEntryClose : undefined}
          onMouseLeave={menuEntry ? scheduleMenuEntryClose : undefined}
          className={menuEntry
            ? 'absolute bottom-0 left-[calc(100%-1px)] z-[60] w-[320px] overflow-x-hidden overflow-y-auto rounded-2xl border-[0.5px] border-[#EAEAEA] bg-white p-2 shadow-[0_4px_12px_0_rgba(0,0,0,0.08)] dark:border-border dark:bg-surface'
            : 'absolute bottom-full left-0 z-50 mb-1 w-[360px] overflow-hidden rounded-xl border border-border bg-surface shadow-popover'}
        >
          {renderDropdownContent()}
        </div>
      ))}
      {renderHoverCard()}
    </div>
  );
};

export default MediaModelPicker;
