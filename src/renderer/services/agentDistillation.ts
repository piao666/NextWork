import { useSyncExternalStore } from 'react';

import { type DistillationResult } from '../../shared/agentDistillation/contracts';
import { store } from '../store';
import { agentService } from './agent';
import { DistillationJobsFeed, EMPTY_DISTILLATION_JOBS } from './distillationJobsFeed';
import { i18nService } from './i18n';
import { skillService } from './skill';

export async function unwrapDistillation<Result>(request: Promise<DistillationResult<Result>>): Promise<Result> {
  const result = await request;
  if (!result.success) throw new Error(`${i18nService.t(`distillation.error.${result.errorCode}`)}${result.detail ? ` (${result.detail})` : ''}`);
  return result.value;
}

const jobsFeed = new DistillationJobsFeed({
  load: () => unwrapDistillation(window.electron.agents.distillation.list()),
  onSucceeded: () => {
    void agentService.loadAgents();
    void skillService.loadSkills();
  },
  errorMessage: reason => reason instanceof Error ? reason.message : i18nService.t('distillation.error.model_failed'),
});

const syncAccount = () => {
  const { auth, login } = store.getState();
  const user = login.userInfo;
  jobsFeed.setScope(login.isLoggedIn && user
    ? JSON.stringify([auth.accountGeneration, user.id, user.phone, user.username, user.enterpriseId, user.deptId]) : null);
};
syncAccount();
const unsubscribeAccount = store.subscribe(syncAccount);
if (import.meta.hot) import.meta.hot.dispose(() => { unsubscribeAccount(); jobsFeed.destroy(); });

const subscribeDisabled = () => () => {};
const getDisabledSnapshot = () => EMPTY_DISTILLATION_JOBS;

export function useDistillationJobs(enabled = true) {
  const snapshot = useSyncExternalStore(enabled ? jobsFeed.subscribe : subscribeDisabled,
    enabled ? jobsFeed.getSnapshot : getDisabledSnapshot, getDisabledSnapshot);
  return { ...snapshot, refresh: jobsFeed.refreshAfterMutation };
}
