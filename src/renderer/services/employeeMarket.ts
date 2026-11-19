import { store } from '../store';
import { apiGet } from './apiClient';
import { authService } from './auth';
import type { Employee, EmployeeCascadePrimaryNode, EmployeeCascadeSecondaryNode } from './employees';
import { getEmployeeCascadeUrl } from './endpoints';
import { i18nService } from './i18n';
import { websocketService } from './websocket';

export type MarketEmployee = Pick<Employee,
  'id' | 'name' | 'description' | 'avatar' | 'dialogMainTitle' | 'dialogSubTitle' |
  'defaultModel' | 'sortOrder' | 'status'> & { categoryIds?: number[] };
export type MarketSecondary = Omit<EmployeeCascadeSecondaryNode, 'employees'> & { employeeCount: number };
export type MarketPrimary = Omit<EmployeeCascadePrimaryNode, 'children'> & { children: MarketSecondary[] };

const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 128;
const REQUEST_TIMEOUT_MS = 30_000;

export class EmployeeMarketClient {
  private scope = '';
  private generation = 0;
  private cache = new Map<string, { value: unknown; expires: number }>();
  private pending = new Map<string, Promise<unknown>>();

  constructor(
    private readonly request = (url: string) => apiGet(url, undefined, { timeoutMs: REQUEST_TIMEOUT_MS }),
    private readonly getScope = () => {
      const user = authService.getUserInfo();
      return JSON.stringify([getEmployeeCascadeUrl(), store.getState().auth.accountGeneration, user?.id, user?.enterpriseId, user?.deptId, user?.roleId]);
    },
    private readonly getBaseUrl = getEmployeeCascadeUrl,
    private readonly cacheEnabled = false,
  ) {}

  invalidate = () => {
    this.generation++;
    this.cache.clear();
    this.pending.clear();
  };

  private async read<Result>(url: string, validate: (data: unknown) => data is Result, fresh = false, retries = 1): Promise<Result> {
    const scope = this.getScope();
    if (scope !== this.scope) {
      this.scope = scope;
      this.invalidate();
    }
    const cached = this.cache.get(url);
    if (this.cacheEnabled && !fresh && cached && cached.expires > Date.now()) return cached.value as Result;
    if (fresh) this.cache.delete(url);
    const existing = this.pending.get(url);
    if (existing) return existing as Promise<Result>;
    const generation = this.generation;
    const startedAt = performance.now();
    let timer: ReturnType<typeof setTimeout>;
    const task = (async () => {
      try {
        const response = await Promise.race([
          this.request(url),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(i18nService.t('employeeMarketLoadFailed'))), REQUEST_TIMEOUT_MS);
          }),
        ]);
        if (scope !== this.getScope()) {
          throw new Error(i18nService.t('employeeMarketChanged'));
        }
        if (generation !== this.generation) {
          if (retries > 0) return this.read(url, validate, fresh, retries - 1);
          throw new Error(i18nService.t('employeeMarketChanged'));
        }
        const result = response.data as { code?: number; data?: unknown; message?: string } | null;
        if (!response.ok || result?.code !== 200 || !validate(result.data)) {
          throw new Error(result?.message || i18nService.t('employeeMarketLoadFailed'));
        }
        if (this.cacheEnabled) {
          for (const [key, entry] of this.cache) {
            if (entry.expires <= Date.now()) this.cache.delete(key);
          }
          this.cache.delete(url);
          if (this.cache.size >= MAX_CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(url, { value: result.data, expires: Date.now() + CACHE_TTL_MS });
        }
        console.debug('[EmployeeMarket] Request completed', new URL(url).pathname, Math.round(performance.now() - startedAt));
        return result.data;
      } finally {
        clearTimeout(timer!);
      }
    })();
    this.pending.set(url, task);
    try {
      return await task;
    } finally {
      if (this.pending.get(url) === task) this.pending.delete(url);
    }
  }

  private peek<Result>(url: string): Result | undefined {
    if (!this.cacheEnabled || this.scope !== this.getScope()) return undefined;
    const cached = this.cache.get(url);
    return cached && cached.expires > Date.now() ? cached.value as Result : undefined;
  }

  peekSkeleton = () => this.peek<MarketPrimary[]>(`${this.getBaseUrl()}/skeleton`);

  peekEmployees = (primaryId: number, secondaryId: number) => this.peek<MarketEmployee[]>(
    `${this.getBaseUrl()}/employees?primaryId=${primaryId}&secondaryId=${secondaryId}`);

  fetchSkeleton = () => this.read<MarketPrimary[]>(`${this.getBaseUrl()}/skeleton`,
    (data): data is MarketPrimary[] => Array.isArray(data) && data.every(node =>
      Number.isSafeInteger(node?.id) && Array.isArray(node.children) && node.children.every((child: MarketSecondary) => Number.isSafeInteger(child?.id))));

  fetchEmployees = (primaryId: number, secondaryId: number = -1) => this.read<MarketEmployee[]>(
    `${this.getBaseUrl()}/employees?primaryId=${primaryId}&secondaryId=${secondaryId}`,
    (data): data is MarketEmployee[] => Array.isArray(data) && data.every(employee => Number.isSafeInteger(employee?.id)));

  fetchDetail = async (employeeId: number, fresh = false): Promise<Employee> => {
    const baseUrl = this.getBaseUrl().replace(/\/primary-category\/cascade$/, '');
    const employee = await this.read<Employee>(`${baseUrl}/employee/${employeeId}`, (data): data is Employee => {
      if (!data || typeof data !== 'object') return false;
      const value = data as Partial<Employee>;
      return value.id === employeeId && typeof value.name === 'string'
        && typeof value.systemPrompt === 'string' && typeof value.employeeIdentity === 'string';
    }, fresh);
    if (employee.status !== 1) throw new Error(i18nService.t('employeeMarketUnavailable'));
    return employee;
  };

  search = async (keyword: string): Promise<MarketEmployee[]> => {
    const tree = await this.fetchSkeleton();
    const scope = this.getScope();
    const generation = this.generation;
    const lists: MarketEmployee[][] = [];
    for (let offset = 0; offset < tree.length; offset += 3) {
      lists.push(...await Promise.all(tree.slice(offset, offset + 3).map(node => this.fetchEmployees(node.id))));
    }
    const employees = new Map<number, MarketEmployee>();
    for (const employee of lists.flat()) {
      if (!employees.has(employee.id)) employees.set(employee.id, employee);
    }
    const query = keyword.trim().toLowerCase();
    if (scope !== this.getScope() || generation !== this.generation) throw new Error(i18nService.t('employeeMarketChanged'));
    return [...employees.values()].filter(employee => employee.name?.toLowerCase().includes(query));
  };
}

export const employeeMarketService = new EmployeeMarketClient();
websocketService.on('employee-update', employeeMarketService.invalidate);
websocketService.on('employee-status-update', employeeMarketService.invalidate);
websocketService.on('connected', employeeMarketService.invalidate);
