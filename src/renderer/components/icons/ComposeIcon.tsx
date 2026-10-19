import React from 'react';

const ComposeIcon: React.FC<{ className?: string }> = ({ className }) => {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor">
      <path
        d="M7.3 2.8H5.8C4.8 2.8 4.2 2.8 3.8 3C3.5 3.2 3.2 3.5 3 3.9C2.8 4.3 2.8 4.8 2.8 5.9V10.2C2.8 11.2 2.8 11.8 3 12.2C3.2 12.5 3.5 12.8 3.8 13C4.2 13.2 4.8 13.2 5.8 13.2H10.1C11.2 13.2 11.7 13.2 12.1 13C12.5 12.8 12.8 12.5 13 12.2C13.2 11.8 13.2 11.2 13.2 10.2V8.7"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M13.1 2.7L13.3 2.9C13.8 3.3 13.8 4.2 13.3 4.6L8.7 9.2C8.5 9.5 8.2 9.6 7.8 9.6L6.4 9.6L6.4 8.2C6.4 7.8 6.5 7.5 6.8 7.3L11.4 2.7C11.8 2.2 12.7 2.2 13.1 2.7Z"
        strokeWidth="1.2"
      />
    </svg>
  );
};

export default ComposeIcon;
