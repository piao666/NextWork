import { expect, test } from 'vitest';

import {
  EnterpriseRoleId,
  getEnterpriseRoleDisplayLabel,
  isEnterpriseAdminRole,
  pickPrimaryEnterpriseRole,
} from './enterpriseRole';

test('maps stable role ids to customer-facing labels', () => {
  expect(getEnterpriseRoleDisplayLabel(EnterpriseRoleId.SuperAdmin, '可修改名称')).toBe('超级管理员');
  expect(getEnterpriseRoleDisplayLabel(EnterpriseRoleId.Member, '可修改名称')).toBe('企业员工');
  expect(getEnterpriseRoleDisplayLabel(EnterpriseRoleId.EnterpriseAdmin, '可修改名称')).toBe('企业管理员');
});

test('falls back to backend role name for unknown role ids', () => {
  expect(getEnterpriseRoleDisplayLabel(99, '财务管理')).toBe('财务管理');
});

test('detects enterprise admin by role id', () => {
  expect(isEnterpriseAdminRole(EnterpriseRoleId.EnterpriseAdmin)).toBe(true);
  expect(isEnterpriseAdminRole(EnterpriseRoleId.Member)).toBe(false);
});

test('prefers enterprise admin role by id instead of mutable name', () => {
  const roles = [
    { id: EnterpriseRoleId.Member, name: '企业管理' },
    { id: EnterpriseRoleId.EnterpriseAdmin, name: '已改名' },
  ];

  expect(pickPrimaryEnterpriseRole(roles)).toEqual(roles[1]);
});
