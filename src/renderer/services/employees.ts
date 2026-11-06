/**
 * 员工市场服务
 * 负责从后端获取员工市场数据
 *
 * 数据源为级联接口（/api/admin/digital-employee/primary-category/cascade）：
 * 一次调用返回「一级分类 → 二级分类 → 数字员工」完整级联树，
 * 替代旧的 一级分类/二级分类/员工列表 三趟往返。
 */

import { apiGet } from './apiClient';
import {
  getEmployeeCascadeUrl,
  getEmployeePrimaryCategoryChildrenUrl,
  getEmployeePrimaryCategoryListUrl,
  getEmployeeQuickCommandListUrl,
  getPublicEmployeeListUrl,
} from './endpoints';

// 快捷命令接口（后端返回的完整结构）
export interface QuickCommandFull {
  id: number;
  digitalEmployeeId: number;
  title: string;  // 引导按钮上显示的问题
  prompt: string; // 点击按钮后在输入框中回显的问题
  sortOrder: number;
  isDefault?: boolean; // 是否默认回显到输入框
  operator: string;
  createTime: string;
  updateTime: string;
}

// 快捷命令接口（简化版，用于 Agent）
export interface QuickCommand {
  title: string;  // 引导按钮上显示的问题
  prompt: string; // 点击按钮后在输入框中回显的问题
  isDefault?: boolean; // 是否默认回显到输入框
}

// 员工信息接口（与后端 DigitalEmployeeResponse 对齐）
export interface Employee {
  id: number;
  name: string;
  description: string;
  usageExample: string;
  categories?: Array<{ id: number; name: string }>; // 所属二级分类
  primaryCategories?: Array<{ id: number; name: string }>; // 所属一级分类
  skillIds: string[];
  sortOrder: number;
  status: number; // 1=启用, 0=停用
  systemPrompt: string;
  employeeIdentity: string;
  employeeRole?: string | null;
  employeeUserInfo?: string | null;
  avatar: string;
  dialogMainTitle: string;
  dialogSubTitle: string;
  quickCommands?: QuickCommandFull[]; // 快捷命令列表（级联接口已内嵌完整结构）
  defaultModel?: string; // 默认模型
  operator: string;
  createTime: string;
  updateTime: string; // 所有更新时间（包括内容和状态）
  contentUpdateTime?: string; // 内容更新时间（只有内容字段变化时才更新）
}

// 员工分类接口
export interface EmployeeCategory {
  id: number;
  categoryName: string;
  sortOrder: number;
  status: number; // 1=启用, 0=停用
  operator: string;
  createTime: string;
  updateTime: string;
}

export interface EmployeePrimaryCategory {
  id: number;
  categoryName: string;
  description?: string;
  sortOrder: number;
  status: number;
  isDefault?: boolean;
  operator?: string;
  createTime?: string;
  updateTime?: string;
}

// ===== 以下为旧链路（C1/C2/C3）的类型定义，接口已下线但保留定义 =====

// 分页信息接口
export interface Pageable {
  paged: boolean;
  pageNumber: number;
  pageSize: number;
  offset: number;
  sort: {
    sorted: boolean;
    empty: boolean;
    unsorted: boolean;
  };
  unpaged: boolean;
}

// C3 响应接口
export interface EmployeeListResponse {
  code: number;
  message: string;
  data: Employee[] | {
    totalElements: number;
    totalPages: number;
    pageable: Pageable;
    first: boolean;
    last: boolean;
    size: number;
    content: Employee[];
    number: number;
    sort: {
      sorted: boolean;
      empty: boolean;
      unsorted: boolean;
    };
    numberOfElements: number;
    empty: boolean;
  };
  ok: boolean;
}

// 快捷命令响应接口
export interface EmployeeQuickCommandListResponse {
  code: number;
  message: string;
  data: QuickCommandFull[];
  ok: boolean;
}

// C1 响应接口
export interface EmployeePrimaryCategoryListResponse {
  code: number;
  message: string;
  data: EmployeePrimaryCategory[] | {
    content?: EmployeePrimaryCategory[];
    records?: EmployeePrimaryCategory[];
    list?: EmployeePrimaryCategory[];
    data?: EmployeePrimaryCategory[];
  };
  ok: boolean;
}

