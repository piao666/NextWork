import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const CLI_PATH = path.resolve(__dirname, '../SKILLs/nextclaw/scripts/nextclaw.mjs');

// 与 src/main/libs/nextclawAgentCli.ts 的常量保持一致(服务端 application.yaml 同值)。
const REQUEST_KEY = '52549111389893486934626385991395';
const RESPONSE_KEY = '96103715984234343991809655248883';
const ACCESS_TOKEN = 'test-access-token';

/** 单条用例的最大时长:每个用例要真起一个 node 子进程。 */
const CASE_TIMEOUT_MS = 20000;

const aesTransform = (key: string, mode: 'enc' | 'dec', data: Buffer): Buffer => {
  const cipher = mode === 'enc'
    ? crypto.createCipheriv('aes-256-ecb', Buffer.from(key, 'utf8'), null)
    : crypto.createDecipheriv('aes-256-ecb', Buffer.from(key, 'utf8'), null);
  return Buffer.concat([cipher.update(data), cipher.final()]);
};

const encrypt = (key: string, text: string) =>
  aesTransform(key, 'enc', Buffer.from(text, 'utf8')).toString('base64');

const decrypt = (key: string, base64: string) =>
  aesTransform(key, 'dec', Buffer.from(base64, 'base64')).toString('utf8');

type CapturedRequest = {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
};

type MockReply = {
  /** HTTP 状态码,默认 200。 */
  status?: number;
  /** 是否按 `X-Api-Encrypt: true` 加密返回。默认加密(对齐规格:agent 接口响应恒加密)。 */
  encrypt?: boolean;
  payload?: unknown;
  /**
   * 原始 JSON 文本,优先于 `payload`。用于构造 `payload` 表达不出的载荷 ——
   * JS 的 JSON.stringify 会把 19 位雪花号字面量先变成失真浮点,而 Java 后端
   * 发的是原始 long 字面量。
   */
  rawText?: string;
};

let captured: CapturedRequest[] = [];
let reply: (request: CapturedRequest) => MockReply = () => ({ payload: { code: 0, msg: '', data: null } });
let server: http.Server;
let baseUrl = '';

/** `user update --file` 的基线载荷:故意塞进 id 与首期不开放的字段,验证优先级与剥离。 */
const UPDATE_PAYLOAD_PATH = path.join(os.tmpdir(), 'nextclaw-update-payload.json');

const lastRequest = (): CapturedRequest => {
  expect(captured.length).toBeGreaterThan(0);
  return captured[captured.length - 1];
};

const queryOf = (request: CapturedRequest): URLSearchParams =>
  new URLSearchParams(request.url.split('?')[1] ?? '');

/**
 * 必须用异步 spawn —— spawnSync 会把测试进程的事件循环整体堵死,同进程内的
 * mock server 就无法 accept 连接,子进程只能一直等到请求超时。
 */
const runCli = (
  args: string[],
  envOverrides: Record<string, string> = {},
): Promise<{ status: number; stdout: string; stderr: string }> => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [CLI_PATH, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN: ACCESS_TOKEN,
      LOBSTER_APIKEY_NEXTCLAW_BASE_URL: baseUrl,
      LOBSTER_APIKEY_NEXTCLAW_AES_REQUEST_KEY: REQUEST_KEY,
      LOBSTER_APIKEY_NEXTCLAW_AES_RESPONSE_KEY: RESPONSE_KEY,
      ...envOverrides,
    },
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });
  child.on('error', reject);
  child.on('close', (code) => resolve({ status: code ?? -1, stdout, stderr }));
});

const MISSING_CREDENTIALS: Record<string, string> = {
  LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN: '',
  LOBSTER_APIKEY_NEXTCLAW_BASE_URL: '',
  LOBSTER_APIKEY_NEXTCLAW_AES_REQUEST_KEY: '',
  LOBSTER_APIKEY_NEXTCLAW_AES_RESPONSE_KEY: '',
};

