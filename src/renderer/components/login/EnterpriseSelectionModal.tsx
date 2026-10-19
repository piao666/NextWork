import { BuildingOfficeIcon, UserCircleIcon } from '@heroicons/react/24/outline';
import { CheckCircleIcon } from '@heroicons/react/24/solid';
import React, { useState } from 'react';

import { EnterpriseIdentity } from '../../store/slices/loginSlice';
import { getEnterpriseRoleDisplayLabel, isEnterpriseAdminRole } from '../../utils/enterpriseRole';

interface EnterpriseSelectionModalProps {
  isOpen: boolean;
  phone: string;
  enterprises: EnterpriseIdentity[];
  onSelect: (enterprise: EnterpriseIdentity) => void;
  isLoading?: boolean;
}

const EnterpriseSelectionModal: React.FC<EnterpriseSelectionModalProps> = ({
  isOpen,
  phone,
  enterprises,
  onSelect,
  isLoading = false,
}) => {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleConfirm = () => {
    const selected = enterprises.find(e => `${e.userId}-${e.deptId}-${e.roleId ?? 'none'}` === selectedKey);
    if (selected) {
      onSelect(selected);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] overflow-hidden">
      {/* 背景遮罩 */}
      <div 
        className="absolute inset-0"
        style={{ 
          backdropFilter: 'blur(15px)',
          WebkitBackdropFilter: 'blur(10px)',
          background: 'rgba(0, 0, 0, 0.3)'
        }}
      />

      {/* 弹窗内容 */}
      <div className="relative h-full flex items-center justify-center p-4">
        <div 
          className="bg-surface rounded-[24px] shadow-2xl overflow-hidden"
          style={{ 
            width: '520px',
            maxHeight: '80vh',
            display: 'flex',
            flexDirection: 'column'
          }}
        >
          {/* 头部 */}
          <div style={{ padding: '32px 32px 24px 32px', borderBottom: '1px solid #F0F0F0' }}>
            <h2 
              style={{
                fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                fontSize: '24px',
                fontWeight: 500,
                lineHeight: '32px',
                color: 'var(--lobster-foreground)',
                marginBottom: '8px'
              }}
            >
              选择企业
            </h2>
            <div 
              style={{
                fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                fontSize: '14px',
                fontWeight: 'normal',
                lineHeight: '22px',
                color: 'var(--lobster-text-muted)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <UserCircleIcon className="h-4 w-4" />
              <span>{phone}</span>
            </div>
          </div>

          {/* 企业列表 */}
          <div 
            style={{ 
              flex: 1,
              overflowY: 'auto',
              padding: '24px 32px'
            }}
          >
            <div className="space-y-3">
              {enterprises.map((enterprise) => {
                const enterpriseKey = `${enterprise.userId}-${enterprise.deptId}-${enterprise.roleId ?? 'none'}`;
                const isSelected = selectedKey === enterpriseKey;
                const isAdmin = isEnterpriseAdminRole(enterprise.roleId);
                return (
                <button
                  key={enterpriseKey}
                  onClick={() => setSelectedKey(enterpriseKey)}
                  disabled={isLoading}
                  className="w-full text-left"
                  style={{
                    border: isSelected
                      ? '2px solid #244BFF' 
                      : '1px solid #E5E5E5',
                    borderRadius: '16px',
                    padding: '20px',
                    backgroundColor: isSelected
                      ? '#F5F7FF' 
                      : '#FFFFFF',
                    transition: 'all 0.2s',
                    cursor: isLoading ? 'not-allowed' : 'pointer',
                    opacity: isLoading ? 0.6 : 1
                  }}
                  onMouseEnter={(e) => {
                    if (!isLoading && !isSelected) {
                      e.currentTarget.style.borderColor = 'var(--lobster-primary-hover)';
                      e.currentTarget.style.borderWidth = '2px';
                      e.currentTarget.style.padding = '19px'; // 补偿 border 变化
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!isLoading && !isSelected) {
                      e.currentTarget.style.borderColor = '#E5E5E5';
                      e.currentTarget.style.borderWidth = '1px';
                      e.currentTarget.style.padding = '20px';
                    }
                  }}
                >
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      {/* 企业名称 */}
                      <div className="flex items-center gap-2 mb-2">
                        <BuildingOfficeIcon 
                          className="h-5 w-5 flex-shrink-0" 
                          style={{ color: 'var(--lobster-primary-hover)' }}
                        />
                        <span
                          style={{
                            fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                            fontSize: '16px',
                            fontWeight: 500,
                            lineHeight: '24px',
                            color: 'var(--lobster-foreground)'
                          }}
                        >
                          {enterprise.enterpriseName}
                        </span>
                      </div>

                      {/* 角色和昵称 */}
                      <div className="flex items-center gap-3 ml-7">
                        <span
                          style={{
                            fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                            fontSize: '12px',
                            fontWeight: 'normal',
                            lineHeight: '20px',
                            color: '#FFFFFF',
                            backgroundColor: isAdmin ? 'var(--lobster-primary-hover)' : 'var(--lobster-text-muted)',
                            padding: '2px 8px',
                            borderRadius: '4px'
                          }}
                        >
                          {getEnterpriseRoleDisplayLabel(enterprise.roleId, enterprise.role)}
                        </span>
                        <span
                          style={{
                            fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                            fontSize: '14px',
                            fontWeight: 'normal',
                            lineHeight: '22px',
                            color: 'var(--lobster-text-secondary)'
                          }}
                        >
                          {enterprise.nickname}
                        </span>
                      </div>
                    </div>

                    {/* 选中图标 */}
                    {isSelected && (
                      <CheckCircleIcon 
                        className="h-6 w-6 flex-shrink-0"
                        style={{ color: 'var(--lobster-primary-hover)' }}
                      />
                    )}
                  </div>
                </button>
                );
              })}
            </div>
          </div>

          {/* 底部按钮 */}
          <div 
            style={{ 
              padding: '24px 32px',
              borderTop: '1px solid #F0F0F0'
            }}
          >
            <button
              onClick={handleConfirm}
              disabled={!selectedKey || isLoading}
              style={{ 
                backgroundColor: (!selectedKey || isLoading) ? '#F5F5F5' : 'var(--lobster-primary-hover)',
                color: (!selectedKey || isLoading) ? 'var(--lobster-text-muted)' : '#FFFFFF'
              }}
              className="w-full py-3 px-4 rounded-xl text-base font-medium transition-all disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {isLoading ? (
                <>
                  <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                  <span>确认中...</span>
                </>
              ) : (
                <span>确认进入</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EnterpriseSelectionModal;
