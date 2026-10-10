import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { classifyErrorKey } = require('../dist-electron/common/coworkErrorClassify.js');

const classifyError = (error) => classifyErrorKey(error) ?? error;

// ==================== Auth errors ====================

test('auth: Anthropic authentication_error', () => {
  assert.equal(classifyError('authentication_error'), 'coworkErrorAuthInvalid');
});

test('auth: DeepSeek authentication_fails', () => {
  assert.equal(classifyError('authentication_fails'), 'coworkErrorAuthInvalid');
});

test('auth: OpenAI api key not valid', () => {
  assert.equal(classifyError('Incorrect API key provided: sk-xxx. You can find your API key at https://platform.openai.com/account/api-keys.'), 'coworkErrorAuthInvalid');
});

test('auth: OpenAI api_key invalid', () => {
  assert.equal(classifyError('api_key is invalid'), 'coworkErrorAuthInvalid');
});

test('auth: Gemini PERMISSION_DENIED', () => {
  assert.equal(classifyError('PERMISSION_DENIED: API key not valid'), 'coworkErrorAuthInvalid');
});

test('auth: HTTP 401', () => {
  assert.equal(classifyError('Request failed with status 401'), 'coworkErrorAuthInvalid');
});

test('auth: unauthorized', () => {
  assert.equal(classifyError('Unauthorized access'), 'coworkErrorAuthInvalid');
});

// ==================== Billing errors ====================

test('billing: DeepSeek insufficient_balance', () => {
  assert.equal(classifyError('insufficient_balance: Your account does not have enough balance'), 'coworkErrorInsufficientBalance');
});

test('billing: OpenAI insufficient_quota', () => {
  assert.equal(classifyError('You exceeded your current quota, please check your plan and billing details. insufficient_quota'), 'coworkErrorInsufficientBalance');
});

test('billing: OpenRouter insufficient credits', () => {
  assert.equal(classifyError('insufficient credits'), 'coworkErrorInsufficientBalance');
});

test('billing: Qwen Arrearage', () => {
  assert.equal(classifyError('Arrearage'), 'coworkErrorInsufficientBalance');
});

test('billing: StepFun 余额不足', () => {
  assert.equal(classifyError('账户余额不足，请充值后重试'), 'coworkErrorInsufficientBalance');
});

test('billing: HTTP 402', () => {
  assert.equal(classifyError('Request failed with status 402'), 'coworkErrorInsufficientBalance');
});

// ⚠️ 回归闸（2026-10-10 诊断包 c4de398a）：**有余额却被报「余额不足」**的那次误报。
// 引擎原文里的 `auth/billing failure` 会被 billing 规则的裸词 `billing` 命中，所以
// ProviderCooldown 规则一旦被挪到 billing 规则后面，这条立刻复发。与
// src/common/coworkErrorClassify.test.ts 的同名用例必须保持一致。
test('billing: provider credential cooldown is NOT reported as insufficient balance', () => {
  const engineText =
    'Inline API key for provider "lobsterai-server" is temporarily disabled after a provider auth/billing failure. Retry after about 297 minutes, or switch to a different auth profile/API key.';
  assert.equal(classifyError(engineText), 'coworkErrorProviderCooldown');
  assert.equal(
    classifyError('inline api key for provider "some-other" is temporarily disabled after a provider billing/auth failure'),
    'coworkErrorProviderCooldown',
  );
  assert.equal(classifyError('Switch to a different auth profile/API key.'), 'coworkErrorProviderCooldown');
});

// ==================== Input too long ====================

test('input: context length exceeded', () => {
  assert.equal(classifyError("This model's maximum context length is 8192 tokens. context length exceeded"), 'coworkErrorInputTooLong');
});

test('input: input too long', () => {
  assert.equal(classifyError('input too long, please reduce your input'), 'coworkErrorInputTooLong');
});

test('input: Qwen Range of input length', () => {
  assert.equal(classifyError('Range of input length should be [1, 6000]'), 'coworkErrorInputTooLong');
});

test('input: HTTP 413', () => {
  assert.equal(classifyError('Request failed with status 413'), 'coworkErrorInputTooLong');
});

test('input: payload too large', () => {
  assert.equal(classifyError('payload too large'), 'coworkErrorInputTooLong');
});

test('input: max_tokens', () => {
  assert.equal(classifyError('max_tokens exceeded'), 'coworkErrorInputTooLong');
});

// ==================== PDF ====================

test('pdf: could not process pdf', () => {
  assert.equal(classifyError('Could not process PDF file'), 'coworkErrorCouldNotProcessPdf');
});

// ==================== Model not found ====================

test('model: model not found', () => {
  assert.equal(classifyError('model not found: gpt-5'), 'coworkErrorModelNotFound');
});

test('model: Qwen Model not exist', () => {
  assert.equal(classifyError('Model not exist'), 'coworkErrorModelNotFound');
});

test('model: Ollama model xxx not found', () => {
  assert.equal(classifyError("model 'llama3' not found"), 'coworkErrorModelNotFound');
});

