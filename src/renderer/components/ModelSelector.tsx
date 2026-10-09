import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  LockClosedIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { ModelRuntimeProfile, ProviderName } from '@shared/providers';
import React from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { getProviderIcon, ProviderIconId } from '../providers/uiRegistry';
import { authService } from '../services/auth';
import { i18nService } from '../services/i18n';
import { RootState } from '../store';
import type { Model } from '../store/slices/modelSlice';
import { getModelIdentityKey, isSameModelIdentity, setSelectedModel } from '../store/slices/modelSlice';
import Modal from './common/Modal';
import { getModelSelectorModels, getServerModelCategory, SERVER_MODEL_CATEGORIES, type ServerModelCategory } from './modelSelectorModels';

interface ModelSelectorProps {
  dropdownDirection?: 'up' | 'down' | 'auto';
  /**
   * Controlled mode: the currently selected Model (or `null` for "default").
   * When provided, the component does NOT read/write Redux global state.
   */
  value?: Model | null;
  /** Controlled mode callback. `null` means the user picked "default". */
  onChange?: (model: Model | null, meta: ModelSelectorChangeMeta) => void;
  /** Show a "default" option at the top of the dropdown (controlled mode only). */
  defaultLabel?: string;
  /**
   * auto 开关行（复杂度路由）：渲染在下拉顶部、模型列表上方。on = auto（父层
   * 需同时传 selectionDimmed：列表照旧是未选中的灰，但点一下就能手选、随即翻成
   * 非 auto）；off = 手选模式。开关样式与数字员工/IM 机器人的 renderIMToggle 一致。
   */
  autoSwitch?: { on: boolean; onToggle: () => void };
  /** 禁用手选（定时任务会话）：列表项只可浏览、悬停查看，不可点选。 */
  selectionDisabled?: boolean;
  /**
   * 只置灰、不拦点击 —— auto 模式（2026-10-09 用户拍板）。
   * 视觉与 selectionDisabled 一致（未选中态），但点一下就是手选，模式随即翻成非 auto。
   * 两者必须分开：selectionDisabled 是真锁死（定时任务会话的模型由任务 payload 决定，
   * 手选只写 session.model_override、对下一轮跑什么模型毫无影响，"能点就等于骗人"），
   * 而 auto 只是"这轮还没手选过"，本来就该让人改主意。
   */
  selectionDimmed?: boolean;
  /**
   * 受控开合：传了就以它为准（内部 state 退居备用），不传 = 老行为，自己管自己。
   * 调用方（CoworkPromptInput）用它把下拉开合与自己的 UI 瞬态收口到一处。
   */
  open?: boolean;
  /** 下拉开合回调（父层用来清理"关了开关但没选模型"的 UI 瞬态）。 */
  onOpenChange?: (open: boolean) => void;
  /** Disable interaction while the selected model is being persisted. */
  disabled?: boolean;
  /** Use a denser trigger for compact toolbars. */
  compact?: boolean;
  /** Collapse the trigger to a small icon-only pill when space is tight. */
  collapsed?: boolean;
  /** Render the dropdown outside the local stacking context. */
  portal?: boolean;
  /** Align the dropdown's trailing edge with the trigger's trailing edge. */
  alignDropdownToTriggerEnd?: boolean;
  /** Override the trigger's max width while keeping the default selector behavior. */
  triggerMaxWidthClassName?: string;
  /** 数值型 max-width（px，inline style），用于"跟随可用空间连续性收窄"，优先级高于 triggerMaxWidthClassName */
  triggerMaxWidth?: number | null;
}

const DROPDOWN_MAX_HEIGHT = 380;
const DROPDOWN_WIDTH = 300;
const SERVER_DROPDOWN_WIDTH = 320;
const MODEL_ITEM_HEIGHT = 32;
const LIST_VERTICAL_PADDING = 8; // scroll container py-1
const LIST_MAX_HEIGHT = 288; // default cap for the scrollable model list (18rem)
const LIST_MIN_HEIGHT = MODEL_ITEM_HEIGHT * 3 + LIST_VERTICAL_PADDING; // never collapse below three rows
const DROPDOWN_VIEWPORT_MARGIN = 8;
const DROPDOWN_TRIGGER_GAP = 4; // matches mt-1/mb-1 and the +4 offset in portal mode
const DROPDOWN_TABS_BLOCK_HEIGHT = 49; // group tabs block: p-2 + p-0.5 + py-1.5 + leading-4 + border-b
const DROPDOWN_FOOTER_HEIGHT = 33; // current-model footer: py-2 + leading-4 + border-t
const DROPDOWN_BORDER_HEIGHT = 2;
const DROPDOWN_MIN_HEIGHT = 180;
const HOVER_CARD_WIDTH = 240;
const HOVER_CARD_GAP = 8;
const HOVER_CARD_VIEWPORT_MARGIN = 8;
const MODEL_ICON_CLASS_NAME = 'h-4 w-4';

export const ModelSelectorGroup = {
  Server: 'server',
  User: 'user',
} as const;
type ModelSelectorGroup = typeof ModelSelectorGroup[keyof typeof ModelSelectorGroup];

export interface ModelSelectorSections {
  primaryModels: Model[];
  moreModels: Model[];
}

export const partitionModelSelectorModels = (models: Model[]): ModelSelectorSections => ({
  primaryModels: models.filter(model => model.moreModel !== true),
  moreModels: models.filter(model => model.moreModel === true),
});

export const countVisibleModelSelectorRows = (
  models: Model[],
  moreModelsExpanded: boolean,
): number => {
  const sections = partitionModelSelectorModels(models);
  return sections.primaryModels.length
    + (sections.moreModels.length > 0 ? 1 : 0)
    + (moreModelsExpanded ? sections.moreModels.length : 0);
};

export const shouldRenderSelectedModelUnavailableFallback = (
  availableModelCount: number,
  selectedModel: Model | null | undefined,
  isLoggedIn: boolean,
): selectedModel is Model & { isServerModel: true } => (
  isLoggedIn
  && availableModelCount === 0
  && selectedModel?.isServerModel === true
);

export interface ModelSelectorChangeMeta {
  group: ModelSelectorGroup;
}

export const ModelAccessPromptKind = {
  AgenticNotReady: 'agentic_not_ready',
  Login: 'login',
  Subscribe: 'subscribe',
} as const;
export type ModelAccessPromptKind = typeof ModelAccessPromptKind[keyof typeof ModelAccessPromptKind];

interface ModelAccessPromptModalProps {
  promptKind: ModelAccessPromptKind;
  onClose: () => void;
  titleKey?: string;
  descriptionKey?: string;
  primaryButtonKey?: string;
  showLearnMore?: boolean;
}

