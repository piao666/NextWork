import React, { useRef, useState } from 'react';
import { PhotoIcon, XMarkIcon } from '@heroicons/react/24/outline';

interface AvatarUploaderProps {
  value: string;
  onChange: (value: string) => void;
}

const AvatarUploader: React.FC<AvatarUploaderProps> = ({ value, onChange }) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>('');
  const [isHovering, setIsHovering] = useState(false);

  // 判断是否为图片 URL
  const isImageUrl = (iconStr: string): boolean => {
    if (!iconStr) return false;
    return iconStr.startsWith('http://') || iconStr.startsWith('https://') || iconStr.startsWith('data:image/');
  };

  // 处理文件选择
  const handleFileSelect = async (file: File) => {
    setError('');
    
    console.log('[AvatarUploader] 文件信息:', {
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
      console.error('[AvatarUploader] 文件类型验证失败:', { type: file.type, name: file.name });
      setError('仅支持 JPG、JPEG、PNG 格式');
      return;
    }

    // 验证文件大小（2MB = 2097152 bytes）
    const maxSize = 2 * 1024 * 1024; // 2MB
    if (file.size > maxSize) {
      console.error('[AvatarUploader] 文件大小超限:', file.size);
      setError(`文件大小不能超过 2MB（当前：${(file.size / 1024 / 1024).toFixed(2)}MB）`);
      return;
    }

    // 读取文件并转换为 base64
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target?.result as string;
      console.log('[AvatarUploader] 文件读取成功，base64长度:', base64.length);
      
      // 验证图片尺寸
      const img = new Image();
      img.onload = () => {
        console.log('[AvatarUploader] 图片加载成功:', { width: img.width, height: img.height });
        // 建议正方形，但不强制
        const aspectRatio = img.width / img.height;
        if (aspectRatio < 0.8 || aspectRatio > 1.2) {
          setError('建议使用正方形图片（推荐 200×200px 或 400×400px）');
          // 仍然允许上传，只是显示警告
        }
        
        onChange(base64);
      };
      img.onerror = () => {
        console.error('[AvatarUploader] 图片加载失败');
        setError('图片加载失败，请重试');
      };
      img.src = base64;
    };
    reader.onerror = () => {
      console.error('[AvatarUploader] 文件读取失败');
      setError('文件读取失败，请重试');
    };
    reader.readAsDataURL(file);
  };

  // 处理文件输入变化
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    console.log('[AvatarUploader] handleInputChange 被调用');
    console.log('[AvatarUploader] e.target.files:', e.target.files);
    const file = e.target.files?.[0];
    console.log('[AvatarUploader] 选中的文件:', file);
    if (file) {
      handleFileSelect(file);
    } else {
      console.log('[AvatarUploader] 没有选中文件');
    }
  };

  // 处理拖放
  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHovering(false);

    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileSelect(file);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHovering(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHovering(false);
  };

  // 点击上传
  const handleClick = () => {
    console.log('[AvatarUploader] handleClick 被调用');
    console.log('[AvatarUploader] fileInputRef.current:', fileInputRef.current);
    if (fileInputRef.current) {
      // 重置input的value，确保可以选择同一个文件
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  // 移除头像
  const handleRemove = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange('');
    setError('');
  };

  return (
    <div className="space-y-2">
      {/* 上传区域 */}
      <div
        onClick={handleClick}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        className={`relative w-32 h-32 rounded-lg border-2 border-dashed cursor-pointer transition-all ${
          isHovering
            ? 'border-primary bg-primary/5'
            : 'border-border hover:border-primary/50 hover:bg-surface-raised'
        }`}
      >
        {isImageUrl(value) ? (
          // 显示已上传的图片
          <div className="relative w-full h-full group">
            <img
              src={value}
              alt="Avatar"
              className="w-full h-full rounded-lg object-cover"
            />
            {/* 悬停时显示操作按钮 */}
            <div className="absolute inset-0 bg-black/50 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleClick}
                className="px-3 py-1.5 text-xs font-medium text-white bg-primary hover:bg-primary-hover rounded transition-colors"
              >
                替换
              </button>
              <button
                type="button"
                onClick={handleRemove}
                className="p-1.5 text-white bg-red-500 hover:bg-red-600 rounded transition-colors"
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          // 显示上传提示
          <div className="flex flex-col items-center justify-center h-full text-center px-2">
            <PhotoIcon className="h-8 w-8 text-secondary mb-2" />
            <p className="text-xs text-secondary">
              点击或拖拽上传
            </p>
            <p className="text-xs text-secondary/60 mt-1">
              JPG/PNG
            </p>
          </div>
        )}

        {/* 隐藏的文件输入 */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleInputChange}
          onInput={handleInputChange}
          className="hidden"
        />
      </div>

      {/* 提示信息 */}
      <div className="text-xs text-secondary/60 space-y-0.5">
        <p>• 支持格式：JPG、JPEG、PNG</p>
        <p>• 文件大小：不超过 2MB</p>
        <p>• 推荐尺寸：200×200px 或 400×400px</p>
      </div>

      {/* 错误提示 */}
      {error && (
        <div className="text-xs text-red-500 bg-red-500/10 px-3 py-2 rounded-lg">
          {error}
        </div>
      )}
    </div>
  );
};

export default AvatarUploader;
