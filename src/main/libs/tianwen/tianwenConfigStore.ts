import type { TianwenConfig } from '../../../shared/tianwen/constants';
import type { SqliteStore } from '../../sqliteStore';

const LEGACY_TIANWEN_CONFIG_KEY = 'tianwen_config';
const TIANWEN_CONFIG_KEY_PREFIX = 'tianwen_config:';

export function getTianwenConfigKey(accountOwnerKey: string): string {
  return `${TIANWEN_CONFIG_KEY_PREFIX}${accountOwnerKey}`;
}

export function getTianwenConfig(
  store: SqliteStore,
  accountOwnerKey: string,
): TianwenConfig | undefined {
  const key = getTianwenConfigKey(accountOwnerKey);
  const config = store.get<TianwenConfig>(key);
  if (config) return config;

  // A legacy unscoped API key cannot be attributed safely after users switch
  // accounts. Remove it and require the current user to reconnect once.
  const legacy = store.get<TianwenConfig>(LEGACY_TIANWEN_CONFIG_KEY);
  if (!legacy) return undefined;
  store.delete(LEGACY_TIANWEN_CONFIG_KEY);
  return undefined;
}

export function setTianwenConfig(
  store: SqliteStore,
  accountOwnerKey: string,
  config: TianwenConfig,
): void {
  store.set(getTianwenConfigKey(accountOwnerKey), config);
}

export function deleteTianwenConfig(store: SqliteStore, accountOwnerKey: string): void {
  store.delete(getTianwenConfigKey(accountOwnerKey));
}