export const ModelAccessPromptModal: React.FC<ModelAccessPromptModalProps> = ({
  promptKind,
  onClose,
  titleKey,
  descriptionKey,
  primaryButtonKey,
  showLearnMore = true,
}) => {
  const agenticNotReadyPrompt = promptKind === ModelAccessPromptKind.AgenticNotReady;
  const loginPrompt = promptKind === ModelAccessPromptKind.Login;
  const resolvedTitleKey = titleKey ?? (
    agenticNotReadyPrompt
      ? 'modelSelectorAgenticNotReadyTitle'
      : loginPrompt ? 'modelSelectorLoginTitle' : 'modelSelectorSubscribeTitle'
  );
  const resolvedDescriptionKey = descriptionKey ?? (
    agenticNotReadyPrompt
      ? 'serverModelAgenticNotReady'
      : loginPrompt ? 'modelSelectorLoginDesc' : 'modelSelectorSubscribeDesc'
  );
  const resolvedPrimaryButtonKey = primaryButtonKey ?? (
    agenticNotReadyPrompt
      ? 'modelSelectorAgenticNotReadyBtn'
      : loginPrompt ? 'modelSelectorLoginBtn' : 'modelSelectorSubscribeBtn'
  );

  const openSubscriptionPage = async () => {
    onClose();
    const { getPortalPricingUrl } = await import('../services/endpoints');
    await window.electron.shell.openExternal(getPortalPricingUrl());
  };

  const handlePrimary = async () => {
    if (promptKind === ModelAccessPromptKind.Login) {
      onClose();
      await authService.login();
      return;
    }
    if (promptKind === ModelAccessPromptKind.AgenticNotReady) {
      onClose();
      return;
    }
    await openSubscriptionPage();
  };

  return (
    <Modal
      onClose={onClose}
      overlayClassName="fixed inset-0 z-[10050] flex items-center justify-center modal-backdrop px-4"
      className="modal-content w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-base font-semibold leading-6 text-foreground">
            {i18nService.t(resolvedTitleKey)}
          </div>
          <div className="mt-1.5 text-sm leading-5 text-secondary">
            {i18nService.t(resolvedDescriptionKey)}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-mr-1 -mt-1 rounded-lg p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
          aria-label={i18nService.t('close')}
        >
          <XMarkIcon className="h-5 w-5" />
        </button>
      </div>
      <button
        type="button"
        onClick={() => { void handlePrimary(); }}
        className="mt-5 w-full rounded-lg bg-primary px-3 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary/90"
      >
        {i18nService.t(resolvedPrimaryButtonKey)}
      </button>
      {loginPrompt && showLearnMore && (
        <button
          type="button"
          onClick={() => { void openSubscriptionPage(); }}
          className="mt-3 w-full text-center text-sm text-secondary transition-colors hover:text-foreground"
        >
          {i18nService.t('modelSelectorLearnMore')}
        </button>
      )}
    </Modal>
  );
};

export function resolveDropdownListMaxHeight(
  availableSpace: number,
  hasGroupTabs: boolean,
  hasCurrentModelFooter: boolean,
): number {
  const chromeHeight = DROPDOWN_BORDER_HEIGHT
    + (hasGroupTabs ? DROPDOWN_TABS_BLOCK_HEIGHT : 0)
    + (hasCurrentModelFooter ? DROPDOWN_FOOTER_HEIGHT : 0);
  return Math.min(Math.max(availableSpace - chromeHeight, LIST_MIN_HEIGHT), LIST_MAX_HEIGHT);
}

export function resolveHoverCardTop(
  desiredTop: number,
  cardHeight: number,
  viewportHeight: number,
  viewportMargin = HOVER_CARD_VIEWPORT_MARGIN,
): number {
  const maxTop = Math.max(viewportMargin, viewportHeight - cardHeight - viewportMargin);
  return Math.min(Math.max(desiredTop, viewportMargin), maxTop);
}

export function isModelAgenticBlocked(
  model: Pick<Model, 'agenticReady' | 'isServerModel' | 'runtimeProfile'> | null | undefined,
): boolean {
  return model?.isServerModel === true
    && model.runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3
    && model.agenticReady !== true;
}

const MODEL_ICON_PROVIDER_HINTS: Array<{ pattern: RegExp; providerName: ProviderName | ProviderIconId }> = [
  { pattern: /doubao|豆包/i, providerName: ProviderIconId.Doubao },
  { pattern: /deepseek/i, providerName: ProviderName.DeepSeek },
  { pattern: /minimax/i, providerName: ProviderName.Minimax },
  { pattern: /kimi|moonshot/i, providerName: ProviderName.Moonshot },
  { pattern: /glm|zhipu/i, providerName: ProviderName.Zhipu },
  { pattern: /qwen|qwq|qvq/i, providerName: ProviderName.Qwen },
  { pattern: /claude|anthropic/i, providerName: ProviderName.Anthropic },
  { pattern: /gemini/i, providerName: ProviderName.Gemini },
  { pattern: /gpt|openai/i, providerName: ProviderName.OpenAI },
  { pattern: /hy3|youdao/i, providerName: ProviderName.Youdaozhiyun },
];

// 天翼云 / GLM 的 logo 是深色位图，深色模式下需要反白；其他 provider 的 logo 保留品牌色不变
const TIANYI_CLOUD_PATTERN = /天翼|tianyi|ctyun|esurfing|e-?surfing|ecloud|chinatelecom/i;
const GLM_PATTERN = /^glm/i;
const needsDarkInvert = (model: Pick<Model, 'name' | 'id' | 'iconUrl'>): boolean =>
  TIANYI_CLOUD_PATTERN.test(`${model.name} ${model.id ?? ''} ${model.iconUrl ?? ''}`)
  || GLM_PATTERN.test(`${model.name} ${model.id ?? ''}`);

