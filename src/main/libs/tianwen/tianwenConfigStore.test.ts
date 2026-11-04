import { describe, expect, test } from 'vitest';

import type { TianwenConfig } from '../../../shared/tianwen/constants';
import type { SqliteStore } from '../../sqliteStore';
import {
  deleteTianwenConfig,
  getTianwenConfig,
  getTianwenConfigKey,
  setTianwenConfig,
} from './tianwenConfigStore';

function createStore(initial: Record<string, unknown> = {}): SqliteStore {
  const values = new Map(Object.entries(initial));
  return {
    get: <T>(key: string): T | undefined => values.get(key) as T | undefined,
    set: (key: string, value: unknown): void => {
      values.set(key, value);
    },
    delete: (key: string): void => {
      values.delete(key);
    },
  } as SqliteStore;
}

describe('tianwenConfigStore', () => {
  test('isolates configs by NextWork account owner', () => {
    const store = createStore();
    const first: TianwenConfig = { apiKey: 'sk-first', kbId: 'kb-first' };
    const second: TianwenConfig = { apiKey: 'sk-second', kbId: 'kb-second' };

    setTianwenConfig(store, 'account:first', first);
    setTianwenConfig(store, 'account:second', second);

    expect(getTianwenConfig(store, 'account:first')).toEqual(first);
    expect(getTianwenConfig(store, 'account:second')).toEqual(second);
    deleteTianwenConfig(store, 'account:first');
    expect(getTianwenConfig(store, 'account:first')).toBeUndefined();
    expect(getTianwenConfig(store, 'account:second')).toEqual(second);
  });

  test('discards the unsafe legacy global config instead of assigning it to another account', () => {
    const store = createStore({
      tianwen_config: { apiKey: 'sk-legacy', kbId: 'kb-legacy' },
    });

    expect(getTianwenConfig(store, 'account:new')).toBeUndefined();
    expect(store.get('tianwen_config')).toBeUndefined();
    expect(store.get(getTianwenConfigKey('account:new'))).toBeUndefined();
  });
});
