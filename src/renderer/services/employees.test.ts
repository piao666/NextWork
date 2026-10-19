/**
 * normalizeCascadeTree 纯函数单测
 * 覆盖：一级/二级展平、默认二级（「精选」优先）、员工去重、allEmployees 排序、
 * categoryIds 映射、过滤停用节点、空 children/employees 边界。
 */
import { describe, expect, it } from 'vitest';

import {
  normalizeCascadeTree,
  type EmployeePrimaryCascadeNode,
} from './employees';

const makeEmployeeNode = (overrides: {
  id: number;
  name: string;
  categories?: Array<{ id: number; name: string }>;
  primaryCategories?: Array<{ id: number; name: string }>;
  sortOrder?: number;
  status?: number;
}) => ({
  id: overrides.id,
  name: overrides.name,
  description: `desc-${overrides.name}`,
  usageExample: `usage-${overrides.name}`,
  categories: overrides.categories ?? [],
  primaryCategories: overrides.primaryCategories ?? [],
  skillIds: [] as string[],
  sortOrder: overrides.sortOrder ?? 0,
  status: overrides.status ?? 1,
  systemPrompt: '',
  employeeIdentity: '',
  avatar: '',
  dialogMainTitle: '',
  dialogSubTitle: '',
  operator: '',
  createTime: '',
  updateTime: '',
});