const ModelSelector: React.FC<ModelSelectorProps> = ({
  dropdownDirection = 'auto',
  value,
  onChange,
  defaultLabel,
  autoSwitch,
  selectionDisabled = false,
  selectionDimmed = false,
  open,
  onOpenChange,
  disabled = false,
  compact = false,
  collapsed = false,
  portal = false,
  alignDropdownToTriggerEnd = false,
  triggerMaxWidthClassName,
  triggerMaxWidth,
}) => {
  const dispatch = useDispatch();
  const [isOpenState, setInternalOpen] = React.useState(false);
  // 受控开合：传了 open 就以 props 为准，否则自己管（老行为，既有调用方零影响）。
  const isOpen = open ?? isOpenState;
  // 内部想开/关时一并把意图报给父层 —— 受控模式下光改内部 state 是关不掉的
  //（isOpen 由 props 决定：选中模型、点空白处这些内部关闭动作会变成哑巴）。
  // 不受控时父层多数不传 onOpenChange，退化成纯内部操作。下面那个「向父层通报
  // 开合」的 effect 会因此多报一次同值，父层 setState 同值直接 bail out，无害。
  const setIsOpen = React.useCallback((next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  }, [onOpenChange]);
  const [resolvedDirection, setResolvedDirection] = React.useState<'up' | 'down'>('down');
  const [portalStyle, setPortalStyle] = React.useState<React.CSSProperties>({});
  const [listMaxHeight, setListMaxHeight] = React.useState<number>(LIST_MAX_HEIGHT);
  const [activeGroup, setActiveGroup] = React.useState<ModelSelectorGroup>(ModelSelectorGroup.Server);
  const [moreModelsExpanded, setMoreModelsExpanded] = React.useState(false);
  const [activeServerCategory, setActiveServerCategory] = React.useState<ServerModelCategory>('顶级模型');
  const containerRef = React.useRef<HTMLDivElement>(null);
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  const selectedItemRef = React.useRef<HTMLButtonElement | null>(null);
  const moreModelsSectionRef = React.useRef<HTMLDivElement>(null);
  const revealMoreModelsOnExpandRef = React.useRef(false);
  const serverModelItemRefs = React.useRef<Record<string, HTMLButtonElement | null>>({});
  const categoryRefs = React.useRef<Record<ServerModelCategory, HTMLDivElement | null>>({
    '顶级模型': null,
    '主力模型': null,
    '极速模型': null,
  });
  const isScrollingProgrammatically = React.useRef(false);
  const [isThinkingMenuOpen, setIsThinkingMenuOpen] = React.useState(false);
  const [thinkingMenuStyle, setThinkingMenuStyle] = React.useState<React.CSSProperties>({});
  const thinkingMenuRef = React.useRef<HTMLDivElement>(null);
  const hoverCloseTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hoveredModel, setHoveredModel] = React.useState<Model | null>(null);
  const [hoverCardStyle, setHoverCardStyle] = React.useState<React.CSSProperties>({});
  const [restrictedPrompt, setRestrictedPrompt] = React.useState<ModelAccessPromptKind | null>(null);
  const hoverCardRef = React.useRef<HTMLDivElement>(null);
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const controlled = onChange !== undefined;
  const globalSelectedModel = useSelector((state: RootState) => state.model.defaultSelectedModel);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const isLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const isAuthLoading = useSelector((state: RootState) => state.auth.isLoading);
  const selectedModel = controlled ? value ?? null : globalSelectedModel;
  const selectedModelKey = selectedModel ? getModelIdentityKey(selectedModel) : '';
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const { serverModels, userModels, serverModelsByCategory } = React.useMemo(
    () => getModelSelectorModels(availableModels),
    [availableModels],
  );
  const modelGroups = [
    ...(serverModels.length > 0
      ? [{ key: ModelSelectorGroup.Server, label: i18nService.t('modelGroupServer') }]
      : []),
    ...(userModels.length > 0
      ? [{ key: ModelSelectorGroup.User, label: i18nService.t('modelGroupUser') }]
      : []),
  ];
  const shouldShowGroupTabs = serverModels.length > 0;
  const isGroupAvailable = (group: ModelSelectorGroup): boolean => (
    group === ModelSelectorGroup.Server ? serverModels.length > 0 : userModels.length > 0
  );
  const getModelGroup = (model: Model | null): ModelSelectorGroup | null => {
    if (!model) return null;
    return model.isServerModel ? ModelSelectorGroup.Server : ModelSelectorGroup.User;
  };
  const selectedModelGroup = getModelGroup(selectedModel);
  const showCurrentModelFooter = shouldShowGroupTabs && selectedModel !== null && selectedModelGroup !== null;
  const getPreferredGroup = (): ModelSelectorGroup => {
    const selectedGroup = getModelGroup(selectedModel);
    if (selectedGroup && isGroupAvailable(selectedGroup)) return selectedGroup;
    return serverModels.length > 0 ? ModelSelectorGroup.Server : ModelSelectorGroup.User;
  };
  const visibleGroup = isGroupAvailable(activeGroup) ? activeGroup : getPreferredGroup();
  const visibleModels = shouldShowGroupTabs
    ? (visibleGroup === ModelSelectorGroup.Server ? serverModels : userModels)
    : availableModels;
  const visibleSections = partitionModelSelectorModels(visibleModels);
  const isActuallyRestrictedModel = (model: Model) => (
    model.accessible === false && model.providerKey !== ProviderName.LobsteraiServer
  );
  // Keep the list height identical across tabs so switching never resizes the dropdown.
  const largestGroupRowCount = Math.max(
    countVisibleModelSelectorRows(serverModels, moreModelsExpanded),
    countVisibleModelSelectorRows(userModels, moreModelsExpanded),
  ) + (defaultLabel ? 1 : 0);
  const stableListMinHeight = shouldShowGroupTabs
    ? Math.min(largestGroupRowCount * MODEL_ITEM_HEIGHT + LIST_VERTICAL_PADDING, LIST_MAX_HEIGHT)
    : undefined;
  const showSelectedModelUnavailableFallback = shouldRenderSelectedModelUnavailableFallback(
    availableModels.length,
    selectedModel,
    isLoggedIn,
  );
  const selectedModelUnavailableFallbackLogKey = showSelectedModelUnavailableFallback
    ? `${selectedModel.providerKey ?? ''}:${selectedModel.id}`
    : '';
  const selectedModelUnavailableFallbackLogKeyRef = React.useRef('');
  const triggerMaxWidthClass = triggerMaxWidthClassName ?? (compact ? 'max-w-[280px]' : 'max-w-[320px]');
  const triggerClassName = compact
    ? `h-8 gap-1.5 rounded-2xl px-2 py-[5px] ${triggerMaxWidthClass}`
    : `h-8 gap-2 rounded-2xl px-2 py-[5px] ${triggerMaxWidthClass}`;
  const triggerTextClassName = compact
    ? 'font-normal text-[13px] leading-5'
    : 'font-medium text-sm';
  const triggerIconClassName = compact ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const resolveModelIconProviderKey = (model: Model): string => {
    const providerKey = model.providerKey?.trim();
    if (providerKey && providerKey !== ProviderName.LobsteraiServer) return providerKey;

    const searchableText = `${model.name} ${model.id}`;
    return MODEL_ICON_PROVIDER_HINTS.find(({ pattern }) => pattern.test(searchableText))?.providerName
      ?? providerKey
      ?? '';
  };
  const renderProviderIcon = (model: Model): React.ReactNode => {
    const icon = getProviderIcon(resolveModelIconProviderKey(model));
    if (!React.isValidElement<{ className?: string }>(icon)) return icon;

    const existingClassName = icon.props.className ? `${icon.props.className} ` : '';
    return React.cloneElement(icon, {
      className: `${existingClassName}${MODEL_ICON_CLASS_NAME}`,
    });
  };

  const isServerGroupVisible = visibleGroup === ModelSelectorGroup.Server && serverModels.length > 0;
  const shouldRenderDropdownInPortal = portal || isServerGroupVisible;

  // 下拉打开期间禁用窗口标题栏拖拽区（-webkit-app-region: drag，见 index.css
  // 的 body.model-dropdown-open 规则）：向上弹的下拉顶部（Auto 模式行）
  // 会伸进 CoworkView 顶部 h-12 拖拽带，点击在原生输入层被窗口拖动吞掉，
  // z-index/portal 都救不了——只能临时禁 drag。选完模型/收起下拉即恢复。
  React.useEffect(() => {
    if (!isOpen) return undefined;
    document.body.classList.add('model-dropdown-open');
    return () => {
      document.body.classList.remove('model-dropdown-open');
    };
  }, [isOpen]);

  // 点击外部区域关闭下拉框
  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const isInsideTrigger = containerRef.current?.contains(target);
      const isInsideDropdown = dropdownRef.current?.contains(target);

      if (!isInsideTrigger && !isInsideDropdown) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside, true);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
    };
  }, [isOpen]);

  const resolveDirection = React.useCallback(() => {
    if (dropdownDirection !== 'auto') return dropdownDirection;
    if (!containerRef.current) return 'down';
    const rect = containerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    return spaceBelow < DROPDOWN_MAX_HEIGHT && rect.top > spaceBelow ? 'up' : 'down';
  }, [dropdownDirection]);

  const resolveListMaxHeight = React.useCallback((direction: 'up' | 'down'): number => {
    const container = containerRef.current;
    if (!container) return LIST_MAX_HEIGHT;
    const rect = container.getBoundingClientRect();
    let topBoundary = 0;
    let bottomBoundary = window.innerHeight;
    if (!portal) {
      // The in-place dropdown is clipped by overflow ancestors (e.g. the app
      // shell below the window title bar), so clamp against them as well.
      for (let el = container.parentElement; el && el !== document.body; el = el.parentElement) {
        if (window.getComputedStyle(el).overflowY === 'visible') continue;
        const ancestorRect = el.getBoundingClientRect();
        topBoundary = Math.max(topBoundary, ancestorRect.top);
        bottomBoundary = Math.min(bottomBoundary, ancestorRect.bottom);
      }
    }
    const availableSpace = (direction === 'up'
      ? rect.top - topBoundary
      : bottomBoundary - rect.bottom) - DROPDOWN_TRIGGER_GAP - DROPDOWN_VIEWPORT_MARGIN;
    return resolveDropdownListMaxHeight(availableSpace, shouldShowGroupTabs, showCurrentModelFooter);
  }, [portal, shouldShowGroupTabs, showCurrentModelFooter]);

  const updatePortalPosition = React.useCallback((direction: 'up' | 'down') => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const dropdownWidth = isServerGroupVisible ? SERVER_DROPDOWN_WIDTH : DROPDOWN_WIDTH;
    const desiredLeft = alignDropdownToTriggerEnd
      ? rect.right - dropdownWidth
      : rect.left;
    const left = Math.min(
      Math.max(desiredLeft, DROPDOWN_VIEWPORT_MARGIN),
      window.innerWidth - dropdownWidth - DROPDOWN_VIEWPORT_MARGIN
    );
    const availableHeight = direction === 'up'
      ? rect.top - DROPDOWN_VIEWPORT_MARGIN - DROPDOWN_TRIGGER_GAP
      : window.innerHeight - rect.bottom - DROPDOWN_VIEWPORT_MARGIN - DROPDOWN_TRIGGER_GAP;
    const nextStyle: React.CSSProperties = {
      left,
      position: 'fixed',
      width: dropdownWidth,
      zIndex: 10000,
      maxHeight: Math.min(
        Math.max(DROPDOWN_MIN_HEIGHT, Math.floor(availableHeight)),
        DROPDOWN_MAX_HEIGHT,
      ),
    };

    if (direction === 'up') {
      nextStyle.bottom = window.innerHeight - rect.top + DROPDOWN_TRIGGER_GAP;
    } else {
      nextStyle.top = rect.bottom + DROPDOWN_TRIGGER_GAP;
    }

    setPortalStyle(nextStyle);
  }, [alignDropdownToTriggerEnd, isServerGroupVisible]);

  React.useEffect(() => {
    if (!isOpen) return;

    setListMaxHeight(resolveListMaxHeight(resolvedDirection));
    const handlePositionUpdate = (event?: Event) => {
      // Scrolls inside the dropdown itself (e.g. the model list) do not move the trigger.
      if (event && event.target instanceof Node && dropdownRef.current?.contains(event.target)) return;
      if (shouldRenderDropdownInPortal) updatePortalPosition(resolvedDirection);
      setListMaxHeight(resolveListMaxHeight(resolvedDirection));
    };
    window.addEventListener('resize', handlePositionUpdate);
    window.addEventListener('scroll', handlePositionUpdate, true);

    return () => {
      window.removeEventListener('resize', handlePositionUpdate);
      window.removeEventListener('scroll', handlePositionUpdate, true);
    };
  }, [isOpen, resolvedDirection, shouldRenderDropdownInPortal, updatePortalPosition, resolveListMaxHeight]);

  React.useLayoutEffect(() => {
    if (!isOpen || !selectedModelKey || isServerGroupVisible) return;

    const scrollContainer = scrollContainerRef.current;
    const selectedItem = selectedItemRef.current;
    if (!scrollContainer || !selectedItem || !scrollContainer.contains(selectedItem)) return;

    const containerRect = scrollContainer.getBoundingClientRect();
    const selectedRect = selectedItem.getBoundingClientRect();
    const selectedOffsetTop = selectedRect.top - containerRect.top + scrollContainer.scrollTop;
    const targetScrollTop = selectedOffsetTop - ((scrollContainer.clientHeight - selectedItem.offsetHeight) / 2);
    const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
    scrollContainer.scrollTop = Math.min(Math.max(0, targetScrollTop), maxScrollTop);
  }, [isOpen, selectedModelKey, visibleGroup, visibleModels.length, isServerGroupVisible, listMaxHeight]);

  React.useEffect(() => {
    if (!isOpen || !isServerGroupVisible || !selectedModel) return;

    const selectedCategory = getServerModelCategory(selectedModel);
    if (selectedCategory) {
      setActiveServerCategory(selectedCategory);
    }

    const timer = setTimeout(() => {
      const selectedItem = serverModelItemRefs.current[getModelIdentityKey(selectedModel)];
      const scrollContainer = scrollContainerRef.current;
      if (!selectedItem || !scrollContainer || !scrollContainer.contains(selectedItem)) return;

      isScrollingProgrammatically.current = true;
      selectedItem.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => {
        isScrollingProgrammatically.current = false;
      }, 800);
    }, 100);

    return () => clearTimeout(timer);
  }, [isOpen, isServerGroupVisible, selectedModel]);

  React.useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer || !isOpen || !isServerGroupVisible) return;

    let scrollTimeout: ReturnType<typeof setTimeout> | undefined;
    const handleScroll = () => {
      if (isScrollingProgrammatically.current) return;
      if (scrollTimeout) clearTimeout(scrollTimeout);

      scrollTimeout = setTimeout(() => {
        const containerRect = scrollContainer.getBoundingClientRect();
        let closestCategory: ServerModelCategory | null = null;
        let minDistance = Infinity;

        for (const category of SERVER_MODEL_CATEGORIES) {
          const categoryElement = categoryRefs.current[category];
          if (!categoryElement) continue;

          const rect = categoryElement.getBoundingClientRect();
          const distance = Math.abs(rect.top - containerRect.top);
          if (distance < minDistance && rect.top <= containerRect.top + 50) {
            minDistance = distance;
            closestCategory = category;
          }
        }

        if (closestCategory) {
          setActiveServerCategory(closestCategory);
        }
      }, 100);
    };

    scrollContainer.addEventListener('scroll', handleScroll);
    return () => {
      scrollContainer.removeEventListener('scroll', handleScroll);
      if (scrollTimeout) clearTimeout(scrollTimeout);
    };
  }, [isOpen, isServerGroupVisible]);

  React.useLayoutEffect(() => {
    if (!isOpen || !moreModelsExpanded || !revealMoreModelsOnExpandRef.current) return;

    const scrollContainer = scrollContainerRef.current;
    const moreModelsSection = moreModelsSectionRef.current;
    if (!scrollContainer || !moreModelsSection) return;
    revealMoreModelsOnExpandRef.current = false;

    const containerRect = scrollContainer.getBoundingClientRect();
    const sectionRect = moreModelsSection.getBoundingClientRect();
    const sectionTop = sectionRect.top - containerRect.top + scrollContainer.scrollTop;
    const sectionBottom = sectionTop + sectionRect.height;
    const viewportTop = scrollContainer.scrollTop;
    const viewportBottom = viewportTop + scrollContainer.clientHeight;
    if (sectionTop >= viewportTop && sectionBottom <= viewportBottom) return;

    const targetScrollTop = sectionRect.height <= scrollContainer.clientHeight
      ? sectionBottom - scrollContainer.clientHeight
      : sectionTop;
    const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
    scrollContainer.scrollTop = Math.min(Math.max(0, targetScrollTop), maxScrollTop);
  }, [isOpen, moreModelsExpanded]);

  const toggleOpen = () => {
    if (disabled) return;
    if (!isOpen) {
      const nextDirection = resolveDirection();
      setResolvedDirection(nextDirection);
      setListMaxHeight(resolveListMaxHeight(nextDirection));
      if (shouldRenderDropdownInPortal) {
        updatePortalPosition(nextDirection);
      }
      const preferredGroup = getPreferredGroup();
      setActiveGroup(preferredGroup);
      setMoreModelsExpanded(
        selectedModel?.moreModel === true && getModelGroup(selectedModel) === preferredGroup,
      );
      setIsOpen(true);
    } else {
      setIsOpen(false);
    }
  };

  const handleModelSelect = (model: Model | null) => {
    if (disabled) return;
    if (selectionDisabled) return;
    if (isModelAgenticBlocked(model)) {
      setRestrictedPrompt(ModelAccessPromptKind.AgenticNotReady);
      setHoveredModel(null);
      setIsOpen(false);
      return;
    }
    if (model && isActuallyRestrictedModel(model)) {
      setRestrictedPrompt(isLoggedIn ? ModelAccessPromptKind.Subscribe : ModelAccessPromptKind.Login);
      setHoveredModel(null);
      setIsOpen(false);
      return;
    }
    if (controlled) {
      onChange(model, { group: getModelGroup(model) ?? visibleGroup });
    } else if (model) {
      dispatch(setSelectedModel({ agentId: currentAgentId, model }));
    }
    setRestrictedPrompt(null);
    setIsOpen(false);
  };

  React.useEffect(() => {
    if (!isOpen) {
      setHoveredModel(null);
    }
  }, [isOpen]);

  // 只在开合真正变化时报一次（父层传 inline 回调也不会重复触发）。
  const lastReportedOpenRef = React.useRef<boolean | null>(null);
  React.useEffect(() => {
    if (lastReportedOpenRef.current === isOpen) return;
    lastReportedOpenRef.current = isOpen;
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);

  React.useEffect(() => {
    if (
      isOpen
      && selectedModel?.moreModel === true
      && selectedModelGroup === visibleGroup
    ) {
      setMoreModelsExpanded(true);
    }
  }, [isOpen, selectedModel?.moreModel, selectedModelGroup, visibleGroup]);

  React.useLayoutEffect(() => {
    if (!hoveredModel || !hoverCardRef.current) return;

    const cardRect = hoverCardRef.current.getBoundingClientRect();
    const currentTop = typeof hoverCardStyle.top === 'number'
      ? hoverCardStyle.top
      : cardRect.top;
    const nextTop = resolveHoverCardTop(currentTop, cardRect.height, window.innerHeight);

    if (Math.abs(nextTop - currentTop) < 0.5) return;
    setHoverCardStyle(style => ({ ...style, top: nextTop }));
  }, [hoveredModel, hoverCardStyle.top]);

  React.useLayoutEffect(() => {
    if (!isThinkingMenuOpen || !thinkingMenuRef.current) return;
    const menuRect = thinkingMenuRef.current.getBoundingClientRect();
    const nextTop = resolveHoverCardTop(
      menuRect.top,
      menuRect.height,
      window.innerHeight,
    );
    if (Math.abs(nextTop - menuRect.top) < 0.5) return;
    setThinkingMenuStyle(style => ({ ...style, top: nextTop }));
  }, [isThinkingMenuOpen, thinkingMenuStyle.left]);

  React.useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (isThinkingMenuOpen) {
        setIsThinkingMenuOpen(false);
      } else {
        setIsOpen(false);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, isThinkingMenuOpen]);

  React.useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
  }, []);

  React.useEffect(() => {
    if (!showSelectedModelUnavailableFallback) {
      selectedModelUnavailableFallbackLogKeyRef.current = '';
      return;
    }
    if (selectedModelUnavailableFallbackLogKeyRef.current === selectedModelUnavailableFallbackLogKey) {
      return;
    }
    selectedModelUnavailableFallbackLogKeyRef.current = selectedModelUnavailableFallbackLogKey;
    const message = `preserving stale server model display while authenticated model list is empty: ${selectedModelUnavailableFallbackLogKey}`;
    console.debug(`[ModelSelector] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('debug', 'ModelSelector', message);
    } catch {
      // Diagnostics only.
    }
  }, [
    selectedModelUnavailableFallbackLogKey,
    showSelectedModelUnavailableFallback,
  ]);
  // 如果没有可用模型，显示提示
  if (availableModels.length === 0) {
    if (showSelectedModelUnavailableFallback) {
      return (
        <div ref={containerRef} className="relative cursor-wait">
          <button
            type="button"
            disabled
            aria-disabled="true"
            className={`flex min-w-0 items-center overflow-hidden text-foreground transition-colors disabled:cursor-wait disabled:opacity-70 ${triggerClassName}`}
          >
            <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-secondary [&_svg]:h-3.5 [&_svg]:w-3.5">
              {renderProviderIcon(selectedModel)}
            </span>
            <span className={`${triggerTextClassName} min-w-0 truncate`}>{selectedModel.name}</span>
            <ChevronDownIcon className={`${triggerIconClassName} shrink-0 dark:text-claude-darkTextSecondary text-claude-textSecondary`} />
          </button>
        </div>
      );
    }

    // 已登录且仍在恢复登录态/拉服务端清单：此时的"空"是暂时的，别让用户照
    // 着"请先在设置中配置模型"去设置里找。启动早期的空列表曾持续到分钟级
    // （平台 modellist 偶发超时），现在主进程有清单缓存兜底，这段只在首次
    // 启动、平台接口不通且没有任何缓存时命中。
    if (isLoggedIn && isAuthLoading) {
      return (
        <div className="px-3 py-1.5 rounded-xl bg-surface text-secondary text-sm">
          {i18nService.t('modelSelectorModelsLoading')}
        </div>
      );
    }

    return (
      <div className="px-3 py-1.5 rounded-xl bg-surface text-secondary text-sm">
        {i18nService.t('modelSelectorNoModels')}
      </div>
    );
  }

  const dropdownPositionClass = resolvedDirection === 'up'
    ? 'bottom-full mb-1'
    : 'top-full mt-1';
  const dropdownAlignmentClass = alignDropdownToTriggerEnd ? 'right-0' : 'left-0';

  const isSelected = (model: Model): boolean => {
    if (!selectedModel) return false;
    return isSameModelIdentity(model, selectedModel);
  };
  const triggerMaxWidthClassNameOrDefault = triggerMaxWidthClassName ?? (compact ? 'max-w-[280px]' : 'max-w-[320px]');
  const triggerBodyClassName = collapsed
    ? 'h-8 w-8 shrink-0 justify-center rounded-lg'
    : triggerClassName;

  const handleModelHover = (model: Model, event: React.MouseEvent<HTMLButtonElement>) => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    const itemRect = event.currentTarget.getBoundingClientRect();
    hoverTimerRef.current = setTimeout(() => {
      const dropdownEl = dropdownRef.current;
      if (!dropdownEl) return;
      const dropdownRect = dropdownEl.getBoundingClientRect();
      const spaceLeft = dropdownRect.left;
      const style: React.CSSProperties = {
        position: 'fixed',
        top: itemRect.top,
        zIndex: 10001,
      };
      if (spaceLeft >= HOVER_CARD_WIDTH + HOVER_CARD_GAP) {
        style.right = window.innerWidth - dropdownRect.left + HOVER_CARD_GAP;
      } else {
        style.left = dropdownRect.right + HOVER_CARD_GAP;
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

  const renderModelItem = (model: Model) => {
    const selected = isSelected(model);
    const agenticBlocked = isModelAgenticBlocked(model);
    const restricted = isActuallyRestrictedModel(model);
    const blocked = restricted || agenticBlocked;

    return (
      <button
        ref={selected ? selectedItemRef : undefined}
        type="button"
        key={getModelIdentityKey(model)}
        onClick={() => { if (selectionDisabled) return; handleModelSelect(model); }}
        onMouseEnter={(e) => handleModelHover(model, e)}
        onMouseLeave={handleModelHoverEnd}
        aria-disabled={blocked || selectionDisabled}
        className={`flex h-8 w-full items-center gap-2 px-2 py-1.5 text-left text-black transition-colors dark:text-claude-darkText ${
          selectionDisabled
            ? 'cursor-not-allowed opacity-50'
            : selectionDimmed
              ? 'cursor-pointer opacity-50'
              : blocked
              ? 'cursor-pointer opacity-60 hover:bg-[rgba(225,227,232,0.5)] dark:hover:bg-claude-darkSurfaceHover'
              : selected
                ? 'bg-[#E1E3E8] dark:bg-[#212C46]'
                : 'hover:bg-[rgba(225,227,232,0.5)] dark:hover:bg-claude-darkSurfaceHover'
        }`}
      >
        {renderModelIcon(model)}
        <span className={`min-w-0 truncate text-sm leading-5 ${selected ? 'font-medium' : 'font-normal'}`}>
          {model.name}
        </span>
        {model.costMultiplier != null && model.costMultiplier > 0 && (
          <span className="shrink-0 whitespace-nowrap text-xs text-[#868686] dark:text-claude-darkTextSecondary">
            {model.costMultiplier}x
          </span>
        )}
        <span className="flex-1" />
        {model.supportsImage && (
          <span className="shrink-0 rounded-md bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium leading-none text-secondary">
            {i18nService.t('modelSupportsImageInputBadge')}
          </span>
        )}
        {agenticBlocked && (
          <span className="flex shrink-0 items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300">
            <ClockIcon className="h-3 w-3" />
            {i18nService.t('modelSelectorAgenticVerifyingBadge')}
          </span>
        )}
        {restricted && !agenticBlocked && (
          <LockClosedIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
        )}
        {selected && !blocked && (
          <CheckIcon className="h-4 w-4 shrink-0 text-primary" strokeWidth={2.5} />
        )}
      </button>
    );
  };

  const renderModelRows = (models: Model[]) => {
    const accessibleModels = models.filter(model => model.accessible !== false);
    const restrictedModels = models.filter(model => model.accessible === false);
    return (
      <>
        {accessibleModels.map(renderModelItem)}
        {restrictedModels.length > 0 && (
          <div>{restrictedModels.map(renderModelItem)}</div>
        )}
      </>
    );
  };

  const renderMoreModelsSection = () => {
    if (visibleSections.moreModels.length === 0) return null;
    const handleToggle = () => {
      const nextExpanded = !moreModelsExpanded;
      revealMoreModelsOnExpandRef.current = nextExpanded;
      setMoreModelsExpanded(nextExpanded);
    };
    return (
      <div ref={moreModelsSectionRef}>
        <button
          type="button"
          aria-expanded={moreModelsExpanded}
          onClick={handleToggle}
          className="flex h-8 w-full items-center justify-between rounded-lg bg-surface-raised px-2 py-1.5 text-left text-[13px] font-semibold leading-5 text-foreground transition-colors hover:bg-surface-hover"
        >
          <span>{i18nService.t('modelSelectorMoreModels')}</span>
          <ChevronDownIcon
            className={`h-4 w-4 shrink-0 text-secondary transition-transform ${moreModelsExpanded ? 'rotate-180' : ''}`}
          />
        </button>
        {moreModelsExpanded && renderModelRows(visibleSections.moreModels)}
      </div>
    );
  };

  const renderModelIcon = (model: Model) => (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center text-secondary">
      {model.iconUrl || model.iconUrlDark ? (
        <>
          <img
            src={model.iconUrl || model.iconUrlDark}
            alt={model.name}
            className="h-5 w-5 rounded object-cover dark:hidden"
          />
          <img
            src={model.iconUrlDark || model.iconUrl}
            alt=""
            aria-hidden="true"
            className={`hidden h-5 w-5 rounded object-cover dark:block ${!model.iconUrlDark && needsDarkInvert(model) ? 'brightness-0 invert' : ''}`}
          />
        </>
      ) : (
        renderProviderIcon(model)
      )}
    </span>
  );

  const renderServerModelItem = (model: Model) => {
    const selected = isSelected(model);
    const restricted = model.accessible === false;

    return (
      <div key={getModelIdentityKey(model)}>
        <button
          ref={(el) => {
            serverModelItemRefs.current[getModelIdentityKey(model)] = el;
            if (selected) {
              selectedItemRef.current = el;
            }
          }}
          type="button"
          onClick={() => { if (selectionDisabled) return; handleModelSelect(model); }}
          onMouseEnter={(event) => handleModelHover(model, event)}
          onMouseLeave={handleModelHoverEnd}
          aria-disabled={restricted || selectionDisabled}
          className={`group flex h-8 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
            selectionDisabled
              ? 'cursor-not-allowed opacity-50'
              : selectionDimmed
                ? 'cursor-pointer opacity-50'
                : restricted
                ? 'cursor-pointer opacity-60 hover:bg-[rgba(225,227,232,0.5)] dark:hover:bg-claude-darkSurfaceHover'
                : selected
                  ? 'bg-[#E1E3E8] dark:bg-[#212C46]'
                  : 'hover:bg-[rgba(225,227,232,0.5)] dark:hover:bg-claude-darkSurfaceHover'
          }`}
        >
          {renderModelIcon(model)}
          <span className="min-w-0 flex-1 truncate text-sm leading-5 text-black dark:text-claude-darkText">
            {model.name}
          </span>
          {(model.priceIndex ?? model.costMultiplier) != null && (
            <span className="shrink-0 whitespace-nowrap text-xs leading-4 text-[#868686] dark:text-claude-darkTextSecondary">
              {model.priceIndex ?? model.costMultiplier}x
            </span>
          )}
          {restricted && (
            <LockClosedIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
          )}
        </button>
      </div>
    );
  };

  const renderServerCategoryDivider = (category: ServerModelCategory) => (
    <div className="flex h-6 items-center px-2 py-0.5 text-[13px] leading-5 text-[#868686] dark:text-claude-darkTextSecondary">
      {category}
    </div>
  );

  const renderEmptyServerCategory = () => (
    <div className="flex h-8 items-center px-2 text-xs leading-4 text-[#868686] dark:text-claude-darkTextSecondary">
      企业暂未开通
    </div>
  );

  const handleServerCategoryClick = (category: ServerModelCategory) => {
    setActiveServerCategory(category);
    const categoryElement = categoryRefs.current[category];
    const scrollContainer = scrollContainerRef.current;
    if (!categoryElement || !scrollContainer) return;

    const containerRect = scrollContainer.getBoundingClientRect();
    const categoryRect = categoryElement.getBoundingClientRect();
    const targetScrollTop = categoryRect.top - containerRect.top + scrollContainer.scrollTop;
    const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);

    isScrollingProgrammatically.current = true;
    scrollContainer.scrollTo({
      top: Math.min(Math.max(0, targetScrollTop), maxScrollTop),
      behavior: 'smooth',
    });
    setTimeout(() => {
      isScrollingProgrammatically.current = false;
    }, 800);
  };

  const renderServerCategoryTabs = () => (
    <div className={`flex h-8 shrink-0 items-center gap-0.5 rounded-lg bg-[#F5F6F7] p-0.5 dark:bg-claude-darkSurfaceHover ${autoSwitch ? 'mt-2' : ''}`}>
      {SERVER_MODEL_CATEGORIES.map(category => {
        const active = activeServerCategory === category;
        return (
          <button
            type="button"
            key={category}
            role="tab"
            aria-selected={active}
            onMouseDown={(event) => {
              event.preventDefault();
              handleServerCategoryClick(category);
            }}
            onClick={(event) => {
              if (event.detail === 0) {
                handleServerCategoryClick(category);
              }
            }}
            className={`flex h-7 w-[98.67px] min-w-0 cursor-pointer select-none items-center justify-center rounded-md px-2 text-[13px] leading-5 transition-colors [-webkit-app-region:no-drag] ${
              active ? 'bg-white font-semibold text-black shadow-sm dark:bg-claude-darkSurface dark:text-white' : 'font-normal text-[#585858] hover:text-black dark:text-claude-darkTextSecondary dark:hover:text-claude-darkText'
            }`}
          >
            <span className="pointer-events-none truncate">{category}</span>
          </button>
        );
      })}
    </div>
  );

  const renderServerModelList = () => (
    <div
      ref={scrollContainerRef}
      className="model-selector-scroll mt-3 min-h-0 flex-1 overflow-y-auto bg-white dark:bg-claude-darkSurface"
    >
      {SERVER_MODEL_CATEGORIES.map(category => (
        <div
          key={category}
          ref={(el) => { categoryRefs.current[category] = el; }}
          className="mb-3 last:mb-0"
        >
          {renderServerCategoryDivider(category)}
          {serverModelsByCategory[category].length > 0
            ? serverModelsByCategory[category].map(renderServerModelItem)
            : renderEmptyServerCategory()}
        </div>
      ))}
    </div>
  );

  const renderHoverCard = () => {
    if (!hoveredModel) return null;
    const multiplier = hoveredModel.priceIndex ?? hoveredModel.costMultiplier;
    const card = (
      <div
        ref={hoverCardRef}
        style={hoverCardStyle}
        className="pointer-events-none w-[240px] rounded-2xl border-[0.5px] border-[#EBEBEB] bg-white p-4 shadow-[0_4px_12px_rgba(0,0,0,0.08)] dark:border-claude-darkBorder dark:bg-claude-darkSurface"
      >
        <div className="text-sm font-medium leading-5 text-black dark:text-claude-darkText">{hoveredModel.name}</div>
        {hoveredModel.description && (
          <div className="mt-1 text-xs leading-[18px] text-[#585858] dark:text-claude-darkTextSecondary">{hoveredModel.description}</div>
        )}
        {isModelAgenticBlocked(hoveredModel) && (
          <div className="mt-2 rounded-lg bg-amber-500/10 px-2 py-1.5 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
            {i18nService.t('serverModelAgenticNotReady')}
          </div>
        )}
        {multiplier != null && multiplier > 0 && (
          <div className="mt-3 border-t border-[#EBEBEB] pt-3 dark:border-claude-darkBorder">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] leading-5 text-black dark:text-claude-darkText">
                {i18nService.t('modelConsumptionSpeedLabel')}
              </span>
              <span className="text-xs leading-4 text-[#868686] dark:text-claude-darkTextSecondary">
                {i18nService.t('modelMultiplierValue').replace('{value}', String(multiplier))}
              </span>
            </div>
          </div>
        )}
        {(hoveredModel.supportsImage || hoveredModel.supportsThinking) && (
          <div className="mt-3 space-y-2">
            {hoveredModel.supportsThinking && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13px] leading-5 text-black dark:text-claude-darkText">
                  {i18nService.t('modelThinkingIntensityLabel')}
                </span>
                <span className="text-xs leading-4 text-[#868686] dark:text-claude-darkTextSecondary">
                  {i18nService.t('modelSupportsThinkingBadge')}
                </span>
              </div>
            )}
            {hoveredModel.supportsImage && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13px] leading-5 text-black dark:text-claude-darkText">
                  {i18nService.t('modelFeatureLabel')}
                </span>
                <span className="text-xs leading-4 text-[#868686] dark:text-claude-darkTextSecondary">
                  {i18nService.t('modelSupportsImageInputBadge')}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    );
    return createPortal(card, document.body);
  };

  const renderGroupTabs = () => (
    <div className="border-b border-border/60 p-2">
      <div className="flex rounded-lg bg-surface-raised p-0.5" role="tablist" aria-label={i18nService.t('model')}>
        {modelGroups.map(group => {
          const active = visibleGroup === group.key;
          return (
            <button
              type="button"
              key={group.key}
              role="tab"
              aria-selected={active}
              onClick={() => {
                setActiveGroup(group.key);
                setMoreModelsExpanded(
                  selectedModel?.moreModel === true && getModelGroup(selectedModel) === group.key,
                );
              }}
              className={`flex min-w-0 flex-1 items-center justify-center rounded-md px-2 py-1.5 text-[12px] leading-4 transition-colors ${
                active
                  ? 'bg-surface font-semibold text-foreground shadow-sm'
                  : 'font-medium text-secondary hover:text-foreground'
              }`}
            >
              <span className="truncate">{group.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderCurrentModelFooter = () => {
    if (!showCurrentModelFooter || !selectedModel || !selectedModelGroup) return null;
    const inOtherGroup = selectedModelGroup !== visibleGroup;
    return (
      <button
        type="button"
        onClick={() => setActiveGroup(selectedModelGroup)}
        className="flex w-full items-center gap-1.5 border-t border-border/60 px-3 py-2 text-left transition-colors hover:bg-surface-raised"
      >
        <span className="shrink-0 text-[11px] leading-4 text-secondary">
          {i18nService.t('modelSelectorCurrentModel')}
        </span>
        <span className="min-w-0 truncate text-[12px] font-medium leading-4 text-foreground">
          {selectedModel.name}
        </span>
        {inOtherGroup && <ChevronRightIcon className="ml-auto h-3 w-3 shrink-0 text-secondary" />}
      </button>
    );
  };

  const renderRestrictedPrompt = () => {
    if (!restrictedPrompt) return null;
    return (
      <ModelAccessPromptModal
        promptKind={restrictedPrompt}
        onClose={() => setRestrictedPrompt(null)}
      />
    );
  };

  // Auto 模式行位于下拉顶部；与普通模型选项一致，仅在选中时显示确认标记。
  const renderAutoSwitchRow = () => autoSwitch && (
    <button
      type="button"
      role="switch"
      aria-checked={autoSwitch.on}
      aria-label={i18nService.t('modelAutoModeLabel')}
      onClick={autoSwitch.onToggle}
      className="flex h-8 w-full shrink-0 items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left text-[13px] font-medium leading-5 text-[#181818] transition-colors hover:bg-[rgba(225,227,232,0.5)] dark:text-claude-darkText dark:hover:bg-claude-darkSurfaceHover"
    >
      <span className="flex min-w-0 items-center gap-2">
        <i
          aria-hidden="true"
          className="iconfont icon-Nw_icon_zidongmoshi inline-flex h-4 w-4 shrink-0 items-center justify-center"
          style={{ fontSize: 16, lineHeight: 1 }}
        />
        <span className="min-w-0 truncate">{i18nService.t('modelAutoModeLabel')}</span>
      </span>
      {autoSwitch.on && (
        <CheckIcon className="h-4 w-4 shrink-0 text-[#7C3AED]" strokeWidth={2.5} aria-hidden="true" />
      )}
    </button>
  );

  const dropdown = isOpen ? (
    <div
      ref={dropdownRef}
      style={shouldRenderDropdownInPortal ? portalStyle : undefined}
      className={`${shouldRenderDropdownInPortal ? '' : `absolute ${dropdownPositionClass} ${dropdownAlignmentClass}`} ${isServerGroupVisible ? 'h-[380px] w-[320px] p-2' : 'w-[300px]'} z-50 flex flex-col overflow-hidden rounded-2xl border-[0.5px] border-[#EBEBEB] bg-surface shadow-[0_4px_12px_rgba(0,0,0,0.08)] popover-enter dark:border-claude-darkBorder`}
    >
      {renderAutoSwitchRow()}
      {isServerGroupVisible ? (
        <>
          {renderServerCategoryTabs()}
          {renderServerModelList()}
          {userModels.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveGroup(ModelSelectorGroup.User)}
              className="flex w-full shrink-0 items-center justify-between border-t border-border/60 px-3 py-2 text-left text-[12px] font-medium leading-4 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              <span>{i18nService.t('modelGroupUser')}</span>
              <ChevronRightIcon className="h-3 w-3 shrink-0" />
            </button>
          )}
        </>
      ) : (
        <>
          {shouldShowGroupTabs && renderGroupTabs()}
          <div
            ref={scrollContainerRef}
            style={{
              maxHeight: listMaxHeight,
              minHeight: stableListMinHeight !== undefined
                ? Math.min(stableListMinHeight, listMaxHeight)
                : undefined,
            }}
            className="model-selector-scroll overflow-y-auto py-1"
          >
            {defaultLabel && !autoSwitch && (
              <button
                type="button"
                onClick={() => handleModelSelect(null)}
                className={`w-full px-3 py-2 text-left dark:text-claude-darkText text-claude-text flex items-center justify-between gap-2 transition-colors ${
                  !selectedModel
                    ? 'bg-primary/10 dark:bg-primary/15'
                    : 'dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover'
                }`}
              >
                <span className={`truncate text-[13px] leading-5 ${!selectedModel ? 'font-medium' : 'font-normal'}`}>{defaultLabel}</span>
                {!selectedModel && <CheckIcon className="h-4 w-4 shrink-0 text-primary" strokeWidth={2.5} />}
              </button>
            )}
            {renderModelRows(visibleSections.primaryModels)}
            {renderMoreModelsSection()}
          </div>
          {renderCurrentModelFooter()}
        </>
      )}
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={`relative min-w-0 ${disabled ? 'cursor-wait' : 'cursor-pointer'}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={toggleOpen}
        className={`flex shrink-0 items-center text-[#181818] transition-[max-width,color,background-color] duration-400 ease-out hover:bg-[rgba(225,227,232,0.5)] disabled:cursor-wait disabled:opacity-70 dark:text-claude-darkText dark:hover:bg-claude-darkSurfaceHover ${collapsed ? triggerBodyClassName : `${triggerClassName} ${triggerMaxWidthClassNameOrDefault}`} ${isOpen ? 'bg-[rgba(225,227,232,0.5)] dark:bg-claude-darkSurfaceHover' : ''}`}
        style={triggerMaxWidth != null ? { maxWidth: triggerMaxWidth } : undefined}
      >
        {(selectedModel?.iconUrl || selectedModel?.iconUrlDark) && (
          <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
            <img
              src={selectedModel.iconUrl || selectedModel.iconUrlDark}
              alt={selectedModel.name}
              className="h-3.5 w-3.5 rounded-full object-cover dark:hidden"
            />
            <img
              src={selectedModel.iconUrlDark || selectedModel.iconUrl}
              alt=""
              aria-hidden="true"
              className={`hidden h-3.5 w-3.5 rounded-full object-cover dark:block ${!selectedModel.iconUrlDark && needsDarkInvert(selectedModel) ? 'brightness-0 invert' : ''}`}
            />
          </span>
        )}
        {collapsed && !selectedModel?.iconUrl && !selectedModel?.iconUrlDark && (
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-surface-raised text-[10px] font-medium uppercase">
            {(selectedModel?.name ?? defaultLabel ?? '?').charAt(0)}
          </span>
        )}
        {collapsed ? null : (
          <>
            {/* auto（defaultLabel）态文字与工具栏图标同色（prompt-toolbar-btn
                的 --lobster-text-secondary）；手选模型名保持前景色。 */}
            <span className={`${triggerTextClassName} min-w-0 truncate ${!selectedModel ? 'text-secondary' : ''}`}>{selectedModel?.name ?? defaultLabel ?? ''}</span>
            {isModelAgenticBlocked(selectedModel) && (
              <ClockIcon
                className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-300"
                aria-label={i18nService.t('serverModelAgenticNotReady')}
              />
            )}
            <ChevronDownIcon className={`${triggerIconClassName} shrink-0 dark:text-claude-darkTextSecondary text-claude-textSecondary`} />
          </>
        )}
      </button>

      {shouldRenderDropdownInPortal && dropdown ? createPortal(dropdown, document.body) : dropdown}
      {renderHoverCard()}
      {renderRestrictedPrompt()}
    </div>
  );
};

export default ModelSelector;
