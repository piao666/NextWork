/**
 * 设置 → 知识库：天问知识库的「自动收集」与「自动冲突检查」开关。
 *
 * - 聊天文档自动加入知识库（`autoUpload`，默认开）：聊天中选择的文件、AI 产生/修改的
 *   文件自动提交入云前本地审计；关闭后这些文件不再自动收集，用户仍可在知识库页面
 *   手动「添加文档」。
 * - 自动冲突检查（`autoConflictCheck`，默认关）：入库前是否跑冲突检查（比较阶段）；
 *   关闭时直接放行入本地知识库。
 *
 * 配置按账号存 `tianwen_config`（与绑定信息同源），通过 `window.electron.tianwen` 读写。
 */

import React, { useCallback, useEffect, useState } from 'react';

import type { TianwenConfig } from '../../../shared/tianwen/constants';
import { i18nService } from '../../services/i18n';

const t = (key: string): string => i18nService.t(key);

const Switch: React.FC<{
  checked: boolean;
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}> = ({ checked, label, disabled, onToggle }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={onToggle}
    className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors ${
      disabled ? 'cursor-not-allowed opacity-50' : ''
    } ${checked ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`}
  >
    <span
      className={`inline-block h-4 w-4 transform rounded-full bg-surface transition-transform ${
        checked ? 'translate-x-6' : 'translate-x-1'
      }`}
    />
  </button>
);

const SettingRow: React.FC<{
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}> = ({ title, description, checked, disabled, onToggle }) => (
  <div className="px-4 py-3.5">
    <div className="flex items-center justify-between gap-4">
      <h4 className="min-w-0 flex-1 text-sm font-medium text-foreground">{title}</h4>
      <Switch checked={checked} label={title} disabled={disabled} onToggle={onToggle} />
    </div>
    <p className="mt-1 text-sm text-secondary">{description}</p>
  </div>
);

const KnowledgeBaseSettings: React.FC = () => {
  // 未绑定时 getConfig 返回 null：用空对象兜底，两个开关仍可预置（绑定后沿用）。
  const [config, setConfig] = useState<Partial<TianwenConfig> | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const stored = await window.electron?.tianwen?.getConfig();
      if (!alive) return;
      setConfig((stored ?? {}) as Partial<TianwenConfig>);
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const update = useCallback(async (patch: Partial<TianwenConfig>) => {
    const before = config ?? {};
    setSaving(true);
    setConfig({ ...before, ...patch }); // 乐观更新：先反映到界面，失败再回滚。
    try {
      // 写前重读：避免用挂载时的旧快照整份覆盖（例如期间写入了 apiKey/kbId）。
      const stored = (await window.electron?.tianwen?.getConfig()) ?? {};
      await window.electron?.tianwen?.configure({ ...stored, ...patch });
    } catch (error) {
      console.error('[KnowledgeBaseSettings] failed to save knowledge-base preference:', error);
      setConfig(before);
    } finally {
      setSaving(false);
    }
  }, [config]);

  // 默认：自动收集开、自动冲突检查关。
  const autoCollect = config?.autoUpload !== false;
  const autoConflictCheck = config?.autoConflictCheck === true;
  const disabled = !loaded || saving;

  return (
    <section className="space-y-2.5">
      <h4 className="px-1 text-xs font-semibold uppercase tracking-wider text-secondary">
        {t('knowledgeBaseGroupTitle')}
      </h4>
      <div className="divide-y divide-border rounded-xl border border-border bg-surface">
        <SettingRow
          title={t('knowledgeBaseAutoCollect')}
          description={t('knowledgeBaseAutoCollectDescription')}
          checked={autoCollect}
          disabled={disabled}
          onToggle={() => void update({ autoUpload: !autoCollect })}
        />
        <SettingRow
          title={t('knowledgeBaseAutoConflictCheck')}
          description={t('knowledgeBaseAutoConflictCheckDescription')}
          checked={autoConflictCheck}
          disabled={disabled}
          onToggle={() => void update({ autoConflictCheck: !autoConflictCheck })}
        />
      </div>
    </section>
  );
};

export default KnowledgeBaseSettings;
