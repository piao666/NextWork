export const EmployeeIconName = {
  Search: 'icon-NW_icon_sousuo',
  Added: 'icon-NW_icon_xinjianshuziyuangong',
  Add: 'icon-NW_icon_shuziyuangongtianjia',
  Update: 'icon-NW_icon_yougengxin',
  Updated: 'icon-NW_icon_gengxinchenggong',
  Use: 'icon-NW_icon_xinduihua',
  Success: 'icon-NC_icon_tianjiawancheng1',
  Failure: 'icon-NC_icon_tianjiashibai1',
  Back: 'icon-Nw_icon_fanhui',
  Delete: 'icon-NC_icon_shanchu1',
  DistillationDelete: 'icon-NC_icon_shanchu2',
  Retry: 'icon-NW_icon_zaishiyici',
  Close: 'icon-NC_icon_guanbi',
  Upload: 'icon-NW_icon_shangchuanwenjian',
  SettingsEdit: 'icon-NW_icon_shedingbianji',
  Preview: 'icon-NW_icon_yulan',
  OpenFolder: 'icon-ico_duihuazhong_wenjianjiadakai',
  BatchTasks: 'icon-NW_icon_renwu_piliangcaozuo',
  RenameTask: 'icon-NW_icon_renwu_zhongmingming',
  ShareTask: 'icon-NW_icon_renwu_fenxiang',
} as const;
export type EmployeeIconName = typeof EmployeeIconName[keyof typeof EmployeeIconName];

export const EMPLOYEE_ICON_URL = 'https://at.alicdn.com/t/c/font_5158110_k9k5aoteby.js';

export interface EmployeeIconData {
  viewBox: string;
  paths: string[];
  fills?: string[];
}

export function parseEmployeeIcons(source: string): Record<EmployeeIconName, EmployeeIconData> {
  const entries = Object.values(EmployeeIconName).map(name => {
    const symbol = source.match(new RegExp(`<symbol\\s+id="${name}"[^>]*>([\\s\\S]*?)</symbol>`));
    const viewBox = symbol?.[0].match(/viewBox="([\d.\s-]+)"/)?.[1];
    const pathElements = Array.from(symbol?.[1].matchAll(/<path\s[^>]*>/g) ?? [], match => match[0]);
    const paths = pathElements.map(element => element.match(/\bd="([^"]+)"/)?.[1] ?? '');
    if (!viewBox || paths.length === 0 || paths.some(path => !/^[MmZzLlHhVvCcSsQqTtAaEe\d.,\s+-]+$/.test(path))) {
      throw new Error(`Missing or invalid employee icon: ${name}`);
    }
    if (name === EmployeeIconName.Success || name === EmployeeIconName.Failure) {
      const fills = pathElements.map(element => {
        const fill = element.match(/\bfill="([^"]+)"/)?.[1];
        return fill && /^#(?:[\da-fA-F]{3,4}|[\da-fA-F]{6}|[\da-fA-F]{8})$/.test(fill) ? fill : 'currentColor';
      });
      return [name, { viewBox, paths, fills }];
    }
    return [name, { viewBox, paths }];
  });
  return Object.fromEntries(entries) as Record<EmployeeIconName, EmployeeIconData>;
}

let cachedIcons: Record<EmployeeIconName, EmployeeIconData> | undefined;
let pendingIcons: Promise<Record<EmployeeIconName, EmployeeIconData>> | undefined;

export function getCachedEmployeeIcons() {
  return cachedIcons;
}

export function loadEmployeeIcons(): Promise<Record<EmployeeIconName, EmployeeIconData>> {
  if (cachedIcons) return Promise.resolve(cachedIcons);
  if (!pendingIcons) {
    pendingIcons = fetch(EMPLOYEE_ICON_URL, { signal: AbortSignal.timeout(10000) })
      .then(async response => {
        if (!response.ok) throw new Error(`Employee icon request failed: ${response.status}`);
        cachedIcons = parseEmployeeIcons(await response.text());
        return cachedIcons;
      })
      .catch(error => {
        pendingIcons = undefined;
        console.warn('[EmployeeIcons] Remote icons unavailable; using fallback', error);
        throw error;
      });
  }
  return pendingIcons;
}
