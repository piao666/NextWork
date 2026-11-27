import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

/**
 * chat.history 参数契约静态锁（2026-11-16 修复的防回归线）。
 *
 * 现场事故：TolerantDisconnect 断线恢复链路里 chatHistoryContainsRun 发了
 * `{ key: sessionKey }`，网关 schema 只认必须属性 `sessionKey` —— 对账请求被
 * INVALID_REQUEST 拒回，replayHeldChatSends 按「run 状态未知」的保守策略放弃
 * 重发。而被断线吞掉的 chat.send 其实从未送达引擎，「防重复 run」闸就此变成
 * 「吞消息」闸，轮次挂到 1 小时 agent 超时（客户现场 18m57s 截图即此形态）。
 * 同文件其余 11 处 chat.history 调用全部正确，唯独这一处笔误且无运行时覆盖。
 *
 * openclawRuntimeAdapter 依赖 electron 运行时，无法在 vitest 里实例化整类
 * 去做行为级覆盖；这里退而求其次做源码级静态断言：文件内所有 chat.history
 * 调用的请求参数对象必须含 `sessionKey`、不得再出现裸 `key:`。运行时行为
 * 由日志判据（`[TolerantDisconnect] chat.history run check: ... found=`）
 * 在真机上观测。
 */
const ADAPTER_SOURCE = readFileSync(
  new URL('./openclawRuntimeAdapter.ts', import.meta.url),
  'utf8',
);

/** 逐段扫描：每个 chat.history 请求调用的参数对象第一层键。 */
const collectChatHistoryParamKeys = (source: string): Array<Record<string, string[]>> => {
  const lines = source.split('\n');
  const paramObjects: Array<Record<string, string[]>> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("'chat.history'") && !lines[i].includes('OpenClawGatewayMethod.ChatHistory')) continue;
    // 参数对象从调用行起，可能跨多行、中间夹多行注释（1116 修复注释即此形态）。
    // 先剥注释行与 client.request<...> 泛型段（泛型里的 messages? 会被当键）；
    // 两种调用形态：client.request('chat.history', { ... }) 与
    // client.request(OpenClawGatewayMethod.ChatHistory, { ... }) —— 统一锚定
    // 「方法字样后的首个 {」为参数对象体，收口 `}` 后跟 `,` 或 `)`。
    const window = lines
      .slice(i, i + 12)
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n')
      .replace(/request<[^>]*>\s*\(/, 'request(');
    const match = window.match(/(?:'chat\.history'|ChatHistory)[^\{]*\{([\s\S]*?)\}\s*(?:,|\))/);
    if (!match) continue;
    const keys: string[] = [];
    // 对象体按第一层切分：先剥行尾 \r（CRLF 源文件），再按「换行或顶层逗号」拆
    // 片段，每段匹配三种形态：①「键名: 值」②「键名,」结尾的简写 ③纯标识符
    // 片段（简写键被逗号切走后的残留）。不用多行正则锚（^ 在单行多键对象上
    // 失效，1116 修复时踩过）。
    const body = match[1].replace(/\r/g, '');
    for (const piece of body.split(/[\n,]/)) {
      const keyMatch = piece.match(/^\s*(?:\.\.\.)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:\?|:|$)/);
      if (keyMatch && keyMatch[1] !== 'true' && keyMatch[1] !== 'false' && keyMatch[1] !== 'null') {
        keys.push(keyMatch[1]);
      }
    }
    paramObjects.push({ line: String(i + 1), keys });
  }
  return paramObjects;
};

describe('chat.history 请求参数契约（源码静态锁）', () => {
  test('每一处 chat.history 调用都以 sessionKey 为键，不再使用裸 key', () => {
    const paramObjects = collectChatHistoryParamKeys(ADAPTER_SOURCE);
    // 2026-11-16 修复当日基线：adapter 内 12 处调用。若数量变化请同步更新
    // 基线并确认新调用同样满足契约。
    expect(paramObjects.length).toBeGreaterThanOrEqual(12);
    for (const { line, keys } of paramObjects) {
      expect(
        keys,
        `chat.history 调用（源码行 ${line}）参数键应为 sessionKey，实际: ${keys.join(', ')}`,
      ).toContain('sessionKey');
      expect(
        keys,
        `chat.history 调用（源码行 ${line}）不得再出现裸 key:（1116 现场事故形态）`,
      ).not.toContain('key');
    }
  });
});
