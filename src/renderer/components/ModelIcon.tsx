import React from 'react';

import { getProviderIcon, resolveModelIconProviderKey } from '../providers/uiRegistry';
import type { Model } from '../store/slices/modelSlice';

const TIANYI_CLOUD_PATTERN = /天翼|tianyi|ctyun|esurfing|e-?surfing|ecloud|chinatelecom/i;
const GLM_PATTERN = /^glm/i;

export const needsDarkInvert = (model: Pick<Model, 'name' | 'id' | 'iconUrl'>): boolean =>
  TIANYI_CLOUD_PATTERN.test(`${model.name} ${model.id ?? ''} ${model.iconUrl ?? ''}`)
  || GLM_PATTERN.test(`${model.name} ${model.id ?? ''}`);

const ModelIcon: React.FC<{ model: Model; monochromeFallback?: boolean }> = ({ model, monochromeFallback = false }) => {
  const providerIcon = getProviderIcon(resolveModelIconProviderKey(model));
  const fallbackIcon = React.isValidElement<{ className?: string }>(providerIcon)
    ? React.cloneElement(providerIcon, { className: `${providerIcon.props.className ?? ''} h-4 w-4 shrink-0` })
    : providerIcon;

  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center text-secondary">
      {model.iconUrl || model.iconUrlDark ? (
        <>
          <img
            src={model.iconUrl || model.iconUrlDark}
            alt={model.name}
            className="h-4 w-4 rounded object-cover dark:hidden"
          />
          <img
            src={model.iconUrlDark || model.iconUrl}
            alt=""
            aria-hidden="true"
            className={`hidden h-4 w-4 rounded object-cover dark:block ${!model.iconUrlDark && needsDarkInvert(model) ? 'brightness-0 invert' : ''}`}
          />
        </>
      ) : monochromeFallback ? (
        <span className="inline-flex h-4 w-4 items-center justify-center brightness-0 dark:invert">
          {fallbackIcon}
        </span>
      ) : fallbackIcon}
    </span>
  );
};

export default ModelIcon;