beforeAll(async () => {
  fs.writeFileSync(UPDATE_PAYLOAD_PATH, JSON.stringify({
    id: '9999999999999999999',
    nickname: '不应生效',
    mobile: '13900000000',
    password: 'should-be-stripped',
    roleId: 157,
    deptId: 42,
  }));

  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const request: CapturedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      captured.push(request);

      const { status = 200, encrypt: shouldEncrypt = true, payload, rawText } = reply(request);
      const text = rawText !== undefined ? rawText : JSON.stringify(payload);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (shouldEncrypt) headers['X-Api-Encrypt'] = 'true';
      res.writeHead(status, headers);
      res.end(shouldEncrypt ? encrypt(RESPONSE_KEY, text) : text);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('failed to bind mock server');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  fs.rmSync(UPDATE_PAYLOAD_PATH, { force: true });
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('nextclaw CLI', () => {
  test('缺少凭证时提示未登录并以 exit 3 结束', async () => {
    const result = await runCli(['whoami'], MISSING_CREDENTIALS);

    expect(result.status).toBe(3);
    expect(result.stderr).toContain('未登录或 CLI 凭证未就绪');
  }, CASE_TIMEOUT_MS);

  test('--help 不需要凭证即可输出用法', async () => {
    const result = await runCli(['--help'], MISSING_CREDENTIALS);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('nextclaw whoami');
  }, CASE_TIMEOUT_MS);

  test('whoami:GET 走明文 query,加密响应能被解密', async () => {
    captured = [];
    reply = () => ({
      payload: {
        code: 0,
        msg: '',
        data: { userId: 7, username: 'admin', tenantName: '示例企业', roleIds: [157], scope: 'own' },
      },
    });

    const result = await runCli(['whoami', '--json']);

    expect(result.status).toBe(0);
    const request = lastRequest();
    expect(request.method).toBe('GET');
    expect(request.url).toBe('/admin-api/system/agent/whoami');
    expect(request.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(request.headers['x-nextclaw-client']).toBe('cli/1.0.0');

    const body = JSON.parse(result.stdout);
    expect(body.code).toBe(0);
    expect(body.data.tenantName).toBe('示例企业');
    expect(body.data.scope).toBe('own');
  }, CASE_TIMEOUT_MS);

  test('bill user-summary:参数名映射到接口字段', async () => {
    captured = [];
    reply = () => ({ payload: { code: 0, msg: '', data: [] } });

    const result = await runCli([
      'bill', 'user-summary',
      '--employee', '张三',
      '--app', '通用对话',
      '--model', 'gpt-x',
      '--min-quota', '1',
      '--max-quota', '100',
      '--asc',
      '--start', '2026-10-01 00:00:00',
      '--end', '2026-10-31 23:59:59',
      '--dept-id', '42',
      '--json',
    ]);

    expect(result.status).toBe(0);
    const query = queryOf(lastRequest());
    expect(lastRequest().url.startsWith('/admin-api/system/agent/bill/consumption-summary')).toBe(true);
    expect(query.get('employeeName')).toBe('张三');
    expect(query.get('groupName')).toBe('通用对话');
    expect(query.get('modelName')).toBe('gpt-x');
    expect(query.get('minQuota')).toBe('1');
    expect(query.get('maxQuota')).toBe('100');
    expect(query.get('sortDirection')).toBe('asc');
    expect(query.get('startTime')).toBe('2026-10-01 00:00:00');
    expect(query.get('endTime')).toBe('2026-10-31 23:59:59');
    expect(query.get('deptId')).toBe('42');
    expect(JSON.parse(result.stdout).data).toEqual([]);
  }, CASE_TIMEOUT_MS);

  test('user list:分页参数与中文表头', async () => {
    captured = [];
    reply = () => ({
      payload: {
        code: 0,
        msg: '',
        data: { total: 1, list: [{ id: 3, username: 'z3', nickname: '张三', mobile: '138', status: 0, deptName: '示例企业' }] },
      },
    });

    const result = await runCli(['user', 'list', '--page', '2', '--size', '20']);

    expect(result.status).toBe(0);
    const query = queryOf(lastRequest());
    expect(query.get('pageNo')).toBe('2');
    expect(query.get('pageSize')).toBe('20');
    expect(result.stdout).toContain('用户名');
    expect(result.stdout).toContain('张三');
    expect(result.stdout).toContain('启用');
    expect(result.stdout).toContain('共 1 条');
  }, CASE_TIMEOUT_MS);

  test('user create:body 整体加密且带 X-Api-Encrypt', async () => {
    captured = [];
    reply = () => ({ payload: { code: 0, msg: '', data: 99 } });

    const result = await runCli([
      'user', 'create',
      '--username', 'z3',
      '--nickname', '张三',
      '--mobile', '13800000000',
      '--password', 'p@ss',
      '--role-id', '2',
    ]);

    expect(result.status).toBe(0);
    const request = lastRequest();
    expect(request.method).toBe('POST');
    expect(request.headers['x-api-encrypt']).toBe('1');

    const decoded = JSON.parse(decrypt(REQUEST_KEY, request.body));
    expect(decoded).toEqual({
      username: 'z3',
      nickname: '张三',
      mobile: '13800000000',
      password: 'p@ss',
      roleId: 2,
    });
    expect(result.stdout).toContain('id=99');
  }, CASE_TIMEOUT_MS);

  test('user update:位置参数 id 优先于 --file,且忽略首期不开放的字段', async () => {
    captured = [];
    reply = () => ({ payload: { code: 0, msg: '', data: true } });

    const result = await runCli([
      'user', 'update', '77',
      '--nickname', '张三',
      '--file', UPDATE_PAYLOAD_PATH,
    ]);

    expect(result.status).toBe(0);
    const body = JSON.parse(decrypt(REQUEST_KEY, lastRequest().body));
    // 位置参数是 id 的唯一真值,不允许被 --file 里的 id 覆盖。
    expect(body.id).toBe('77');
    expect(body.nickname).toBe('张三');
    expect(body.mobile).toBe('13900000000');
    expect(body).not.toHaveProperty('password');
    expect(body).not.toHaveProperty('roleId');
    expect(body).not.toHaveProperty('deptId');
  }, CASE_TIMEOUT_MS);

  test('雪花 id 不丢精度:超过 2^53 的整数按字符串保留', async () => {
    captured = [];
    // 直出原始 JSON 文本 —— JSON.stringify 会先把 19 位字面量变成失真浮点,
    // 那样测的就不是 CLI 的解析,而是测试自己的构造。
    reply = () => ({
      rawText: '{"code":0,"msg":"","data":{"total":1,"list":[{"id":1782345678901234567,"username":"z3","status":0}]}}',
    });

    const result = await runCli(['user', 'list', '--json']);

    expect(result.status).toBe(0);
    const body = JSON.parse(result.stdout);
    expect(body.data.list[0].id).toBe('1782345678901234567');
    // 安全范围内的整数仍保持数字,不误伤。
    expect(body.meta.total).toBe(1);
  }, CASE_TIMEOUT_MS);

  test('表格把 epoch 毫秒时间戳转成本地时间', async () => {
    captured = [];
    // 服务端实测时间字段是毫秒数(规格写的是 LocalDateTime),表格必须转可读。
    reply = () => ({
      rawText: '{"code":0,"msg":"","data":{"total":1,"list":[{"id":405,"username":"z3","status":0,"createTime":1791624862744}]}}',
    });

    const result = await runCli(['user', 'list']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    expect(result.stdout).not.toContain('1791624862744');
  }, CASE_TIMEOUT_MS);

  test('tokens 列为 null 时回退到原始 prompt/completion 数值', async () => {
    captured = [];
    // 规格说 tokens 是服务端拼好的展示串,实测为 null —— 回退,否则这列永远空白。
    reply = () => ({
      rawText: '{"code":0,"msg":"","data":[{"userId":398,"employeeName":"曾宜灵","callCount":855,"tokens":null,"totalPromptTokens":158655581,"totalCompletionTokens":875292,"totalQuota":597.943882}]}',
    });

    const result = await runCli(['bill', 'user-summary']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('158655581/875292');
  }, CASE_TIMEOUT_MS);

  test('user delete:缺少 --yes 时拒绝执行', async () => {
    captured = [];
    reply = () => ({ payload: { code: 0, msg: '', data: true } });

    const rejected = await runCli(['user', 'delete', '5']);
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('--yes');
    expect(captured).toHaveLength(0);

    const accepted = await runCli(['user', 'delete', '5', '--yes']);
    expect(accepted.status).toBe(0);
    expect(lastRequest().method).toBe('DELETE');
    expect(queryOf(lastRequest()).get('id')).toBe('5');
    // 同为无 body 的写操作,同样必须带加密标头(2026-11-17 起)。
    expect(lastRequest().headers['x-api-encrypt']).toBe('1');
  }, CASE_TIMEOUT_MS);

  /**
   * 2026-11-17 现场:`user disable` 入参全在 query 上、没有 body,旧逻辑因此
   * 一条加密标头都没带,被网关拦成「请求未包含加密标头」。写操作必须无条件带。
   */
  test('user enable/disable:无 body 也必须带 X-Api-Encrypt 与加密后的空对象', async () => {
    for (const [action, status] of [['enable', '0'], ['disable', '1']] as const) {
      captured = [];
      reply = () => ({ payload: { code: 0, msg: '', data: true } });

      const result = await runCli(['user', action, '4']);

      expect(result.status).toBe(0);
      const request = lastRequest();
      expect(request.method).toBe('PUT');
      expect(request.headers['x-api-encrypt']).toBe('1');
      expect(request.headers['content-type']).toBe('application/json');
      // body 是密文,解出来必须是能解析的 JSON(空对象),不能是空串。
      expect(JSON.parse(decrypt(REQUEST_KEY, request.body))).toEqual({});
      expect(queryOf(request).get('id')).toBe('4');
      expect(queryOf(request).get('status')).toBe(status);
    }
  }, CASE_TIMEOUT_MS);

  test('GET 请求不带加密标头(明文 query 是规格口径)', async () => {
    captured = [];
    reply = () => ({ payload: { code: 0, msg: '', data: { userId: 7 } } });

    const result = await runCli(['whoami']);

    expect(result.status).toBe(0);
    expect(lastRequest().headers['x-api-encrypt']).toBeUndefined();
    expect(lastRequest().body).toBe('');
  }, CASE_TIMEOUT_MS);

  test('跨企业越界 body code 1002063000 → exit 2', async () => {
    captured = [];
    reply = () => ({ payload: { code: 1002063000, msg: '无权操作该企业', data: null } });

    const result = await runCli(['user', 'list', '--dept-id', '77']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('无权操作该企业');
  }, CASE_TIMEOUT_MS);

  test('业务失败 code≠0 → exit 1 且原样透传 msg', async () => {
    captured = [];
    reply = () => ({ payload: { code: 1002001001, msg: '手机号已存在', data: null } });

    const result = await runCli(['user', 'create', '--username', 'z3', '--password', 'xxxx']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('手机号已存在');
  }, CASE_TIMEOUT_MS);

  test('HTTP 401 → exit 3;HTTP 403 → exit 2', async () => {
    captured = [];
    reply = () => ({ status: 401, encrypt: false, payload: { code: 401, msg: '账号未登录' } });
    expect((await runCli(['whoami'])).status).toBe(3);

    captured = [];
    reply = () => ({ status: 403, encrypt: false, payload: { code: 403, msg: '无权限' } });
    const forbidden = await runCli(['whoami']);
    expect(forbidden.status).toBe(2);
    expect(forbidden.stderr).toContain('企业管理员');
  }, CASE_TIMEOUT_MS);

  test('响应未标加密头时按明文解析(框架层错误不能丢信息)', async () => {
    captured = [];
    reply = () => ({ status: 200, encrypt: false, payload: { code: 1002001002, msg: '参数不合法', data: null } });

    const result = await runCli(['whoami']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('参数不合法');
  }, CASE_TIMEOUT_MS);

  test('服务端不可达 → exit 4', async () => {
    const result = await runCli(['whoami'], {
      LOBSTER_APIKEY_NEXTCLAW_BASE_URL: 'http://127.0.0.1:1',
    });
    expect(result.status).toBe(4);
    expect(result.stderr).toContain('无法连接云平台服务');
  }, CASE_TIMEOUT_MS);
});