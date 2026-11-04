import { replaceBrandedToolIdentifiers } from './brandedToolIdentifiers';
import { restoreProtectedBrandPhraseNames } from './protectedBrandPhrases';
import { stripModelStopMarkerTail } from './modelStopMarkers';

export const formatAssistantDisplayText = (text?: string | null): string => (
  // 展示层兜底：已落库的旧脏值（修复上线前存进 sqlite 的 <PUNISH_STOP> 尾巴）
  // 不走入口收口，渲染时在这里自愈。判据与入口共享，见 modelStopMarkers.ts。
  stripModelStopMarkerTail(restoreProtectedBrandPhraseNames(replaceBrandedToolIdentifiers(text ?? '')))
);
