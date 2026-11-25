#!/usr/bin/env node

/**
 * nextclaw —— 云平台 Agent-CLI(企业人员管理 + 账单统计)
 *
 * 单文件、零第三方依赖。所有凭证**现读进程环境变量**,自身零状态、零落盘:
 *   LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN   登录会话 accessToken
 *   LOBSTER_APIKEY_NEXTCLAW_BASE_URL       云平台地址(测试/正式由客户端注入)
 *   LOBSTER_APIKEY_NEXTCLAW_AES_REQUEST_KEY  请求体 AES-256-ECB 密钥(32 字节)
 *   LOBSTER_APIKEY_NEXTCLAW_AES_RESPONSE_KEY 响应体 AES-256-ECB 密钥(32 字节)
 *
 * 约定:POST/PUT/DELETE 的 JSON body 整体 AES 加密成 base64,并带
 * `X-Api-Encrypt: 1`;响应头 `X-Api-Encrypt: true` 时响应体是密文,需解密。
 *
 * 退出码:0 成功 / 1 业务失败 / 2 权限不足 / 3 登录态失效 / 4 网络或协议错误
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const CLI_VERSION = '1.0.0';
const API_PREFIX = '/admin-api/system/agent';
const REQUEST_TIMEOUT_MS = 30000;

/* ------------------------------------------------------------------ *
 * 退出与输出
 * ------------------------------------------------------------------ */

class CliExit extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CliExit';
    this.code = code;
  }
}

/** 打印到 stderr 并以指定退出码结束(经顶层 catch 统一收口,保证 stdout 排空)。 */
const fail = (code, message) => {
  process.stderr.write(`${message}\n`);
  throw new CliExit(code, message);
};

const emitJson = (data, meta) => {
  const payload = { code: 0, data, meta: meta ?? {} };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
};

/** 终端显示宽度:东亚宽字符按 2 列计。 */
const displayWidth = (value) => {
  let width = 0;
  for (const ch of String(value)) {
    const cp = ch.codePointAt(0);
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6);
    width += wide ? 2 : 1;
  }
  return width;
};

const formatCell = (value) => {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

/**
 * 表格式时间:服务端实测返回 epoch 毫秒(`createTime` / `consumptionTime`),
 * 规格 §4 写的是 LocalDateTime —— 以实测为准。`--json` 不做任何转换,保留原值。
 *
 * 阈值 1e12 用来区分毫秒与秒:低于它的就不猜了,原样显示,避免把秒级时间戳
 * 误解成 1970 年。已经是字符串(规格口径)的也原样显示。
 */
const formatTimestamp = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1e12) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

/**
 * 账单里的 tokens 列。规格说 `tokens` 是服务端拼好的展示串,但实测该字段为
 * `null`(2026-10-12,汇总与明细都是),而原始数值一直是齐的 —— 所以回退到
 * `prompt/completion` 自己拼,否则这列在界面上永远是空的。
 */
const tokenPair = (row, promptKey, completionKey) => {
  if (row.tokens !== undefined && row.tokens !== null && row.tokens !== '') return row.tokens;
  const prompt = row[promptKey];
  const completion = row[completionKey];
  if (prompt === undefined && completion === undefined) return '';
  return `${prompt ?? 0}/${completion ?? 0}`;
};

const renderTable = (columns, rows) => {
  const header = columns.map((column) => column.label);
  const cells = rows.map((row) => columns.map((column) => formatCell(
    column.format ? column.format(row) : row[column.key],
  )));
  const widths = columns.map((column, index) =>
    Math.max(displayWidth(column.label), 1, ...cells.map((row) => displayWidth(row[index]))),
  );
  const pad = (text, width) => text + ' '.repeat(Math.max(0, width - displayWidth(text)));
  const lines = [
    header.map((text, index) => pad(text, widths[index])).join('  '),
    widths.map((width) => '-'.repeat(Math.max(width, 1))).join('  '),
    ...cells.map((row) => row.map((text, index) => pad(text, widths[index])).join('  ')),
  ];
  return lines.join('\n');
};

