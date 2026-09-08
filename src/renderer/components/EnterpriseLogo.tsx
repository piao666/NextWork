import React, { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { authService } from '../services/auth';
import { useWebpImage } from '../services/imageConversion';
import { websocketService } from '../services/websocket';
import type { RootState } from '../store';

/** Logo 展示：优先后端 iconUrl，未返回时兜底本地 logoOld.png，均走全局 webp 转换 */
export const WebpLogo: React.FC<{
  iconUrl?: string | null;
  className?: string;
  style?: React.CSSProperties;
}> = ({ iconUrl, className, style }) => {
  const src = iconUrl || `${import.meta.env.BASE_URL}logoOld.png`;
  const webpSrc = useWebpImage(src);
  return (
    <img
      src={webpSrc}
      alt=""
      className={`shrink-0${className ? ` ${className}` : ''}`}
      style={{ width: 36, height: 36, objectFit: 'cover', ...style }}
      draggable={false}
    />
  );
};

/**
 * 企业 logo/系统名：登录后初始拉取 + websocket 重连后重拉 + 订阅实时推送；
 * 无 URL 时 UI 侧兜底本地图。由 App 统一持有并分发给 Sidebar（非 Windows）
 * 与 WindowsAppTitleBar（Windows），避免同一平台各自重复拉取。
 */
export function useEnterpriseLogo(): { logoUrl: string | null; systemName: string | null } {
  const userInfo = useSelector((state: RootState) => state.login.userInfo);
  // 后端双图：浅色 lightLogoUrl / 深色 darkLogoUrl；logoUrl 按当前主题选中一张
  const [lightLogoUrl, setLightLogoUrl] = useState<string | null>(null);
  const [darkLogoUrl, setDarkLogoUrl] = useState<string | null>(null);
  const [systemName, setSystemName] = useState<string | null>(null);

  const isDark = useIsDark();
  const logoUrl = isDark ? (darkLogoUrl ?? lightLogoUrl) : lightLogoUrl;

  // 调试：主题/双图任一变化时打出最终选图，判断是数据没返回还是渲染没跟上
  useEffect(() => {
    if (!userInfo?.token) return;
    console.log('[EnterpriseLogo] 主题/双图变更 →', {
      isDark,
      lightLogoUrl: maskUrl(lightLogoUrl),
      darkLogoUrl: maskUrl(darkLogoUrl),
      logoUrl: maskUrl(logoUrl),
    });
  }, [isDark, lightLogoUrl, darkLogoUrl, logoUrl, userInfo?.token]);

  // 诊断用：当前展示中的 logoUrl，用于对比"账号切换后是否残留旧图"
  const logoUrlRef = useRef<string | null>(null);
  logoUrlRef.current = logoUrl;

  useEffect(() => {
    if (!userInfo?.token) return;
    let cancelled = false;

    // 切换账号（token 变化）时先清空旧 logo/企业名，避免残留上一个账号的图；接口返回后再重新填充
    setLightLogoUrl(null);
    setDarkLogoUrl(null);
    setSystemName(null);

    const mask = (s: string | null | undefined, n = 60) => (s ? s.slice(0, n) : String(s));

    const fetchLogo = async () => {
      const tokenTail = userInfo.token!.slice(-6);
      console.log('[EnterpriseLogo] getEnterpriseLogo request', {
        tokenTail,
        currentLogoUrlOnScreen: mask(logoUrlRef.current),
        time: new Date().toISOString(),
      });
      try {
        const res = await authService.getEnterpriseLogo(userInfo.token!);
        console.log('[EnterpriseLogo] getEnterpriseLogo response', {
          success: res.success,
          hasLight: !!res.lightIconUrl,
          lightIconUrl: mask(res.lightIconUrl, 120),
          hasDark: !!res.darkIconUrl,
          darkIconUrl: mask(res.darkIconUrl, 120),
          hasSystemName: !!res.systemName,
          systemName: res.systemName,
          tokenTail,
        });
        if (!cancelled && res.success) {
          // 双图各自独立设置；取到哪个设哪个，未上传深色时 dark 为 null（UI 侧回退浅色/本地兜底）
          if (res.lightIconUrl || res.darkIconUrl) {
            const light = resolveServerLogo(res.lightIconUrl);
            const dark = resolveServerLogo(res.darkIconUrl);
            console.log('[EnterpriseLogo] 双图更新 → light:', mask(res.lightIconUrl, 120), '→', mask(light, 120), '| dark:', mask(res.darkIconUrl, 120), '→', mask(dark, 120));
            setLightLogoUrl(light);
            setDarkLogoUrl(dark);
          } else {
            console.log('[EnterpriseLogo] response 双图均为空 → 未清空旧 logoUrl（疑似 bug：残留上一个账号的图）');
          }
          if (res.systemName) setSystemName(res.systemName);
        } else {
          console.log('[EnterpriseLogo] 响应非成功或被取消，跳过更新', { success: res.success, cancelled });
        }
      } catch (e) {
        console.error('[EnterpriseLogo] getEnterpriseLogo 请求失败', e);
      }
    };
    fetchLogo();

    const handleLogoUpdate = (data: { action?: 'upload' | 'delete' } | undefined) => {
      // 后端 WS 通知 { action: 'upload' | 'delete' }：消息体不带 logoUrl/systemName，
      // 仅作为信号。upload → 重新拉取接口刷新；delete → 清除本地图标恢复默认。
      if (data?.action === 'upload') {
        fetchLogo();
      } else if (data?.action === 'delete') {
        setLightLogoUrl(null);
        setDarkLogoUrl(null);
        setSystemName(null);
      }
    };
    const handleConnected = () => {
      fetchLogo();
    };
    websocketService.on('logo-update', handleLogoUpdate);
    websocketService.on('connected', handleConnected);

    return () => {
      cancelled = true;
      websocketService.off('logo-update', handleLogoUpdate);
      websocketService.off('connected', handleConnected);
    };
  }, [userInfo?.token]);

  return { logoUrl, systemName };
}

const maskUrl = (s: string | null | undefined, n = 120) => (s ? s.slice(0, n) : String(s));

/**
 * 服务端兜底图替换：网页端上传的兜底 logo 存在脏数据（图片损坏/内容错误），
 * 后端会返回形如 *-light.png / *-dark.png 的占位 URL；线上生产同样可能出现。
 * 为避免脏图展示，命中这两个后缀（url 非空且长度 > 1）时直接替换成本地
 * 对应主题图标：light.png → secondaryhomeicon-white.png，dark.png → secondaryhomeicon-black.png；
 * 其余正常 URL 原样返回。
 */
const resolveServerLogo = (url: string | null | undefined): string | null => {
  if (!url || url.length <= 1) return null;
  if (url.endsWith('light.png')) return `${import.meta.env.BASE_URL}secondaryhomeicon-white.png`;
  if (url.endsWith('dark.png')) return `${import.meta.env.BASE_URL}secondaryhomeicon-black.png`;
  return url;
};

/** 跟随 <html> 上的 dark/light class（主题系统切换时触发重渲染） */
export function useIsDark(): boolean {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  );
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    observer.observe(document.documentElement, { attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return isDark;
}