// ==================== Gateway / connection ====================

test('gateway: disconnect', () => {
  assert.equal(classifyError('gateway disconnected unexpectedly'), 'coworkErrorGatewayDisconnected');
});

test('gateway: client disconnected', () => {
  assert.equal(classifyError('client disconnected'), 'coworkErrorGatewayDisconnected');
});

test('gateway: service restart', () => {
  assert.equal(classifyError('service restart in progress'), 'coworkErrorServiceRestart');
});

test('gateway: draining', () => {
  assert.equal(classifyError('gateway draining for restart'), 'coworkErrorGatewayDraining');
});

// ==================== Content moderation ====================

test('content: Qwen DataInspectionFailed', () => {
  assert.equal(classifyError('DataInspectionFailed'), 'coworkErrorContentFiltered');
});

test('content: content filter', () => {
  assert.equal(classifyError('content filter triggered'), 'coworkErrorContentFiltered');
});

test('content: 审核未通过', () => {
  assert.equal(classifyError('审核未通过'), 'coworkErrorContentFiltered');
});

test('content: StepFun HTTP 451', () => {
  assert.equal(classifyError('Request failed with status 451'), 'coworkErrorContentFiltered');
});

test('content: inappropriate content', () => {
  assert.equal(classifyError('inappropriate content detected'), 'coworkErrorContentFiltered');
});

// ==================== Rate limit ====================

test('rate: HTTP 429', () => {
  assert.equal(classifyError('Request failed with status 429'), 'coworkErrorRateLimit');
});

test('rate: rate_limit', () => {
  assert.equal(classifyError('rate_limit exceeded'), 'coworkErrorRateLimit');
});

test('rate: too many requests', () => {
  assert.equal(classifyError('Too many requests, please slow down'), 'coworkErrorRateLimit');
});

test('capacity: Anthropic overloaded', () => {
  assert.equal(classifyError('overloaded_error: Overloaded'), 'coworkErrorModelOverloaded');
});

test('capacity: Qwen inner 503 system-capacity throttle wins over too-many-requests wording', () => {
  assert.equal(
    classifyError(
      '<503> InternalError.Algo: An error occurred in model serving, error message is: '
        + '[Too many requests. Your requests are being throttled due to system capacity limits. Please try again later.]',
    ),
    'coworkErrorModelOverloaded',
  );
});

test('rate: Gemini RESOURCE_EXHAUSTED', () => {
  assert.equal(classifyError('RESOURCE_EXHAUSTED: quota exceeded'), 'coworkErrorRateLimit');
});

// 引擎（message-patterns 的 rateLimit 表）认 `\btpm\b`，判成限流后又把上游原文
// （NewAPI 自带 `⚠️ ⚠️ ` 前缀）拼上自己的 `⚠️ ` 透出来；本表原先四种措辞一个都不认，
// 于是把一条限流降级成「模型请求失败。可以点「重试」…」。2026-10-09 反馈包
// 「更新下数据看板sheet数据」会话 0c866609 两次中此形。
test('rate: upstream TPM throttle keeps its rate-limit classification', () => {
  assert.equal(
    classifyError('⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4-pro-0813'),
    'coworkErrorRateLimit',
  );
  assert.equal(classifyError('tokens per minute limit exceeded'), 'coworkErrorRateLimit');
  assert.equal(classifyError('tokens per day limit exceeded'), 'coworkErrorRateLimit');
});

// ==================== Network errors ====================

test('network: ECONNREFUSED', () => {
  assert.equal(classifyError('connect ECONNREFUSED 127.0.0.1:443'), 'coworkErrorNetworkError');
});

test('network: ENOTFOUND', () => {
  assert.equal(classifyError('getaddrinfo ENOTFOUND api.example.com'), 'coworkErrorNetworkError');
});

test('network: ETIMEDOUT', () => {
  assert.equal(classifyError('connect ETIMEDOUT 1.2.3.4:443'), 'coworkErrorNetworkError');
});

test('network: could not connect', () => {
  assert.equal(classifyError('could not connect to server'), 'coworkErrorNetworkError');
});

// ==================== Server errors ====================

test('server: internal server error', () => {
  assert.equal(classifyError('Internal Server Error'), 'coworkErrorServerError');
});

test('server: bad gateway', () => {
  assert.equal(classifyError('Bad Gateway'), 'coworkErrorServerError');
});

test('server: HTTP 500', () => {
  assert.equal(classifyError('Request failed with status 500'), 'coworkErrorServerError');
});

test('server: HTTP 502', () => {
  assert.equal(classifyError('Request failed with status 502'), 'coworkErrorServerError');
});

test('server: HTTP 503', () => {
  assert.equal(classifyError('Request failed with status 503'), 'coworkErrorServerError');
});

// ==================== Unrecognized errors (passthrough) ====================

test('unknown: returns original error string', () => {
  const msg = 'Something completely unexpected happened';
  assert.equal(classifyError(msg), msg);
});

test('unknown: empty string', () => {
  assert.equal(classifyError(''), '');
});