const renderKeyValue = (rows) => {
  const width = Math.max(1, ...rows.map(([key]) => displayWidth(key)));
  return rows
    .map(([key, value]) => `${key}${' '.repeat(Math.max(0, width - displayWidth(key)))}  ${formatCell(value)}`)
    .join('\n');
};

const printLines = (lines) => {
  process.stdout.write(`${lines.filter((line) => line !== undefined && line !== null).join('\n')}\n`);
};

/* ------------------------------------------------------------------ *
 * 环境变量凭证
 * ------------------------------------------------------------------ */

const readEnv = () => ({
  token: (process.env.LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN || '').trim(),
  baseUrl: (process.env.LOBSTER_APIKEY_NEXTCLAW_BASE_URL || '').trim().replace(/\/+$/, ''),
  requestKey: (process.env.LOBSTER_APIKEY_NEXTCLAW_AES_REQUEST_KEY || '').trim(),
  responseKey: (process.env.LOBSTER_APIKEY_NEXTCLAW_AES_RESPONSE_KEY || '').trim(),
});

let env = readEnv();

const requireCredentials = () => {
  const missing = [];
  if (!env.token) missing.push('登录态');
  if (!env.baseUrl) missing.push('BASE_URL');
  if (!env.requestKey) missing.push('AES_REQUEST_KEY');
  if (!env.responseKey) missing.push('AES_RESPONSE_KEY');
  if (missing.length > 0) {
    fail(
      3,
      `未登录或 CLI 凭证未就绪(缺少 ${missing.join('、')})。请在客户端登录后重启客户端再试。`,
    );
  }
  for (const [name, key] of [
    ['AES_REQUEST_KEY', env.requestKey],
    ['AES_RESPONSE_KEY', env.responseKey],
  ]) {
    if (Buffer.byteLength(key, 'utf8') !== 32) {
      fail(3, `CLI 凭证异常:${name} 不是 32 字节。请重启客户端以刷新凭证。`);
    }
  }
};

/* ------------------------------------------------------------------ *
 * AES-256-ECB + PKCS7(base64 承载)
 * ------------------------------------------------------------------ */

const aesTransform = (key32, mode, data) => {
  const cipher = mode === 'enc'
    ? crypto.createCipheriv('aes-256-ecb', Buffer.from(key32, 'utf8'), null)
    : crypto.createDecipheriv('aes-256-ecb', Buffer.from(key32, 'utf8'), null);
  return Buffer.concat([cipher.update(data), cipher.final()]);
};

const encryptBody = (json, key) => aesTransform(key, 'enc', Buffer.from(json, 'utf8')).toString('base64');

const decryptBody = (base64, key) => aesTransform(key, 'dec', Buffer.from(base64, 'base64')).toString('utf8');

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */

