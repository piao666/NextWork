import React from 'react';

const HARNESS_IMAGE_SRC = `${import.meta.env.BASE_URL}common/harness.webp`;
const HARNESS_DARK_IMAGE_SRC = `${import.meta.env.BASE_URL}common/harnessDark.webp`;

interface HarnessBadgeProps {
  className?: string;
  onClick?: () => void;
}

const HarnessBadge: React.FC<HarnessBadgeProps> = ({ className, onClick }) => {
  return (
    <div
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      aria-label="Harness"
      className={`select-none bg-[#F8F9FB] border border-[#EAEAEA] dark:bg-[rgba(255,255,255,0.06)] dark:border-[#242731] flex shrink-0 items-center justify-between ${onClick ? 'cursor-pointer' : ''} ${className ?? ''}`}
      style={{
        height: '34px',
        display: 'flex',
        alignItems: 'center',
        padding: '5px 10px 5px 5px',
        gap: '4px',
        zIndex: 2,
        borderRadius: '30px',
        boxSizing: 'border-box',
        boxShadow: '0px 2px 6px 0px rgba(0, 0, 0, 0.06)',
      }}
    >
      {/* 1. Image */}
      <img
        src={HARNESS_IMAGE_SRC}
        alt=""
        className="block dark:hidden"
        style={{ width: '24px', height: '24px', flexShrink: 0 }}
      />
      <img
        src={HARNESS_DARK_IMAGE_SRC}
        alt=""
        className="hidden dark:block"
        style={{ width: '24px', height: '24px', flexShrink: 0 }}
      />

      {/* 2. Text
        注：容器 alignItems:center 只能让各子的盒居中；PingFang 拉丁字形重心比 CJK 偏上，
        与右侧 tag 的 9px 文字同轴对比时视觉偏低，这里用 translateY 微量上移做光学补偿。 */}
      <span
        className="text-[#191A1A] dark:text-white"
        style={{
          fontFamily: 'PingFang SC',
          fontSize: '14px',
          fontWeight: 400,
          lineHeight: '20px',
          letterSpacing: 'normal',
          transform: 'translateY(-1px)',
        }}
      >
        Harness
      </span>

      {/* 3. Tag */}
      <div
        className="bg-[linear-gradient(249deg,#294afb29_16%,#902eff29_100%)] dark:bg-[linear-gradient(249deg,#294afb52_32%,#902eff52_100%)]"
        style={{
          width: '44px',
          height: '14px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '2px 4px',
          zIndex: 3,
          borderRadius: '6px',
          boxSizing: 'border-box',
        }}
      >
        <span
          className="bg-[linear-gradient(252deg,#294afb_15%,#902eff_100%)] dark:bg-[linear-gradient(252deg,#9cabff_15%,#ba7dff_100%)]"
          style={{
            fontFamily: 'PingFang SC',
            fontSize: '9px',
            fontWeight: 400,
            lineHeight: '10.5px',
            letterSpacing: 'normal',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            backgroundClip: 'text',
          }}
        >
          AI实验室
        </span>
      </div>
    </div>
  );
};

export default HarnessBadge;