// C2 响应接口
export interface EmployeePrimaryCategoryChildrenResponse {
  code: number;
  message: string;
  data: Array<{ id: number; name?: string; categoryName?: string; sortOrder?: number; status?: number }> | {
    content?: Array<{ id: number; name?: string; categoryName?: string; sortOrder?: number; status?: number }>;
    records?: Array<{ id: number; name?: string; categoryName?: string; sortOrder?: number; status?: number }>;
    list?: Array<{ id: number; name?: string; categoryName?: string; sortOrder?: number; status?: number }>;
    data?: Array<{ id: number; name?: string; categoryName?: string; sortOrder?: number; status?: number }>;
  };
  ok: boolean;
}

// 级联树的二级分类节点
export interface EmployeeCascadeSecondaryNode {
  id: number;
  name: string;
  sortOrder: number;
  employees: Employee[];
}

// 级联树节点（带启停状态，status=0 的节点/员工会被 normalizeCascadeTree 过滤）
export interface EmployeePrimaryCascadeNode {
  id: number;
  name: string;
  sortOrder: number;
  status?: number; // 1=启用, 0=停用；缺省视为启用
  children: EmployeeSecondaryCascadeNode[];
}

export interface EmployeeSecondaryCascadeNode {
  id: number;
  name: string;
  sortOrder: number;
  status?: number;
  employees: Employee[];
}

// 级联树的一级分类节点
export interface EmployeeCascadePrimaryNode {
  id: number;
  name: string;
  description?: string;
  isDefault?: boolean;
  sortOrder: number;
  children: EmployeeCascadeSecondaryNode[];
}

export interface EmployeeCascadeResponse {
  code: number;
  message: string;
  data: EmployeeCascadePrimaryNode[] | {
    content?: EmployeeCascadePrimaryNode[];
    records?: EmployeeCascadePrimaryNode[];
    list?: EmployeeCascadePrimaryNode[];
    data?: EmployeeCascadePrimaryNode[];
  };
  ok: boolean;
}

/**
 * 一次拉取完整员工市场级联树（一级 → 二级 → 员工全量）。
 */
export async function fetchEmployeeCascade(): Promise<EmployeeCascadePrimaryNode[]> {
  const url = getEmployeeCascadeUrl();
  console.log('[EmployeesService][Cascade] request:', url);
  const response = await apiGet(url);
  console.log('[EmployeesService][Cascade] response:', response.status, response.statusText);

  if (!response.ok) {
    throw new Error(`获取数字员工市场失败: ${response.status} - ${response.statusText || 'Unknown error'}`);
  }

  const result = response.data as EmployeeCascadeResponse;
  const rawData = result?.data;
  console.log('[EmployeesService][Cascade] body.code:', result?.code, '| message:', result?.message,
    '| data 类型:', Array.isArray(rawData) ? 'array' : Array.isArray(rawData?.content) ? 'content' : typeof rawData);
  if (result.code !== 200 && result.code !== 0) {
    throw new Error(result.message || '获取数字员工市场失败');
  }

  const rawNodes = Array.isArray(rawData)
    ? rawData
    : Array.isArray(rawData?.content)
      ? rawData.content
      : Array.isArray(rawData?.records)
        ? rawData.records
        : Array.isArray(rawData?.list)
          ? rawData.list
          : Array.isArray(rawData?.data)
            ? rawData.data
            : [];

  const nodes = rawNodes
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  // 完整结构日志：一级/二级/员工数量 + 字段键名，便于排查 data 字段与预期不符
  const flattenEmployees = flattenCascadeEmployees(nodes);
  const firstPrimary = nodes[0];
  const firstSecondary = firstPrimary?.children?.[0];
  console.log('[EmployeesService][Cascade] data 解包:', {
    primaryCount: nodes.length,
    secondaryCount: nodes.reduce((sum, node) => sum + (node.children?.length ?? 0), 0),
    employeeCount: flattenEmployees.length,
    primaryKeys: firstPrimary ? Object.keys(firstPrimary) : [],
    secondaryKeys: firstSecondary ? Object.keys(firstSecondary) : [],
    employeeKeys: firstSecondary?.employees?.[0]
      ? Object.keys(firstSecondary.employees[0])
      : [],
  });
  console.log('[EmployeesService][Cascade] nodes:', nodes.map(item => ({
    id: item.id,
    name: item.name,
    isDefault: item.isDefault,
    secondaryCount: item.children?.length ?? 0,
  })));
  return nodes;
}

