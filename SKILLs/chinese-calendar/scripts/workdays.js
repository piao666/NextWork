#!/usr/bin/env node
/**
 * 中国法定节假日 / 工作日计算器（确定性计算，不允许模型心算）
 *
 * 数据源：NateScarlet/holiday-cn —— GitHub Actions 每日从国务院公告抓取，
 * 每条数据带 papers 字段指向 gov.cn 原文。每年一个 JSON：
 *   days[] = { name, date, isOffDay }
 *   isOffDay: true  → 放假（含法定假与周末调休出来的假）
 *   isOffDay: false → 补班（周末上班日）
 *
 * 输出一律 JSON 到 stdout，模型只允许转述，不允许自行加减。
 *
 * 用法：
 *   node workdays.js --month 2026-09
 *   node workdays.js --year 2026
 *   node workdays.js --range 2026-09-01 2026-09-30
 *   node workdays.js --date 2026-09-25
 *   node workdays.js --month 2026-09 --no-cache
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 多源回退：GitHub 直连在国内常被墙，jsdelivr 优先。
const SOURCES = [
  (y) => `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${y}.json`,
  (y) => `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${y}.json`,
  (y) => `https://cdn.statically.io/gh/NateScarlet/holiday-cn/master/${y}.json`,
  (y) => `https://gh-proxy.com/https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${y}.json`,
];

// 缓存放技能目录**外**：技能目录参与启动期的指纹同步（skillManager 按目录指纹
// 决定是否重拷），缓存写进去会让指纹每次都变，触发无谓重拷。
const CACHE_DIR = path.join(os.homedir(), '.nextwork', 'calendar-cache');
// 官方数据一年只发一次，24h 足够新鲜；过期缓存仍会作为离线兜底使用。
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function fail(message, extra = {}) {
  process.stdout.write(JSON.stringify({ success: false, error: message, ...extra }, null, 2) + '\n');
  process.exit(0);
}

function parseArgs(argv) {
  const out = { mode: null, month: null, year: null, range: null, date: null, noCache: false, json: true };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--month') out.month = argv[++i];
    else if (a === '--year') out.year = argv[++i];
    else if (a === '--date') out.date = argv[++i];
    else if (a === '--range') out.range = [argv[++i], argv[++i]];
    else if (a === '--no-cache') out.noCache = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
// 用 UTC 构造，避免本地时区把日期推前/推后一天
const weekdayOf = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

function readCache(year) {
  try {
    const file = path.join(CACHE_DIR, `${year}.json`);
    const stat = fs.statSync(file);
    return { data: JSON.parse(fs.readFileSync(file, 'utf8')), fresh: Date.now() - stat.mtimeMs < CACHE_TTL_MS };
  } catch {
    return null;
  }
}

function writeCache(year, data) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CACHE_DIR, `${year}.json`), JSON.stringify(data));
  } catch {
    // 缓存失败不影响主流程
  }
}

async function fetchYear(year, noCache) {
  const cached = readCache(year);
  if (cached && cached.fresh && !noCache) return { days: cached.data.days, papers: cached.data.papers || [], from: 'cache' };

  for (const buildUrl of SOURCES) {
    const url = buildUrl(year);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = await res.json();
      if (!json || !Array.isArray(json.days)) continue;
      writeCache(year, json);
      return { days: json.days, papers: json.papers || [], from: url };
    } catch {
      // 换下一个源
    }
  }

  // 网络全挂时，过期缓存也好过没有
  if (cached) return { days: cached.data.days, papers: cached.data.papers || [], from: 'stale-cache' };
  return null;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write(
      '用法: node workdays.js --month 2026-09 | --year 2026 | --range <start> <end> | --date 2026-09-25\n',
    );
    return;
  }

  // 解析目标区间
  let start; let end; let label;
  if (args.month) {
    const m = /^(\d{4})-(\d{2})$/.exec(args.month);
    if (!m) fail(`--month 格式应为 YYYY-MM，收到 "${args.month}"`);
    const y = Number(m[1]); const mo = Number(m[2]);
    start = iso(y, mo, 1); end = iso(y, mo, daysInMonth(y, mo)); label = `${y}年${mo}月`;
  } else if (args.year) {
    const y = Number(args.year);
    if (!Number.isInteger(y)) fail(`--year 格式应为 YYYY，收到 "${args.year}"`);
    start = iso(y, 1, 1); end = iso(y, 12, 31); label = `${y}年`;
  } else if (args.range) {
    start = args.range[0]; end = args.range[1]; label = `${start} ~ ${end}`;
  } else if (args.date) {
    start = args.date; end = args.date; label = args.date;
  } else {
    const now = new Date();
    const y = now.getFullYear(); const mo = now.getMonth() + 1;
    start = iso(y, mo, 1); end = iso(y, mo, daysInMonth(y, mo)); label = `${y}年${mo}月（当月）`;
  }

  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRe.test(start) || !dateRe.test(end)) fail('日期格式应为 YYYY-MM-DD');
  if (start > end) fail('起始日期晚于结束日期');

  // 按年取数据（区间可能跨年）
  const startYear = Number(start.slice(0, 4));
  const endYear = Number(end.slice(0, 4));
  const dayMap = new Map();
  const papers = [];
  const sourcesUsed = {};
  const missingYears = [];

  for (let y = startYear; y <= endYear; y++) {
    const got = await fetchYear(y, args.noCache);
    if (!got) { missingYears.push(y); continue; }
    sourcesUsed[y] = got.from;
    for (const p of got.papers) if (!papers.includes(p)) papers.push(p);
    for (const d of got.days) dayMap.set(d.date, d);
  }

  // 逐日判定
  const breakdown = [];
  const holidays = [];
  const makeupWorkdays = [];
  let workdays = 0;

  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor <= last) {
    const y = cursor.getUTCFullYear(); const m = cursor.getUTCMonth() + 1; const d = cursor.getUTCDate();
    const date = iso(y, m, d);
    const weekday = weekdayOf(y, m, d);
    const rec = dayMap.get(date);
    let isWork; let kind;
    // 官方数据同时描述「放假」和「补班」两类特殊日：
    //   isOffDay:true  → 放假；isOffDay:false → 周末补班（要上班）
    // 两条都必须走 rec 分支，只有不在官方列表里的日期才回退到「周一至五 = 工作日」。
    // 补班日正是「30 − 周末 − 假期」这类心算必然漏掉的一天，也是本技能存在的理由。
    if (rec) {
      isWork = !rec.isOffDay;
      kind = rec.isOffDay ? 'holiday' : 'makeup';
    } else {
      isWork = weekday !== 0 && weekday !== 6;
      kind = isWork ? 'weekday' : 'weekend';
    }
    if (isWork) workdays++;
    if (kind === 'holiday') holidays.push({ date, name: rec.name, weekday: WEEKDAY_CN[weekday] });
    if (kind === 'makeup') makeupWorkdays.push({ date, name: rec.name, weekday: WEEKDAY_CN[weekday] });
    breakdown.push({ date, weekday: WEEKDAY_CN[weekday], work: isWork, kind });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const totalDays = breakdown.length;
  const notes = [];
  if (missingYears.length) {
    notes.push(
      `未取得 ${missingYears.join('、')} 年的国务院节假日数据（可能尚未发布，或网络不可用）。该年份仅按「周一至周五 = 工作日」推算，**不含调休与补班**。`,
    );
  }
  if (notes.length === 0) {
    notes.push('数据来自国务院办公厅节假日安排通知，已包含调休补班。');
  }

  process.stdout.write(JSON.stringify({
    success: true,
    label,
    range: { start, end, totalDays },
    workdays,
    restdays: totalDays - workdays,
    holidays,
    makeupWorkdays,
    holidayDataAvailable: missingYears.length === 0,
    sources: sourcesUsed,
    papers,
    notes,
    breakdown,
  }, null, 2) + '\n');
}

main().catch((err) => fail(`计算失败: ${err && err.message ? err.message : String(err)}`));