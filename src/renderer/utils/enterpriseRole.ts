export const EnterpriseRoleId = {
  SuperAdmin: 1,
  Member: 2,
  EnterpriseAdmin: 157,
} as const;

export type EnterpriseRoleId = typeof EnterpriseRoleId[keyof typeof EnterpriseRoleId];

const ROLE_LABEL_BY_ID: Record<EnterpriseRoleId, string> = {
  [EnterpriseRoleId.SuperAdmin]: '超级管理员',
  [EnterpriseRoleId.Member]: '企业员工',
  [EnterpriseRoleId.EnterpriseAdmin]: '企业管理员',
};

export const getEnterpriseRoleDisplayLabel = (
  roleId?: number | null,
  fallbackRoleName?: string | null,
): string => {
  if (roleId === EnterpriseRoleId.SuperAdmin
    || roleId === EnterpriseRoleId.Member
    || roleId === EnterpriseRoleId.EnterpriseAdmin) {
    return ROLE_LABEL_BY_ID[roleId];
  }
  return fallbackRoleName?.trim() || ROLE_LABEL_BY_ID[EnterpriseRoleId.Member];
};

export const isEnterpriseAdminRole = (roleId?: number | null): boolean => (
  roleId === EnterpriseRoleId.EnterpriseAdmin
);

export const pickPrimaryEnterpriseRole = <T extends { id: number; name?: string }>(
  roles?: T[] | null,
): T | undefined => {
  if (!roles?.length) return undefined;
  return roles.find(role => role.id === EnterpriseRoleId.EnterpriseAdmin) ?? roles[0];
};