/**
 * 把级联树里的员工拍平并去重（员工会挂在多个二级节点下）。
 */
export function flattenCascadeEmployees(nodes: EmployeeCascadePrimaryNode[]): Employee[] {
  const employeesById = new Map<number, Employee>();
  for (const primary of nodes) {
    for (const secondary of primary.children ?? []) {
      for (const employee of secondary.employees ?? []) {
        employeesById.set(employee.id, employee);
      }
    }
  }
  return Array.from(employeesById.values())
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

/**
 * 级联树一级节点 → 一级分类（后端用 name，前端类型用 categoryName）。
 */
export function toPrimaryCategories(nodes: EmployeeCascadePrimaryNode[]): EmployeePrimaryCategory[] {
  return nodes.map((node, index) => ({
    id: node.id,
    categoryName: node.name || '未命名分类',
    description: node.description,
    sortOrder: node.sortOrder ?? index,
    status: 1,
    isDefault: node.isDefault,
    operator: '',
    createTime: '',
    updateTime: '',
  }));
}

/**
 * 级联树二级节点 → 二级分类（后端用 name，前端类型用 categoryName）。
 */
export function toCategories(children: EmployeeCascadeSecondaryNode[]): EmployeeCategory[] {
  return (children ?? []).map((node, index) => ({
    id: node.id,
    categoryName: node.name || '未命名分类',
    sortOrder: node.sortOrder ?? index,
    status: 1,
    operator: '',
    createTime: '',
    updateTime: '',
  }));
}

// ===== 级联树规整化（normalizeCascadeTree） =====

/** 展平后的员工：保留原始字段，另附 categoryIds（取自员工自带 categories 引用）. */
export interface CascadeEmployee extends Employee {
  categoryIds: number[];
}

export interface CascadePrimaryCategoryView {
  id: number;
  categoryName: string;
  sortOrder: number;
  status: number;
}

export interface CascadeSecondaryCategoryView {
  id: number;
  categoryName: string;
  sortOrder: number;
  status: number;
}

export interface CascadeNormalization {
  /** 启用的一级分类，按 sortOrder 升序 */
  primaryCategories: CascadePrimaryCategoryView[];
  /** 每个启用一级分类下启用的二级分类，按 sortOrder 升序 */
  categoriesByPrimary: Map<number, CascadeSecondaryCategoryView[]>;
  /** 每个一级分类的默认二级 id：先找「精选」，否则取第一个，无二级为 null */
  defaultCategoryIdByPrimary: Map<number, number | null>;
  /** 每个启用二级分类下启用的员工（含 categoryIds） */
  employeesBySecondary: Map<number, CascadeEmployee[]>;
  /** 全局去重后的启用员工，按 sortOrder 升序 */
  allEmployees: CascadeEmployee[];
}

function isEnabled(status?: number): boolean {
  return (status ?? 1) === 1;
}

/**
 * 把「一级 → 二级 → 员工」级联树规整成前端好用的视图：
 * 过滤停用节点/停用员工、一级/二级按 sortOrder 升序、默认二级「精选」优先、
 * 员工跨二级去重、并把员工自带 categories 引用映射为 categoryIds。
 */
export function normalizeCascadeTree(tree: EmployeePrimaryCascadeNode[]): CascadeNormalization {
  const primaryCategories: CascadePrimaryCategoryView[] = [];
  const categoriesByPrimary = new Map<number, CascadeSecondaryCategoryView[]>();
  const defaultCategoryIdByPrimary = new Map<number, number | null>();
  const employeesBySecondary = new Map<number, CascadeEmployee[]>();
  const allById = new Map<number, CascadeEmployee>();

  const primaries = tree
    .filter(primary => isEnabled(primary.status))
    .sort((a, b) => a.sortOrder - b.sortOrder);

  for (const primary of primaries) {
    const secondaries = (primary.children ?? [])
      .filter(secondary => isEnabled(secondary.status))
      .sort((a, b) => a.sortOrder - b.sortOrder);

    primaryCategories.push({
      id: primary.id,
      categoryName: primary.name || '未命名分类',
      sortOrder: primary.sortOrder,
      status: primary.status ?? 1,
    });

    const featured = secondaries.find(secondary => secondary.name === '精选');
    const defaultSecondary = featured ?? secondaries[0] ?? null;
    defaultCategoryIdByPrimary.set(primary.id, defaultSecondary ? defaultSecondary.id : null);

    categoriesByPrimary.set(primary.id, secondaries.map(secondary => ({
      id: secondary.id,
      categoryName: secondary.name || '未命名分类',
      sortOrder: secondary.sortOrder,
      status: secondary.status ?? 1,
    })));

    for (const secondary of secondaries) {
      const items: CascadeEmployee[] = [];
      for (const employee of secondary.employees ?? []) {
        if (!isEnabled(employee.status)) continue;
        const categoryIds = (employee.categories ?? []).map(category => category.id);
        const item: CascadeEmployee = { ...employee, categoryIds };
        items.push(item);
        if (!allById.has(employee.id)) {
          allById.set(employee.id, item);
        }
      }
      employeesBySecondary.set(secondary.id, items);
    }
  }

  const allEmployees = Array.from(allById.values()).sort((a, b) => a.sortOrder - b.sortOrder);
  return { primaryCategories, categoriesByPrimary, defaultCategoryIdByPrimary, employeesBySecondary, allEmployees };
}

// ===== 以下为旧链路（C1/C2/C3）的请求函数，接口已下线但仍保留定义 =====

export async function fetchEmployeePrimaryCategoryList(): Promise<EmployeePrimaryCategory[]> {
  const url = getEmployeePrimaryCategoryListUrl();
  console.log('[EmployeesService][PrimaryCategories] request:', url);
  const response = await apiGet(url);
  console.log('[EmployeesService][PrimaryCategories] response:', response.status, response.statusText, response.data);

  if (!response.ok) {
    throw new Error(`获取数字员工一级分类失败: ${response.status} - ${response.statusText || 'Unknown error'}`);
  }

  const result = response.data as EmployeePrimaryCategoryListResponse;
  if (result.code !== 200 && result.code !== 0) {
    throw new Error(result.message || '获取数字员工一级分类失败');
  }

  const rawCategories = Array.isArray(result.data)
    ? result.data
    : Array.isArray(result.data?.content)
      ? result.data.content
      : Array.isArray(result.data?.records)
        ? result.data.records
        : Array.isArray(result.data?.list)
          ? result.data.list
          : Array.isArray(result.data?.data)
            ? result.data.data
            : [];

  const categories = rawCategories
    .filter(category => category.status === 1)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  console.log('[EmployeesService][PrimaryCategories] enabled:', categories.map(item => ({
    id: item.id,
    name: item.categoryName,
    isDefault: item.isDefault,
    sortOrder: item.sortOrder,
  })));
  return categories;
}

export async function fetchEmployeeCategoriesByPrimaryCategory(primaryCategoryId: number): Promise<EmployeeCategory[]> {
  const params = new URLSearchParams();
  params.append('all', 'true');
  params.append('status', '1');
  const url = `${getEmployeePrimaryCategoryChildrenUrl(primaryCategoryId)}?${params.toString()}`;
  console.log('[EmployeesService][PrimaryCategoryChildren] request:', { primaryCategoryId, all: true, status: 1, url });
  const response = await apiGet(url);
  console.log('[EmployeesService][PrimaryCategoryChildren] response:', response.status, response.statusText, response.data);

  if (!response.ok) {
    throw new Error(`获取数字员工二级分类失败: ${response.status} - ${response.statusText || 'Unknown error'}`);
  }

  const result = response.data as EmployeePrimaryCategoryChildrenResponse;
  if (result.code !== 200 && result.code !== 0) {
    throw new Error(result.message || '获取数字员工二级分类失败');
  }

  const rawCategories = Array.isArray(result.data)
    ? result.data
    : Array.isArray(result.data?.content)
      ? result.data.content
      : Array.isArray(result.data?.records)
        ? result.data.records
        : Array.isArray(result.data?.list)
          ? result.data.list
          : Array.isArray(result.data?.data)
            ? result.data.data
            : [];

  const categories = rawCategories
    .filter(category => category.status === undefined || category.status === 1)
    .map((category, index) => ({
      id: category.id,
      categoryName: category.categoryName || category.name || '未命名分类',
      sortOrder: category.sortOrder ?? index,
      status: category.status ?? 1,
      operator: '',
      createTime: '',
      updateTime: '',
    }))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  console.log('[EmployeesService][PrimaryCategoryChildren] categories:', categories.map(item => ({
    id: item.id,
    name: item.categoryName,
  })));
  return categories;
}

export async function fetchPublicEmployeeList(
  categoryId?: number,
  name?: string,
  primaryCategoryId?: number,
): Promise<Employee[]> {
  const params = new URLSearchParams();
  params.append('all', 'true');
  params.append('status', '1');
  if (categoryId !== undefined && categoryId !== null) {
    params.append('categoryId', categoryId.toString());
  }
  if (primaryCategoryId !== undefined && primaryCategoryId !== null) {
    params.append('primaryCategoryId', primaryCategoryId.toString());
  }

  if (name !== undefined && name !== null && name.trim() !== '') {
    params.append('name', name.trim());
  }

  const url = `${getPublicEmployeeListUrl()}?${params.toString()}`;
  console.log('[EmployeesService][PublicEmployeeList] request:', { all: true, categoryId, name, primaryCategoryId, url });

  const response = await window.electron.api.fetch({
    url,
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'tenant-id': '1',
    },
  });
  console.log('[EmployeesService][PublicEmployeeList] response:', response.status, response.statusText, response.data);

  if (!response.ok) {
    throw new Error(`获取数字员工列表失败: ${response.status} - ${response.statusText || 'Unknown error'}`);
  }

  const result = response.data as EmployeeListResponse;
  if (result.code !== 200 && result.code !== 0) {
    throw new Error(result.message || '获取数字员工列表失败');
  }

  const rawEmployees = Array.isArray(result.data)
    ? result.data
    : result.data?.content || [];

  const employees = rawEmployees
    .filter(employee => employee.status === 1)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  console.log('[EmployeesService][PublicEmployeeList] employees:', employees.map(item => ({
    id: item.id,
    name: item.name,
    sortOrder: item.sortOrder,
    updateTime: item.updateTime,
  })));
  return employees;
}

