import { useEffect } from 'react';

interface AccountSecuritySuccessToastProps {
  message: string;
  onClose: () => void;
}

export default function AccountSecuritySuccessToast({
  message,
  onClose,
}: AccountSecuritySuccessToastProps) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, 3000);
    return () => window.clearTimeout(timer);
  }, [message, onClose]);

  return (
    <div className="pointer-events-none absolute inset-x-0 top-[20px] z-[10000] flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        className="flex h-[56px] w-[392px] max-w-full items-center justify-center gap-[12px] rounded-[16px] bg-white px-4 shadow-[0px_0px_10px_0px_rgba(0,0,0,0.08)] dark:bg-surface-raised dark:shadow-elevated dark:ring-1 dark:ring-border"
      >
        <span
          aria-hidden="true"
          className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full bg-[#06BC64]"
        >
          <img src={`${import.meta.env.BASE_URL}new/baocun.svg`} alt="" className="h-[8.4px] w-[11.7px]" draggable={false} />
        </span>
        <span className="min-w-0 text-center text-[16px] font-normal leading-[24px] text-[#181818] dark:text-foreground">
          {message}
        </span>
      </div>
    </div>
  );
}
