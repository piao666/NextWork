// 删除重复的类型声明，使用全局类型定义
export interface LocalStore {
  getItem<T>(key: string): Promise<T | null>;
  getItemStrict<T>(key: string): Promise<T | null>;
  setItem<T>(key: string, value: T): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * 主题重置取证（2026-11-20）：渲染端所有 app_config 写入的统一咽喉——
 * configService.updateConfig / init 的迁移持久化全走这里。带调用栈定位
 * 写入来源（Settings 保存 / 主题选择 / i18n 语言切换 / 启动迁移等）。
 * 主进程 SqliteStore.set 另有一条「theme 前后值迁移」日志，两条按时间戳
 * 对账即可还原「谁把深色洗掉」的完整链路。同时走 fromRenderer 转发进
 * main-*.log，纯 console.log 不保证落盘。
 */
const logAppConfigWriteDiag = (key: string, value: unknown): void => {
  if (key !== 'app_config' || !value || typeof value !== 'object') return;
  const config = value as { theme?: unknown; themeId?: unknown };
  const caller = (new Error().stack ?? '')
    .split('\n')
    .slice(2, 7)
    .map(line => line.trim())
    .join(' <- ');
  const message =
    `[ThemeDiag] app_config write from renderer: theme=${String(config.theme ?? '(absent)')}, `
    + `themeId=${String(config.themeId ?? '(absent)')}, caller=${caller}`;
  console.log(message);
  try {
    window.electron?.log?.fromRenderer?.('info', 'ThemeDiag', message);
  } catch { /* 转发失败不影响写入 */ }
};

class LocalStoreService implements LocalStore {
  async getItemStrict<T>(key: string): Promise<T | null> {
    const value = await window.electron.store.get(key);
    return value ?? null;
  }

  async getItem<T>(key: string): Promise<T | null> {
    try {
      const value = await this.getItemStrict<T>(key);
      return value || null;
    } catch (error) {
      console.error('Failed to get item from store:', error);
      return null;
    }
  }

  async setItem<T>(key: string, value: T): Promise<void> {
    try {
      logAppConfigWriteDiag(key, value);
      await window.electron.store.set(key, value);
    } catch (error) {
      console.error('Failed to set item in store:', error);
      throw error;
    }
  }

  async removeItem(key: string): Promise<void> {
    try {
      await window.electron.store.remove(key);
    } catch (error) {
      console.error('Failed to remove item from store:', error);
      throw error;
    }
  }
}

export const localStore = new LocalStoreService();
