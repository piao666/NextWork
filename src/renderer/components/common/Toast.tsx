import React, { useEffect } from 'react';

interface ToastProps {
  message: string;
  type?: 'success' | 'error' | 'info' | 'warning';
  duration?: number;
  onClose: () => void;
  position?: 'top-center' | 'center-right'; // 新增：位置选项
}

const Toast: React.FC<ToastProps> = ({ message, type = 'success', duration = 2000, onClose, position = 'top-center' }) => {
  useEffect(() => {
    const timer = setTimeout(() => {
      onClose();
    }, duration);

    return () => clearTimeout(timer);
  }, [duration, onClose]);

  // 根据 position 计算样式
  const positionStyles = position === 'center-right' ? {
    top: '70px', // 标题和 tab 之间的位置
    left: 'calc(50% + 100px)', // 向右偏移以适应左侧边栏（假设边栏约200px宽）
    transform: 'translateX(-50%)'
  } : {
    top: '60px',
    left: '50%',
    transform: 'translateX(-50%)'
  };

  return (
    <div 
      className="fixed z-[9999]"
      style={positionStyles}
    >
      <div 
        className="flex items-center justify-center gap-2 rounded-lg bg-surface dark:bg-surface-raised"
        style={{
          padding: '12px 20px',
          boxShadow: '0px 0px 10px 0px rgba(0, 0, 0, 0.08)'
        }}
      >
        {type === 'success' && (
          <img 
            src={`${import.meta.env.BASE_URL}addtoast.svg`}
            alt="success"
            className="w-5 h-5 flex-shrink-0"
          />
        )}
        <span className="text-sm font-medium text-foreground whitespace-nowrap">{message}</span>
      </div>
    </div>
  );
};

export default Toast;
