/**
 * 天问知识库绑定弹窗（能力一）。
 *
 * 流程：自动填手机号 → 发送验证码 → 输入验证码 → 登录 → 获取 API key → 自动建库
 * 多企业场景：phoneLogin 返回 enterprises 时切换为企业选择步骤
 * 私有部署：隐藏验证码流程，改为手动填 API key
 */

import { ShieldCheckIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import {
  type TianwenConfig,
  type TianwenEnterpriseSimple,
  type TianwenLoginResponse,
} from '../../../shared/tianwen/constants';
import Modal from '../common/Modal';

type BindStep = 'phone' | 'code' | 'enterprises' | 'manual-key' | 'binding' | 'done' | 'error';

interface TianwenBindModalProps {
  open: boolean;
  onClose: () => void;
  /** NextWork 已登录用户的手机号，自动填入。 */
  phone: string;
  onBound: () => void;
}

const TianwenBindModal: React.FC<TianwenBindModalProps> = ({ open, onClose, phone, onBound }) => {
  const [step, setStep] = useState<BindStep>('phone');
  const [smsCode, setSmsCode] = useState('');
  const [manualApiKey, setManualApiKey] = useState('');
  const [error, setError] = useState('');
  const [enterprises, setEnterprises] = useState<TianwenEnterpriseSimple[]>([]);
  const [preLoginToken, setPreLoginToken] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  // 手机号可编辑：预填 NextWork 登录手机号；企业工作台等登录态可能没有手机号，允许手动输入
  const [phoneInput, setPhoneInput] = useState('');

  const electronAPI = window.electron;

  // 打开时探测部署模式
  useEffect(() => {
    if (!open) return;
    setStep('phone');
    setError('');
    setSmsCode('');
    setManualApiKey('');
    setPhoneInput(phone || '');
    (async () => {
      try {
        // 读取已保存的配置（包含 TianwenSettings 中预设的 baseUrl）
        const cfg = await electronAPI?.tianwen?.getConfig();
        const configuredBaseUrl = cfg?.baseUrl || '';
        setBaseUrl(configuredBaseUrl);
        // 用配置中的 baseUrl（或默认值）探测部署模式
        const authConfig = await electronAPI?.tianwen?.checkAuthConfig(configuredBaseUrl || undefined);
        if (authConfig?.privateDeploy) {
          setStep('manual-key');
        }
      } catch (bindingError) {
        setError(bindingError instanceof Error ? bindingError.message : '无法连接天问服务');
      }
    })();
  }, [electronAPI, open, phone]);

  const handleSendCode = async () => {
    setError('');
    const trimmed = phoneInput.trim();
    if (!trimmed) {
      setError('请输入手机号');
      return;
    }
    try {
      const result = await electronAPI?.tianwen?.sendSmsCode(trimmed);
      if (!result?.success) {
        setError(result?.message || '验证码发送失败');
        return;
      }
      setStep('code');
    } catch (e: any) {
      setError(e.message || '验证码发送失败');
    }
  };

  const handleLogin = async () => {
    setError('');
    setStep('binding');
    try {
      const loginResp = await electronAPI?.tianwen?.phoneLogin(phoneInput.trim(), smsCode);
      if (!loginResp?.success) {
        setError(loginResp?.message || '登录失败');
        setStep('code');
        return;
      }

      // 多企业两阶段登录
      if (loginResp.nextAction === 'select_enterprise' && loginResp.enterprises?.length) {
        setEnterprises(loginResp.enterprises);
        setPreLoginToken(loginResp.preLoginToken || '');
        setStep('enterprises');
        return;
      }

      // 直接登录成功，获取 API key
      if (!loginResp.token) {
        throw new Error('天问登录响应缺少访问令牌');
      }
      await finalizeBinding(loginResp);
    } catch (e: any) {
      setError(e.message || '登录失败');
      setStep('code');
    }
  };

  const handleSelectEnterprise = async (deptId: number) => {
    setError('');
    setStep('binding');
    try {
      const loginResp = await electronAPI?.tianwen?.phoneLoginConfirm(preLoginToken, deptId, phoneInput.trim());
      if (!loginResp?.success || !loginResp.token) {
        setError(loginResp?.message || '企业登录失败');
        setStep('enterprises');
        return;
      }
      await finalizeBinding(loginResp);
    } catch (e: any) {
      setError(e.message || '企业登录失败');
      setStep('enterprises');
    }
  };

  const finalizeBinding = async (loginResp: TianwenLoginResponse) => {
    try {
      const jwt = loginResp.token;
      if (!jwt) {
        throw new Error('天问登录响应缺少访问令牌');
      }

      // active_tenant 与 JWT 的租户范围一致。多租户用户不能直接取列表第一项，
      // 否则 /tenants/:id/api-key 会因 PathTenantMatch 校验失败返回 403。
      let targetTenant = loginResp.active_tenant;
      if (!targetTenant) {
        const tenants = await electronAPI?.tianwen?.getTenants(jwt);
        targetTenant = tenants?.find((tenant) => tenant.is_home) ?? tenants?.[0];
      }
      if (!targetTenant) {
        throw new Error('未找到可用 tenant');
      }

      // 获取 API key
      const apiKey = await electronAPI?.tianwen?.resetApiKey(jwt, targetTenant.id);
      if (!apiKey) {
        throw new Error('未获取到天问 API key');
      }

      // 确保天问侧“NextWork知识库”存在并一次性保存 apiKey + kbId，避免半绑定状态。
      const config: TianwenConfig = {
        apiKey,
        tianwenTenantId: String(targetTenant.id),
        tianwenTenantName: targetTenant.name,
        tianwenUserId: loginResp.user?.id || '',
        boundAt: new Date().toISOString(),
        autoUpload: true,
        baseUrl: baseUrl || undefined,
      };
      const completedConfig = await electronAPI?.tianwen?.completeBinding(config);
      if (!completedConfig?.kbId) {
        throw new Error('天问知识库初始化失败：未返回知识库 ID');
      }

      setStep('done');
      setTimeout(() => {
        onBound();
        onClose();
      }, 1000);
    } catch (e: any) {
      setError(e.message || '绑定流程失败');
      setStep('error');
    }
  };

  const handleManualKeySave = async () => {
    setError('');
    if (!manualApiKey.trim()) {
      setError('请输入 API key');
      return;
    }
    try {
      const config: TianwenConfig = {
        apiKey: manualApiKey.trim(),
        boundAt: new Date().toISOString(),
        autoUpload: true,
        privateDeploy: true,
        baseUrl: baseUrl || undefined,
      };
      const completedConfig = await electronAPI?.tianwen?.completeBinding(config);
      if (!completedConfig?.kbId) {
        throw new Error('天问知识库初始化失败：未返回知识库 ID');
      }
      setStep('done');
      setTimeout(() => {
        onBound();
        onClose();
      }, 1000);
    } catch (e: any) {
      setError(e.message || '保存失败');
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      overlayClassName="fixed inset-0 z-[3100] flex items-center justify-center bg-black/50"
      className="w-[min(420px,calc(100vw-32px))] rounded-2xl border border-border bg-surface shadow-xl"
    >
      <div className="space-y-4 p-4">
        <h2 className="text-sm font-semibold text-neutral-700">绑定天问知识库</h2>
        {step === 'phone' && (
          <>
            <div>
              <label className="mb-1 block text-sm text-neutral-600">手机号</label>
              <input
                type="tel"
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
                placeholder="请输入天问账号手机号"
                className="w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm text-neutral-700 focus:border-blue-500 focus:outline-none"
                autoFocus
              />
              <p className="mt-1 text-xs text-neutral-400">
                {phone ? '已自动填入 KoniKoni 登录手机号，可修改' : '当前登录态无手机号，请手动输入'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleSendCode}
              className="w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              发送验证码
            </button>
          </>
        )}

        {step === 'code' && (
          <>
            <div>
              <label className="mb-1 block text-sm text-neutral-600">验证码</label>
              <input
                type="text"
                value={smsCode}
                onChange={(e) => setSmsCode(e.target.value)}
                maxLength={6}
                placeholder="输入 6 位验证码"
                className="w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm"
                autoFocus
              />
              <p className="mt-1 text-xs text-neutral-400">验证码已发送到 {phoneInput}</p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setStep('phone')}
                className="flex-1 rounded-lg border border-neutral-200 px-4 py-2 text-sm text-neutral-600 hover:bg-neutral-50"
              >
                返回
              </button>
              <button
                type="button"
                onClick={handleLogin}
                disabled={smsCode.length < 4}
                className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                绑定
              </button>
            </div>
          </>
        )}

        {step === 'enterprises' && (
          <>
            <p className="text-sm text-neutral-600">检测到多个企业，请选择要绑定的企业：</p>
            <div className="space-y-2">
              {enterprises.map((ent) => {
                const deptId = ent.deptId ?? ent.dept_id;
                const enterpriseName = ent.enterpriseName || ent.dept_name || `企业 ${deptId ?? ''}`;
                return (
                  <button
                    type="button"
                    key={deptId ?? enterpriseName}
                    onClick={() => deptId && handleSelectEnterprise(deptId)}
                    disabled={!deptId}
                    className="w-full rounded-lg border border-neutral-200 px-4 py-3 text-left text-sm hover:border-blue-400 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {enterpriseName}
                  </button>
                );
              })}
            </div>
          </>
        )}

        {step === 'manual-key' && (
          <>
            <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-700">
              天问为私有部署模式，无法通过手机号自动绑定。请手动在天问后台获取 API key 后填入。
            </div>
            <div>
              <label className="mb-1 block text-sm text-neutral-600">天问 API Key</label>
              <input
                type="text"
                value={manualApiKey}
                onChange={(e) => setManualApiKey(e.target.value)}
                placeholder="sk-xxx"
                className="w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm font-mono"
                autoFocus
              />
            </div>
            <button
              type="button"
              onClick={handleManualKeySave}
              disabled={!manualApiKey.trim()}
              className="w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              保存
            </button>
          </>
        )}

        {step === 'binding' && (
          <div className="flex items-center justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-blue-200 border-t-blue-600" />
            <span className="ml-3 text-sm text-neutral-600">正在绑定...</span>
          </div>
        )}

        {step === 'done' && (
          <div className="flex flex-col items-center py-8">
            <ShieldCheckIcon className="h-12 w-12 text-green-500" />
            <p className="mt-3 text-sm font-medium text-neutral-700">天问知识库绑定成功</p>
          </div>
        )}

        {step === 'error' && (
          <div className="py-4">
            <p className="text-sm text-red-600">{error}</p>
            <button
              type="button"
              onClick={() => setStep('phone')}
              className="mt-3 rounded-lg border border-neutral-200 px-4 py-2 text-sm text-neutral-600 hover:bg-neutral-50"
            >
              重试
            </button>
          </div>
        )}

        {error && step !== 'error' && (
          <p className="text-xs text-red-500">{error}</p>
        )}
      </div>
    </Modal>
  );
};

export default TianwenBindModal;
