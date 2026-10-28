export function pickAccountFacts(user: Record<string, unknown> | null): Record<string, string> {
  const output: Record<string, string> = {};
  if (!user) return output;
  const fields = { 姓名: ['realName'], 称呼: ['nickname', 'userName'], 部门: ['departmentName'], 组织: ['enterpriseName'] };
  for (const [label, keys] of Object.entries(fields)) {
    const value = keys.map(key => user[key]).find(item => typeof item === 'string' && item.trim());
    if (typeof value === 'string' && value.length <= 200 && !/^用户\d+$/.test(value)) output[label] = value.trim();
  }
  return output;
}
