import React, { useRef, useState } from 'react';
import { FALLBACK_AGENT_AVATAR_FILENAME, PRESET_AVATAR_NAMES, handleAvatarImgError, toWebpPresetAvatar } from '../../utils/agentAvatar';
import { isExternalAgentImageAvatarIcon } from '@shared/agent/avatar';

interface AvatarPickerProps {
  currentAvatar: string;
  onAvatarChange: (avatar: string) => void;
  size?: 'small' | 'medium' | 'large';
}

const isDarkMode = (): boolean => document.documentElement.classList.contains('dark');

const AvatarPicker: React.FC<AvatarPickerProps> = ({ 
  currentAvatar, 
  onAvatarChange,
  size = 'medium'
}) => {
  const [isHovering, setIsHovering] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [pickerPosition, setPickerPosition] = useState({ top: 0, left: 0 });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const avatarRef = useRef<HTMLDivElement>(null);
  const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // 预设头像统一使用 webp 版本（scripts/convert-avatars-webp.cjs 生成）
  const presetAvatars = PRESET_AVATAR_NAMES.map(name => `${import.meta.env.BASE_URL}${name}.webp`);

  const sizeClasses = {
    small: 'w-16 h-16',
    medium: 'w-20 h-20',
    large: 'w-24 h-24',
  };

  const isImageUrl = (iconStr: string): boolean => isExternalAgentImageAvatarIcon(iconStr);

  const getAvatarSrc = (iconStr: string): string => {
    if (!iconStr) return `${import.meta.env.BASE_URL}${FALLBACK_AGENT_AVATAR_FILENAME}`;
    if (iconStr.startsWith('data:image/')) return iconStr;
    if (iconStr.startsWith('http://') || iconStr.startsWith('https://')) return iconStr;
    if (iconStr.startsWith('/')) return toWebpPresetAvatar(iconStr);
    if (iconStr.startsWith('./')) return toWebpPresetAvatar(`${import.meta.env.BASE_URL}${iconStr.slice(2)}`);
    // 如果是相对路径（预设头像），添加BASE_URL
    return toWebpPresetAvatar(`${import.meta.env.BASE_URL}${iconStr}`);
  };

  const handleCustomAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    console.log('[AvatarPicker] handleCustomAvatarUpload 被调用');
    console.log('[AvatarPicker] e.target.files:', e.target.files);
    const file = e.target.files?.[0];
    console.log('[AvatarPicker] 选中的文件:', file);
    if (!file) {
      console.log('[AvatarPicker] 没有选中文件');
      return;
    }

    console.log('[AvatarPicker] 文件信息:', {
      name: file.name,
      type: file.type,
      size: file.size
    });

    // 验证文件类型 - 同时检查MIME类型和文件扩展名
    const validMimeTypes = ['image/jpeg', 'image/png'];
    const fileName = file.name.toLowerCase();
    const validExtensions = ['.jpg', '.jpeg', '.png'];
    const hasValidExtension = validExtensions.some(ext => fileName.endsWith(ext));
    const hasValidMimeType = validMimeTypes.includes(file.type);
    
    // Mac可能返回空的MIME类型，所以只要扩展名正确就允许
    if (!hasValidMimeType && !hasValidExtension) {
      console.error('[AvatarPicker] 文件类型验证失败:', { type: file.type, name: file.name });
      alert('仅支持 JPG、JPEG、PNG 格式');
      return;
    }

    // 验证文件大小（2MB）
    const maxSize = 2 * 1024 * 1024;
    if (file.size > maxSize) {
      console.error('[AvatarPicker] 文件大小超限:', file.size);
      alert(`文件大小不能超过 2MB（当前：${(file.size / 1024 / 1024).toFixed(2)}MB）`);
      return;
    }

    // 转换为 base64
    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      console.log('[AvatarPicker] 文件读取成功，base64长度:', base64.length);
      onAvatarChange(base64);
      setShowPicker(false);
      setIsHovering(false);
    };
    reader.onerror = () => {
      console.error('[AvatarPicker] 文件读取失败');
      alert('文件读取失败，请重试');
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="relative flex-shrink-0">
      {isImageUrl(currentAvatar) ? (
        <div
          ref={avatarRef}
          className={`${sizeClasses[size]} rounded-full relative overflow-hidden bg-surface p-[2px] transition-shadow`}
          style={{
            boxShadow: '0px 4px 10px 0px rgba(0, 0, 0, 0.1)'
          }}
          onMouseEnter={() => {
            if (hoverTimeoutRef.current) {
              clearTimeout(hoverTimeoutRef.current);
              hoverTimeoutRef.current = null;
            }
            setIsHovering(true);
            setShowPicker(true);
            // 计算弹出层位置
            if (avatarRef.current) {
              const rect = avatarRef.current.getBoundingClientRect();
              setPickerPosition({
                top: rect.top,
                left: rect.right + 4
              });
            }
          }}
          onMouseLeave={() => {
            // 延迟关闭，给用户时间移动到选择器
            hoverTimeoutRef.current = setTimeout(() => {
              setIsHovering(false);
              setShowPicker(false);
            }, 150);
          }}
        >
          <img
            src={getAvatarSrc(currentAvatar)}
            alt="Avatar"
            className="w-full h-full block rounded-full"
            style={{
              objectFit: 'cover',
              objectPosition: 'center'
            }}
            onError={(e) => {
              e.currentTarget.src = handleAvatarImgError(e.currentTarget.src);
            }}
          />
          {/* 悬停遮罩层 */}
          {isHovering && (
            <div 
              className="absolute inset-0 flex flex-col items-center justify-center cursor-pointer rounded-full"
              style={{ backgroundColor: 'rgba(0, 0, 0, 0.6)' }}
            >
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" width="20" height="20" viewBox="0 0 16 16">
                <path d="M14.068740734375,6.63865236875C14.372958734375,6.63865236875,14.647334734375,6.45537086875,14.763896734375,6.17412086875C14.880459734375,5.89318326875,14.815928734375,5.56943316875,14.600928734375,5.3541207687500005L11.155771734375,1.90927743875C11.041708934375,1.79521489175,10.857021334375,1.79521489175,10.742959034375,1.90927743875L10.091552734375,2.56068372875C9.977490434375,2.67474627875,9.977490434375,2.85959006875,10.091552734375,2.9734961687499997L12.252177734375,5.13396496875L1.348740224375,5.13396496875C1.189521434375,5.13396496875,1.060302734375,5.26302766875,1.060302734375,5.422402368749999L1.060302734375,6.35037086875C1.060302734375,6.50958966875,1.1893652643750001,6.63880826875,1.348740224375,6.63880826875L14.068740734375,6.63880826875L14.068740734375,6.63865236875ZM14.650771734375,9.35505816875L1.9343652743750002,9.35505816875C1.6301465043749999,9.35505816875,1.355771544375,9.53833916875,1.239208934375,9.81958916875C1.122646451375,10.10052676875,1.1871776543750001,10.42427636875,1.402177694375,10.63958926875L4.847334134375,14.08458946875C4.9613964343750006,14.19865046875,5.146083834375,14.19865046875,5.260147134375,14.08458946875L5.911553334375,13.43318146875C6.025615734375,13.31912046875,6.025615734375,13.13427546875,5.911553334375,13.02037046875L3.750927734375,10.85974696875L14.650771734375,10.85974696875C14.812021734375,10.85974696875,14.942646734375,10.72896576875,14.942646734375,10.56787106875L14.942646734375,9.647090468750001C14.942646734375,9.48584036875,14.812021734375,9.35505916875,14.650771734375,9.35505816875Z" fill="#FFFFFF" fillOpacity="1"/>
              </svg>
            </div>
          )}
        </div>
      ) : (
        <span className="text-5xl flex-shrink-0">{currentAvatar || '🤖'}</span>
      )}

      {/* 头像选择器弹出层 */}
      {showPicker && (
        <div 
          className="fixed rounded-2xl shadow-lg z-50"
          style={{
            backgroundColor: isDarkMode() ? 'var(--lobster-surface)' : '#FFFFFF',
            border: isDarkMode() ? '1px solid #3A3D4F' : '1px solid #EAEAEA',
            minWidth: '420px',
            left: `${pickerPosition.left}px`,
            top: `${pickerPosition.top}px`,
            padding: '28px 20px'
          }}
          onMouseEnter={() => {
            if (hoverTimeoutRef.current) {
              clearTimeout(hoverTimeoutRef.current);
              hoverTimeoutRef.current = null;
            }
            setIsHovering(true);
            setShowPicker(true);
          }}
          onMouseLeave={() => {
            setIsHovering(false);
            setShowPicker(false);
          }}
        >
          <div className="grid grid-cols-4" style={{ gap: '24px' }}>
            {/* 预设头像 */}
            {presetAvatars.map((avatarUrl, index) => (
              <button
                key={index}
                type="button"
                onClick={() => {
                  onAvatarChange(avatarUrl);
                  setShowPicker(false);
                  setIsHovering(false);
                }}
                className="w-16 h-16 rounded-full relative overflow-hidden bg-surface p-[2px] transition-shadow flex-shrink-0"
                style={{ boxShadow: '0px 4px 10px 0px rgba(0, 0, 0, 0.1)' }}
              >
                <img
                  src={avatarUrl}
                  alt={`Avatar ${index + 1}`}
                  className="w-full h-full block rounded-full"
                  style={{
                    objectFit: 'cover',
                    objectPosition: 'center'
                  }}
                  onError={(e) => {
                    e.currentTarget.src = handleAvatarImgError(e.currentTarget.src);
                  }}
                />
              </button>
            ))}
            
            {/* 自定义上传按钮 */}
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                console.log('[AvatarPicker] 上传按钮被点击');
                console.log('[AvatarPicker] fileInputRef.current:', fileInputRef.current);
                if (fileInputRef.current) {
                  fileInputRef.current.value = '';
                  // 使用 setTimeout 确保在 Mac 上也能正常工作
                  setTimeout(() => {
                    fileInputRef.current?.click();
                  }, 0);
                }
              }}
              className="w-16 h-16 rounded-full flex items-center justify-center transition-all flex-shrink-0"
              style={{
                backgroundColor: isDarkMode() ? 'rgba(141, 141, 141, 0.1)' : '#F5F6F7',
                boxShadow: 'none'
              }}
              onMouseEnter={(e) => {
                if (isDarkMode()) {
                  e.currentTarget.style.backgroundColor = 'rgba(141, 141, 141, 0.22)';
                } else {
                  e.currentTarget.style.backgroundColor = '#E5E6E7';
                  e.currentTarget.style.boxShadow = '0px 4px 10px 0px rgba(0, 0, 0, 0.1)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = isDarkMode() ? 'rgba(141, 141, 141, 0.1)' : '#F5F6F7';
                e.currentTarget.style.boxShadow = 'none';
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 5V19M5 12H19" stroke="#6B6B6B" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
          </div>
        </div>
      )}
      
      {/* 隐藏的文件输入 - 移到外部以避免 Mac 上的问题 */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleCustomAvatarUpload}
        className="hidden"
        style={{ display: 'none' }}
      />
    </div>
  );
};

export default AvatarPicker;
