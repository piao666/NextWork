/**
 * 大模型调用计数器
 * 统计所有大模型 API 调用次数，并持久化到 localStorage
 */

const STORAGE_KEY = 'modelCallCounter';

class ModelCallCounter {
  private count: number = 0;

  constructor() {
    // 从 localStorage 加载计数
    this.loadFromStorage();
  }

  private loadFromStorage() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        this.count = parseInt(saved, 10) || 0;
      }
    } catch (error) {
      console.error('[ModelCallCounter] 加载计数失败:', error);
    }
  }

  private saveToStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, this.count.toString());
    } catch (error) {
      console.error('[ModelCallCounter] 保存计数失败:', error);
    }
  }

  /**
   * 增加调用次数
   * @param source 调用来源（如：chat, translate-single, translate-batch）
   */
  increment(_source: string = 'unknown') {
    this.count++;
    this.saveToStorage();
  }

  /**
   * 获取当前计数
   */
  getCount(): number {
    return this.count;
  }

  /**
   * 重置计数
   */
  reset() {
    this.count = 0;
    this.saveToStorage();
  }
}

// 导出单例
export const modelCallCounter = new ModelCallCounter();