describe('normalizeCascadeTree', () => {
  it('展平一级/二级，defaultCategoryId 优先「精选」', () => {
    const tree: EmployeePrimaryCascadeNode[] = [
      {
        id: 1,
        name: '员工市场',
        sortOrder: 2,
        children: [
          { id: 11, name: '通用', sortOrder: 2, employees: [] },
          { id: 12, name: '精选', sortOrder: 1, employees: [] },
        ],
      },
      {
        id: 2,
        name: '企业专属',
        sortOrder: 1,
        children: [
          { id: 21, name: '财务', sortOrder: 1, employees: [] },
        ],
      },
    ];

    const data = normalizeCascadeTree(tree);

    // 一级按 sortOrder 升序
    expect(data.primaryCategories.map(item => ({ id: item.id, categoryName: item.categoryName })))
      .toEqual([{ id: 2, categoryName: '企业专属' }, { id: 1, categoryName: '员工市场' }]);
    expect(data.primaryCategories[0].id).toBe(2);

    // 二级按 sortOrder 升序，name → categoryName
    const markets = data.categoriesByPrimary.get(1)!;
    expect(markets.map(item => ({ id: item.id, categoryName: item.categoryName })))
      .toEqual([{ id: 12, categoryName: '精选' }, { id: 11, categoryName: '通用' }]);

    // 默认二级：「精选」优先
    expect(data.defaultCategoryIdByPrimary.get(1)).toBe(12);
    expect(data.defaultCategoryIdByPrimary.get(2)).toBe(21);
  });

  it('defaultCategoryId 无「精选」时取第一个二级，无二级为 null', () => {
    const tree: EmployeePrimaryCascadeNode[] = [
      {
        id: 1,
        name: '员工市场',
        sortOrder: 1,
        children: [
          { id: 11, name: '财务', sortOrder: 99, employees: [] },
          { id: 12, name: '法务', sortOrder: 1, employees: [] },
        ],
      },
      {
        id: 2,
        name: '空分类',
        sortOrder: 2,
        children: [],
      },
    ];

    const data = normalizeCascadeTree(tree);

    expect(data.defaultCategoryIdByPrimary.get(1)).toBe(12);
    expect(data.defaultCategoryIdByPrimary.get(2)).toBeNull();
  });

  it('员工去重（跨二级/一级重复挂载只保留一份）并按 sortOrder 排序', () => {
    const employeeA = makeEmployeeNode({
      id: 100,
      name: '财务助手',
      sortOrder: 2,
      categories: [
        { id: 11, name: '财务' },
        { id: 12, name: '精选' },
      ],
      primaryCategories: [{ id: 1, name: '员工市场' }],
    });
    const employeeB = makeEmployeeNode({
      id: 101,
      name: '法务助手',
      sortOrder: 1,
      categories: [{ id: 13, name: '法务' }],
      primaryCategories: [{ id: 1, name: '员工市场' }],
    });

    const tree: EmployeePrimaryCascadeNode[] = [
      {
        id: 1,
        name: '员工市场',
        sortOrder: 1,
        children: [
          { id: 11, name: '财务', sortOrder: 1, employees: [employeeA] },
          // 同一个员工在「精选」下再次出现（同一 id）
          { id: 12, name: '精选', sortOrder: 2, employees: [employeeA] },
          { id: 13, name: '法务', sortOrder: 3, employees: [employeeB] },
        ],
      },
    ];

    const data = normalizeCascadeTree(tree);

    expect(data.employeesBySecondary.get(12)?.map(item => item.id)).toEqual([100]);
    expect(data.allEmployees.map(item => item.id)).toEqual([101, 100]); // sortOrder 升序
  });

  it('员工 categories 引用数组映射为 categoryIds', () => {
    const employeeA = makeEmployeeNode({
      id: 100,
      name: '财务助手',
      categories: [
        { id: 11, name: '财务' },
        { id: 12, name: '精选' },
      ],
    });

    const tree: EmployeePrimaryCascadeNode[] = [
      {
        id: 1,
        name: '员工市场',
        sortOrder: 1,
        children: [{ id: 11, name: '财务', sortOrder: 1, employees: [employeeA] }],
      },
    ];

    const data = normalizeCascadeTree(tree);
    const employee = data.allEmployees[0];
    expect(employee.categoryIds).toEqual([11, 12]);
    // 其余字段原样透传
    expect(employee.name).toBe('财务助手');
  });

  it('过滤停用的一级/二级/员工', () => {
    const tree: EmployeePrimaryCascadeNode[] = [
      {
        id: 1,
        name: '启用一级',
        sortOrder: 1,
        children: [
          { id: 11, name: '启用二级', sortOrder: 1, employees: [
            makeEmployeeNode({ id: 100, name: '启用员工', status: 1 }),
            makeEmployeeNode({ id: 101, name: '停用员工', status: 0 }),
          ] },
          { id: 12, name: '停用二级', status: 0, sortOrder: 2, employees: [
            makeEmployeeNode({ id: 102, name: '不应出现', status: 1 }),
          ] },
        ],
      },
      {
        id: 2,
        name: '停用一级',
        status: 0,
        sortOrder: 2,
        children: [{ id: 21, name: '不应出现', sortOrder: 1, employees: [
          makeEmployeeNode({ id: 103, name: '不应出现', status: 1 }),
        ] }],
      },
    ];

    const data = normalizeCascadeTree(tree);

    expect(data.primaryCategories.map(item => item.id)).toEqual([1]);
    expect([...data.categoriesByPrimary.keys()]).toEqual([1]);
    expect([...data.categoriesByPrimary.get(1)!.map(item => item.id)]).toEqual([11]);
    expect(data.employeesBySecondary.get(11)!.map(item => item.id)).toEqual([100]);
    expect(data.allEmployees.map(item => item.id)).toEqual([100]);
  });

  it('空数组/空 children/空 employees 边界', () => {
    const data = normalizeCascadeTree([]);
    expect(data.primaryCategories).toEqual([]);
    expect(data.allEmployees).toEqual([]);
    expect(data.defaultCategoryIdByPrimary.size).toBe(0);

    const data2 = normalizeCascadeTree([
      { id: 1, name: '空分类', sortOrder: 1, children: [] },
    ]);
    expect(data2.primaryCategories).toHaveLength(1);
    expect(data2.employeesBySecondary.size).toBe(0);
    expect(data2.allEmployees).toEqual([]);
  });
});