const buildUrl = (path, query) => {
  const url = new URL(`${env.baseUrl}${API_PREFIX}/${path}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.append(key, String(value));
    }
  }
  return url;
};

const sendRequest = ({ method, url, body, encrypt }) => new Promise((resolve, reject) => {
  const headers = {
    Authorization: `Bearer ${env.token}`,
    'X-Nextclaw-Client': `cli/${CLI_VERSION}`,
    Accept: 'application/json',
  };

  // 服务端对**写操作**(GET/HEAD 之外)强制要求加密标头:即使这条命令没有 body,
  // 也必须带 `X-Api-Encrypt: 1` 和一份加密后的 JSON(空对象),否则会被网关拦成
  // 「请求未包含加密标头,请检查是否正确配置了加密标头」。
  // 2026-11-17「停用员工账号」即栽在这里:`user enable/disable/delete` 的入参全在
  // query 上、没有 body,旧逻辑判断 `body !== undefined` 不成立,于是从来没带过这个头。
  const requiresEncryptedBody = method !== 'GET' && method !== 'HEAD';
  const shouldSendBody = body !== undefined || (encrypt && requiresEncryptedBody);
  let payload;
  if (shouldSendBody) {
    if (encrypt) {
      payload = encryptBody(JSON.stringify(body ?? {}), env.requestKey);
      headers['X-Api-Encrypt'] = '1';
    } else {
      payload = JSON.stringify(body ?? {});
    }
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload, 'utf8');
  }

  const transport = url.protocol === 'https:' ? https : http;
  const request = transport.request(
    {
      method,
      hostname: url.hostname,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      headers,
      timeout: REQUEST_TIMEOUT_MS,
    },
    (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          raw: Buffer.concat(chunks).toString('utf8'),
        });
      });
    },
  );

  request.on('timeout', () => request.destroy(new Error(`请求超时(${REQUEST_TIMEOUT_MS}ms)`)));
  request.on('error', reject);
  if (payload !== undefined) request.write(payload);
  request.end();
});

/**
 * 解析响应体:优先按 `X-Api-Encrypt: true` 解密,失败则退回原文 —— 403/401 这类
 * 框架层响应可能不走加密通道,不能因此丢掉错误信息。
 */
const parseResponseBody = (response) => {
  const flagged = String(response.headers['x-api-encrypt'] ?? '').toLowerCase() === 'true';
  const candidates = [];
  if (flagged) {
    try {
      candidates.push(decryptBody(response.raw, env.responseKey));
    } catch {
      /* 落到原文再试 */
    }
  }
  candidates.push(response.raw);
  for (const text of candidates) {
    if (!text) continue;
    try {
      return JSON.parse(preserveUnsafeIntegers(text));
    } catch {
      /* 换下一个候选 */
    }
  }
  return null;
};

const callApi = async ({ method, path, query, body, encrypt = true }) => {
  let response;
  try {
    response = await sendRequest({ method, url: buildUrl(path, query), body, encrypt });
  } catch (error) {
    fail(4, `无法连接云平台服务(${env.baseUrl}):${error?.message || error}`);
  }

  const parsed = parseResponseBody(response);
  const code = parsed && typeof parsed.code === 'number' ? parsed.code : null;

  if (response.status === 401 || code === 401) {
    fail(3, '登录态失效。请在客户端重新登录并重启客户端后重试。');
  }
  if (response.status === 403 || code === 403) {
    fail(2, '当前账号无 CLI 权限(需企业管理员或超级管理员角色)。');
  }
  if (code === 1002063000) {
    fail(2, '无权操作该企业。');
  }
  if (parsed === null) {
    fail(4, `无法解析服务端响应(HTTP ${response.status})。`);
  }
  if (response.status >= 400) {
    fail(1, `服务端返回 HTTP ${response.status}${parsed.msg ? `:${parsed.msg}` : ''}`);
  }
  if (code !== 0) {
    fail(1, parsed.msg || `业务处理失败(code=${code ?? 'unknown'})。`);
  }

  return parsed.data;
};

/* ------------------------------------------------------------------ *
 * 雪花 id 无损解析
 * ------------------------------------------------------------------ */

const MAX_SAFE_INTEGER_TEXT = '9007199254740991';

const isSafeIntegerLiteral = (literal) => {
  const digits = literal.replace(/^-/, '').replace(/^0+(?=\d)/, '');
  if (digits.length !== MAX_SAFE_INTEGER_TEXT.length) {
    return digits.length < MAX_SAFE_INTEGER_TEXT.length;
  }
  // 同长度且都是数字,字典序即数值序。
  return digits <= MAX_SAFE_INTEGER_TEXT;
};

/**
 * 把超出 Number.MAX_SAFE_INTEGER 的整数字面量改写成字符串字面量,再交给 JSON.parse。
 *
 * 平台主键是雪花号(19 位),JSON.parse 会把 `1782345678901234567` 变成
 * `1782345678901234600` —— 末位被抹掉。agent 若把这个失真值回传给 user/get、
 * user/update、user/delete,就会打到不存在的 id 上。
 *
 * 这是对规格 §4 字段类型的有意偏离(`Long` → 字符串):id 一律按字符串流转、
 * 原样回传即可;页码、条数、金额等在安全范围内的数值不受影响。字符串内部
 * (包括对象键)原样跳过,不会被误改。
 */
const preserveUnsafeIntegers = (text) => {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '"') {
      const start = index;
      index += 1;
      while (index < text.length) {
        if (text[index] === '\\') {
          index += 2;
          continue;
        }
        if (text[index] === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      out += text.slice(start, index);
      continue;
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const start = index;
      if (ch === '-') index += 1;
      while (index < text.length && text[index] >= '0' && text[index] <= '9') index += 1;
      const literal = text.slice(start, index);
      const tail = text[index];
      // 小数、指数按原样保留(它们的精度问题不在本次范围内)。
      const isPlainInteger = tail !== '.' && tail !== 'e' && tail !== 'E';
      out += isPlainInteger && !isSafeIntegerLiteral(literal) ? `"${literal}"` : literal;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
};

/* ------------------------------------------------------------------ *
 * 参数解析
 * ------------------------------------------------------------------ */

const BOOLEAN_FLAGS = new Set(['json', 'asc', 'desc', 'yes', 'help']);

const parseArgs = (argv) => {
  const positionals = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const name = token.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      flags[name] = true;
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || (next.startsWith('--') && next.length > 2)) {
      flags[name] = true;
      continue;
    }
    flags[name] = next;
    index += 1;
  }
  return { positionals, flags };
};

const putIfSet = (target, key, value) => {
  if (value !== undefined && value !== null && value !== '') target[key] = value;
};

const readJsonFile = (filePath) => {
  let text;
  try {
    text = filePath === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    fail(1, `读取 --file 失败:${error?.message || error}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    fail(1, `--file 不是合法 JSON:${error?.message || error}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(1, '--file 的内容必须是 JSON 对象。');
  }
  return parsed;
};

const withDeptId = (query, flags) => {
  putIfSet(query, 'deptId', flags['dept-id']);
  return query;
};

const withPaging = (query, flags) => {
  putIfSet(query, 'pageNo', flags.page);
  putIfSet(query, 'pageSize', flags.size);
  return query;
};

const buildBillQuery = (flags) => {
  const query = {};
  putIfSet(query, 'startTime', flags.start);
  putIfSet(query, 'endTime', flags.end);
  putIfSet(query, 'employeeName', flags.employee);
  putIfSet(query, 'employeePhone', flags['employee-phone']);
  putIfSet(query, 'groupName', flags.app);
  putIfSet(query, 'modelName', flags.model);
  putIfSet(query, 'minQuota', flags['min-quota']);
  putIfSet(query, 'maxQuota', flags['max-quota']);
  if (flags.asc) query.sortDirection = 'asc';
  if (flags.desc) query.sortDirection = 'desc';
  return withDeptId(query, flags);
};

const splitList = (value) =>
  Array.isArray(value) ? value : String(value).split(',').map((item) => item.trim()).filter(Boolean);

const buildUserBody = (flags, { forUpdate }) => {
  // `--file` 是基线载荷,显式 flag 覆盖它。
  const body = flags.file !== undefined ? { ...readJsonFile(flags.file) } : {};
  // 改密码 / 改角色不在首期开放:更新时这两个字段即使藏在 --file 里也一律剥掉。
  if (forUpdate) {
    for (const key of ['password', 'roleId', 'deptId']) delete body[key];
  }
  const passthrough = [
    ['username', 'username'],
    ['nickname', 'nickname'],
    ['mobile', 'mobile'],
    ['email', 'email'],
    ['sex', 'sex'],
    ['remark', 'remark'],
  ];
  if (!forUpdate) {
    passthrough.push(['password', 'password'], ['role-id', 'roleId']);
  }
  for (const [flag, field] of passthrough) {
    const value = flags[flag];
    if (value === undefined || value === '') continue;
    body[field] = field === 'roleId' && !Number.isNaN(Number(value)) ? Number(value) : value;
  }
  if (flags['post-ids'] !== undefined) body.postIds = splitList(flags['post-ids']);
  return body;
};

/* ------------------------------------------------------------------ *
 * 输出视图
 * ------------------------------------------------------------------ */

const USER_COLUMNS = [
  { key: 'id', label: 'ID' },
  { key: 'username', label: '用户名' },
  { key: 'nickname', label: '昵称' },
  { key: 'mobile', label: '手机号' },
  { key: 'status', label: '状态' },
  { key: 'deptName', label: '部门' },
  { key: 'createTime', label: '创建时间', format: (row) => formatTimestamp(row.createTime) },
];

const withStatusText = (user) => ({
  ...user,
  status: user.status === 0 ? '启用' : user.status === 1 ? '禁用' : user.status,
});

const BILL_USER_COLUMNS = [
  { key: 'userId', label: '用户ID' },
  { key: 'employeeName', label: '员工' },
  { key: 'employeePhone', label: '手机号' },
  { key: 'callCount', label: '调用次数' },
  { label: 'tokens(输入/输出)', format: (row) => tokenPair(row, 'totalPromptTokens', 'totalCompletionTokens') },
  { key: 'totalQuota', label: '消费(元)' },
];

const BILL_APP_COLUMNS = [
  { key: 'groupName', label: '产品组' },
  { key: 'appName', label: '应用' },
  { key: 'callCount', label: '调用次数' },
  { label: 'tokens(输入/输出)', format: (row) => tokenPair(row, 'totalPromptTokens', 'totalCompletionTokens') },
  { key: 'totalQuota', label: '消费(元)' },
];

const BILL_DETAIL_COLUMNS = [
  { key: 'requestId', label: '请求ID' },
  { key: 'consumptionTime', label: '消费时间', format: (row) => formatTimestamp(row.consumptionTime) },
  { key: 'employeeName', label: '员工' },
  { key: 'employeePhone', label: '手机号' },
  { key: 'appName', label: '应用' },
  { key: 'modelName', label: '模型' },
  { label: 'tokens(输入/输出)', format: (row) => tokenPair(row, 'promptTokens', 'completionTokens') },
  { key: 'quota', label: '消费(元)' },
];

const pageMeta = (data, flags) => {
  if (!data || typeof data !== 'object' || !Array.isArray(data.list)) return {};
  return {
    pageNo: Number(flags.page ?? 1),
    pageSize: Number(flags.size ?? 10),
    total: Number(data.total ?? data.list.length),
  };
};

const renderUserList = (data) => {
  const rows = Array.isArray(data?.list) ? data.list.map(withStatusText) : [];
  if (rows.length === 0) return '没有匹配的用户。';
  return `${renderTable(USER_COLUMNS, rows)}\n共 ${data.total ?? rows.length} 条。`;
};

const renderUserDetail = (user) => {
  if (!user || typeof user !== 'object') return '未找到该用户。';
  return renderKeyValue([
    ['ID', user.id],
    ['用户名', user.username],
    ['昵称', user.nickname],
    ['手机号', user.mobile],
    ['邮箱', user.email],
    ['性别', user.sex],
    ['状态', user.status === 0 ? '启用' : user.status === 1 ? '禁用' : user.status],
    ['部门', user.deptName],
    ['企业ID', user.deptId],
    ['角色ID', user.roleId],
    ['备注', user.remark],
    ['创建时间', formatTimestamp(user.createTime)],
  ]);
};

const renderWhoami = (data) => renderKeyValue([
  ['用户ID', data?.userId],
  ['用户名', data?.username],
  ['昵称', data?.nickname],
  ['手机号', data?.mobile],
  ['企业ID', data?.tenantId],
  ['企业名称', data?.tenantName],
  ['角色ID', Array.isArray(data?.roleIds) ? data.roleIds.join(', ') : data?.roleIds],
  ['是否超管', data?.isAdmin ? '是' : '否'],
  ['可操作范围', data?.scope === 'all' ? '全部企业(超管)' : '本企业'],
]);

const renderBillOverview = (data) => {
  const lines = [`总消费:${formatCell(data?.totalAmount)} 元`];
  const topUsers = Array.isArray(data?.topUsers) ? data.topUsers : [];
  if (topUsers.length > 0) {
    lines.push('', '消费 TOP 用户:', renderTable(
      [
        { key: 'userId', label: '用户ID' },
        { key: 'employeeName', label: '员工' },
        { key: 'amount', label: '消费(元)' },
      ],
      topUsers,
    ));
  }
  const topProducts = Array.isArray(data?.topProducts) ? data.topProducts : [];
  if (topProducts.length > 0) {
    lines.push('', '消费 TOP 产品:', renderTable(
      [
        { key: 'groupName', label: '产品组' },
        { key: 'appName', label: '应用' },
        { key: 'amount', label: '消费(元)' },
      ],
      topProducts,
    ));
  }
  return lines.join('\n');
};

/* ------------------------------------------------------------------ *
 * 命令
 * ------------------------------------------------------------------ */

const runWhoami = async (flags) => {
  const data = await callApi({ method: 'GET', path: 'whoami' });
  if (flags.json) return emitJson(data);
  return printLines([renderWhoami(data)]);
};

const runUser = async (action, positionals, flags) => {
  switch (action) {
    case 'list': {
      const query = withPaging(withDeptId({}, flags), flags);
      putIfSet(query, 'username', flags.username);
      putIfSet(query, 'nickname', flags.nickname);
      putIfSet(query, 'mobile', flags.mobile);
      putIfSet(query, 'status', flags.status);
      const data = await callApi({ method: 'GET', path: 'user/page', query });
      if (flags.json) return emitJson(data, pageMeta(data, flags));
      return printLines([renderUserList(data)]);
    }
    case 'get': {
      const id = positionals[0];
      if (!id) fail(1, '用法:nextclaw user get <id> [--dept-id N]');
      const query = withDeptId({ id }, flags);
      const data = await callApi({ method: 'GET', path: 'user/get', query });
      if (flags.json) return emitJson(data);
      return printLines([renderUserDetail(data)]);
    }
    case 'create': {
      const body = buildUserBody(flags, { forUpdate: false });
      if (!body.username) fail(1, '创建用户必须提供 --username。');
      if (!body.password) fail(1, '创建用户必须提供 --password。');
      const data = await callApi({ method: 'POST', path: 'user/create', query: withDeptId({}, flags), body });
      process.stderr.write(`已创建用户,新用户 id=${data}\n`);
      if (flags.json) return emitJson(data);
      return printLines([`已创建用户,新用户 id=${data}`]);
    }
    case 'update': {
      const id = positionals[0];
      if (!id) fail(1, '用法:nextclaw user update <id> [--nickname] [--mobile] ... [--file data.json]');
      // id 以位置参数为唯一真值,--file 里的 id 不得覆盖它。
      const body = { ...buildUserBody(flags, { forUpdate: true }), id };
      const data = await callApi({ method: 'PUT', path: 'user/update', query: withDeptId({}, flags), body });
      process.stderr.write('已更新用户信息。\n');
      if (flags.json) return emitJson(data);
      return printLines(['已更新用户信息。']);
    }
    case 'enable':
    case 'disable': {
      const id = positionals[0];
      if (!id) fail(1, `用法:nextclaw user ${action} <id> [--dept-id N]`);
      const query = withDeptId({ id, status: action === 'enable' ? 0 : 1 }, flags);
      const data = await callApi({ method: 'PUT', path: 'user/update-status', query });
      const text = action === 'enable' ? '已启用该用户。' : '已禁用该用户。';
      process.stderr.write(`${text}\n`);
      if (flags.json) return emitJson(data);
      return printLines([text]);
    }
    case 'delete': {
      const id = positionals[0];
      if (!id) fail(1, '用法:nextclaw user delete <id> --yes [--dept-id N]');
      if (!flags.yes) {
        fail(1, '删除用户不可撤销:确认后请加 --yes 重新执行。');
      }
      const query = withDeptId({ id }, flags);
      const data = await callApi({ method: 'DELETE', path: 'user/delete', query });
      process.stderr.write('已删除该用户。\n');
      if (flags.json) return emitJson(data);
      return printLines(['已删除该用户。']);
    }
    default:
      fail(1, `未知的 user 子命令:${action ?? '(空)'}。可用:list / get / create / update / enable / disable / delete`);
  }
};

const runBill = async (action, flags) => {
  switch (action) {
    case 'overview': {
      const data = await callApi({ method: 'GET', path: 'bill/overview', query: buildBillQuery(flags) });
      if (flags.json) return emitJson(data);
      return printLines([renderBillOverview(data)]);
    }
    case 'user-summary': {
      const data = await callApi({ method: 'GET', path: 'bill/consumption-summary', query: buildBillQuery(flags) });
      if (flags.json) return emitJson(data);
      const rows = Array.isArray(data) ? data : [];
      if (rows.length === 0) return printLines(['没有匹配的消费记录。']);
      return printLines([renderTable(BILL_USER_COLUMNS, rows)]);
    }
    case 'app-summary': {
      const data = await callApi({ method: 'GET', path: 'bill/app-consumption-summary', query: buildBillQuery(flags) });
      if (flags.json) return emitJson(data);
      const rows = Array.isArray(data) ? data : [];
      if (rows.length === 0) return printLines(['没有匹配的消费记录。']);
      return printLines([renderTable(BILL_APP_COLUMNS, rows)]);
    }
    case 'detail': {
      const query = withPaging(buildBillQuery(flags), flags);
      putIfSet(query, 'userId', flags['user-id']);
      const data = await callApi({ method: 'GET', path: 'bill/consumption-detail-page', query });
      if (flags.json) return emitJson(data, pageMeta(data, flags));
      const rows = Array.isArray(data?.list) ? data.list : [];
      if (rows.length === 0) return printLines(['没有匹配的消费明细。']);
      return printLines([renderTable(BILL_DETAIL_COLUMNS, rows), `共 ${data.total ?? rows.length} 条。`]);
    }
    default:
      fail(1, `未知的 bill 子命令:${action ?? '(空)'}。可用:overview / user-summary / app-summary / detail`);
  }
};

/* ------------------------------------------------------------------ *
 * 帮助
 * ------------------------------------------------------------------ */

const HELP_TEXT = `nextclaw —— 云平台 Agent-CLI(企业人员管理 + 账单统计)

用法:
  nextclaw whoami
  nextclaw user  <list|get|create|update|enable|disable|delete> [选项]
  nextclaw bill  <overview|user-summary|app-summary|detail> [选项]

通用选项:
  --json            输出机器可读 JSON({"code":0,"data":...,"meta":{...}})
  --dept-id N       操作指定企业(仅超管 whoami scope=all 有效;企业管理员传他人企业会 403)

人员管理:
  user list   [--username] [--nickname] [--mobile] [--status 0|1] [--page N] [--size N]
  user get    <id>
  user create --username <账号> --nickname <姓名> --mobile <手机号> --password <密码>
              [--email] [--role-id N] [--post-ids 1,2] [--remark] [--file data.json]
  user update <id> [--nickname] [--mobile] [--email] [--sex] [--remark] [--post-ids] [--file data.json]
  user enable <id> | user disable <id>
  user delete <id> --yes

账单统计:
  bill overview      [--start 'yyyy-MM-dd HH:mm:ss'] [--end '...']
  bill user-summary  [--employee] [--employee-phone] [--app] [--model]
                     [--min-quota] [--max-quota] [--asc|--desc] [--start/--end]
  bill app-summary   [同上]
  bill detail        [同上] [--user-id] [--page N] [--size N]

退出码:0 成功 / 1 业务失败 / 2 权限不足 / 3 登录态失效 / 4 网络或协议错误`;

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

const main = async () => {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printLines([HELP_TEXT]);
    return;
  }

  const { positionals, flags } = parseArgs(argv);
  if (positionals.length === 0) {
    printLines([HELP_TEXT]);
    return;
  }

  requireCredentials();

  const [group, action] = positionals;
  if (group === 'whoami') return runWhoami(flags);
  if (group === 'user') return runUser(action, positionals.slice(2), flags);
  if (group === 'bill') return runBill(action, flags);

  fail(1, `未知命令:${group}。运行 nextclaw --help 查看用法。`);
};

main().catch((error) => {
  if (error instanceof CliExit) {
    process.exitCode = error.code;
    return;
  }
  process.stderr.write(`未预期的错误:${error?.stack || error}\n`);
  process.exitCode = 4;
});