export async function fetchEmployeeQuickCommands(employeeId: number): Promise<QuickCommandFull[]> {
  const url = getEmployeeQuickCommandListUrl(employeeId);
  console.log('[EmployeesService][QuickCommands] request:', { employeeId, url });

  const response = await apiGet(url);
  console.log('[EmployeesService][QuickCommands] response:', response.status, response.statusText, response.data);

  if (!response.ok) {
    throw new Error(`获取数字员工快捷命令失败: ${response.status} - ${response.statusText || 'Unknown error'}`);
  }

  const result = response.data as EmployeeQuickCommandListResponse;
  if (result.code !== 200 && result.code !== 0) {
    throw new Error(result.message || '获取数字员工快捷命令失败');
  }

  const commands = (result.data || [])
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  console.log('[EmployeesService][QuickCommands] commands:', commands.map(command => ({
    id: command.id,
    title: command.title,
    isDefault: command.isDefault,
  })));
  return commands;
}

export const employeesService = {
  fetchEmployeeCascade,
  flattenCascadeEmployees,
  toPrimaryCategories,
  toCategories,
  // 保留的旧链路方法（接口已下线，当前无调用方）
  fetchEmployeePrimaryCategoryList,
  fetchEmployeeCategoriesByPrimaryCategory,
  fetchPublicEmployeeList,
  fetchEmployeeQuickCommands,
};
