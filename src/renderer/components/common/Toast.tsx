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
        // ⚠️ **2026-10-26：这个 toast 是「恒定浮层」，不跟主题、也不跟皮肤。**
        //   用户口径：「我这块 message 应该不用跟着主题变，都是白色」。
        //   原来底是 `bg-surface dark:bg-surface-raised`（**跟着主题翻**），而下面文案是
        //   写死的 T2 `#181818`（**不跟**）—— 两头不一致，主题/皮肤一深就是**黑字压深底**
        //   （用户：「结果主题换了，这块看不见」）。⇒ **底写死白色**，与写死的字色配对，
        //   两边都不再跟主题走（与 banner「底写死、字就必须配对写死」同一个手法）。
        //   ⚠️ `data-toast-constant` 是给皮肤态**豁免**用的：Toast 在 DOM 上落在触发它的页面里，
        //   工坊的 toast 就在 `data-skin-management-page` 子树内，会被皮肤那批文字重绑
        //   （`.text-[#181818]` → 皮肤前景色）翻成近白 ⇒ 白底白字。
        //   豁免规则在 `skinPresentation.css`，**删了这个属性就会中招**。
        data-toast-constant="true"
        className="flex items-center justify-center gap-2 rounded-lg bg-white"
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
        {/* 文案（设计稿 2026-10-23 用户给的截图指向这个弹窗）：
            `16px / normal / 行高 24px / 字距 0 / 居中`，颜色 = **文字/T2 `#181818`**。
            原来是 `text-sm font-medium text-foreground`（14px / 500 / `#0D0D0D`）。
            · 居中已经由外层 `justify-center` 保证，这里不用再写 `text-center`。
            · 颜色写精确值：`--lobster-foreground` 是 T1 档 `#0D0D0D`，比设计给的 T2 深一档。
              跟本模块其它几处（`#585858` T3 / `#868686` T4 / `#B5B5B5` T5）一个口径。
            · ⚠️ 这是**公共组件**，改的是全应用的 toast 文案，不止进化工坊。
            · 上面那个图标 `w-5 h-5` = **20×20**，与用户给的尺寸一致，未改。 */}
        <span className="text-[16px] font-normal leading-6 tracking-normal text-[#181818] whitespace-nowrap">{message}</span>
      </div>
    </div>
  );
};

export default Toast;
