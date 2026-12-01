import { describe, expect, test } from 'vitest';

import { withManagedOpenClawModelPolicy } from './openclawManagedModelPolicy';

type Fixture = {
  agents: { defaults: {
    models: Record<string, { alias?: string; params?: Record<string, unknown> }>;
    modelPolicy?: { allow?: string[] };
  } };
  meta?: { migrations?: Record<string, unknown> };
};
const fixture = (refs: string[]): Fixture => ({
  agents: { defaults: { models: Object.fromEntries(refs.map(ref => [ref, {}])) } },
});
const sync = (next: Fixture, previous: Fixture = next): Fixture => (
  withManagedOpenClawModelPolicy(next, previous) as Fixture
);

describe('legacy model policy compatibility', () => {
  test.each([
    'custom_0/DeepSeek V4 Pro', 'custom_0/model\tname', 'custom_0/model\u007f',
    'custom_0/model\nname', 'custom_0/model\rname', 'custom_0/model\u00a0name',
    'custom_0/model\u3000name', 'custom_0/model\ufeffname', 'custom_0/model\u0000name',
    'custom_0/model\u001fname', 'pro\u001fvider/model',
    'custom_0//model', 'custom_0/', '/model', 'unresolved-alias',
    'provider/model*', 'provider/*/nested', 'provider/a /b',
    'provider/**', '*/model', 'provider//model', 'provider/model/',
  ])('retains the entire legacy map when %j cannot be materialized', ref => {
    const original = fixture(['qwen/qwen3.6-plus', ref]);
    const next = sync(original);
    expect(next.agents.defaults.models).toEqual(original.agents.defaults.models);
    expect(next.agents.defaults.modelPolicy).toBeUndefined();
    expect(next.meta?.migrations?.modelPolicyAllowlist).toBeUndefined();
    expect(sync(next)).toEqual(next);
  });

  test.each([
    'custom_0/deepseek-v4-pro', 'openrouter/openai/gpt-oss-120b:free',
    'provider/a/b/c/d/e/f', 'provider / model', 'provider/*', ' provider / namespace / * ',
    'openrouter:auto', 'openrouter:free',
    'provider/model:free@2026.09-22_v2+q4', 'provider/模型-v1', 'provider/mo\u200bdel',
  ])('materializes supported policy reference %j', ref => {
    const next = sync(fixture([ref]));
    expect(next.agents.defaults.modelPolicy).toEqual({ allow: [ref] });
    expect(next.meta?.migrations?.modelPolicyAllowlist).toBe(true);
  });

  test('resolves configured aliases without accepting arbitrary bare references', () => {
    const original = fixture(['anthropic/claude-sonnet-4-6', 'Sonnet']);
    original.agents.defaults.models['anthropic/claude-sonnet-4-6'].alias = 'sonnet';
    expect(sync(original).agents.defaults.modelPolicy?.allow).toEqual(Object.keys(original.agents.defaults.models));
  });

  test('repairs the complete generated invalid policy and clears only its migration marker', () => {
    const refs = ['qwen/qwen3.6-plus', 'custom_0/DeepSeek V4 Pro'];
    const previous = fixture(refs);
    previous.agents.defaults.modelPolicy = { allow: [...refs].reverse() };
    previous.meta = { migrations: { modelPolicyAllowlist: true, unrelated: true } };
    const next = sync(fixture(refs), previous);
    expect(next.agents.defaults.models).toEqual(previous.agents.defaults.models);
    expect(next.agents.defaults.modelPolicy).toBeUndefined();
    expect(next.meta?.migrations).toEqual({ unrelated: true });
    expect(sync(next)).toEqual(next);
  });

  test('defers the whole managed policy when an invalid model is added, then completes after correction', () => {
    const before = sync(fixture(['qwen/qwen3.6-plus']));
    const deferred = sync(fixture(['qwen/qwen3.6-plus', 'custom_0/DeepSeek V4 Pro']), before);
    expect(deferred.agents.defaults.modelPolicy).toBeUndefined();
    expect(deferred.meta?.migrations?.modelPolicyAllowlist).toBeUndefined();
    const corrected = sync(fixture(['qwen/qwen3.6-plus', 'custom_0/deepseek-v4-pro']), deferred);
    expect(corrected.agents.defaults.modelPolicy?.allow).toEqual(Object.keys(corrected.agents.defaults.models));
    expect(corrected.meta?.migrations?.modelPolicyAllowlist).toBe(true);
    expect(sync(corrected)).toEqual(corrected);
  });

  test.each([
    { allow: ['qwen/*'] }, { allow: ['unresolved user policy'] }, { allow: [] }, {},
  ])('preserves authored policy %j despite an invalid legacy model key', policy => {
    const previous = fixture(['qwen/qwen3.6-plus', 'custom_0/DeepSeek V4 Pro']);
    previous.agents.defaults.modelPolicy = policy;
    previous.meta = { migrations: { modelPolicyAllowlist: true } };
    const next = sync(previous);
    expect(next.agents.defaults.modelPolicy).toEqual(policy);
    expect(next.meta?.migrations?.modelPolicyAllowlist).toBe(true);
  });

  // [2026-12-01 改口径] 旧行为（「已迁移且无白名单 → 永远保持不受限」）已废：
  // 那正是服务端下架模型后引擎照样放行的漏洞。现在这个状态会重建白名单，
  // 见下方「rebuilds the managed allowlist …」用例。这里只剩迁移标记的护栏：
  // models 表里全是无法物化的 ref 时，不写白名单、并把标记清掉（引擎契约：
  // 无标记时它自己把 models 表当白名单，不清会让旧表静默降级成元数据）。
  test('clears the migration marker when a migrated unrestricted map cannot be materialized', () => {
    const previous = fixture(['custom_0/DeepSeek V4 Pro']);
    previous.meta = { migrations: { modelPolicyAllowlist: true } };
    const next = sync(previous);
    expect(next.agents.defaults.modelPolicy).toBeUndefined();
    expect(next.meta?.migrations?.modelPolicyAllowlist).toBeUndefined();
    expect(sync(next)).toEqual(next);
  });

  // [2026-12-01] 现场 a797b70c（线上 1.2.0）：定时任务钉的模型被服务端目录下架后，
  // 轮次仍在「模型已不可用」红字下跑成「成功」。客户端三道闸全部命中，但到点轮次是
  // 引擎调度器自己跑的——唯一能拦住它的，是引擎自带的 modelPolicy.allow（不在白名单
  // = model not allowed，根本不调模型）。而该机 openclaw.json 里 modelPolicy 整个不存在
  // + meta.migrations.modelPolicyAllowlist=true：旧逻辑在这个状态下两个入口条件同时为假，
  // 刷新块永远跳过，白名单再也建不回来 = 引擎对任何模型都放行。
  // 修复：这个状态也要重建白名单，内容 = 当前 models 表的全部键。
  test('rebuilds the managed allowlist for a migrated unrestricted model map', () => {
    const previous = fixture(['custom_0/DeepSeek V4 Pro']);
    previous.meta = { migrations: { modelPolicyAllowlist: true } };
    const next = sync(fixture(['qwen/qwen3.6-plus', 'custom_0/deepseek-v4-pro']), previous);
    expect(next.agents.defaults.modelPolicy).toEqual({
      allow: Object.keys(next.agents.defaults.models),
    });
    expect(next.meta?.migrations?.modelPolicyAllowlist).toBe(true);
    // 重建后是标准托管态：再同步一次结果不变（不会每轮都写盘）。
    expect(sync(next)).toEqual(next);
  });

  // 重建不得把非法 ref 写进白名单（引擎 v2026.8.1 会拒掉整份配置）：
  // 仍走「整体推迟」的旧语义——不写白名单 + 清迁移标记（引擎契约，见上一条）。
  test('defers rebuilding a migrated unrestricted map when a model ref cannot be materialized', () => {
    const previous = fixture(['custom_0/DeepSeek V4 Pro']);
    previous.meta = { migrations: { modelPolicyAllowlist: true } };
    const next = sync(fixture(['qwen/qwen3.6-plus', 'custom_0/DeepSeek V4 Pro']), previous);
    expect(next.agents.defaults.modelPolicy).toBeUndefined();
    expect(next.meta?.migrations?.modelPolicyAllowlist).toBeUndefined();
    expect(sync(next)).toEqual(next);
  });

  // models 表为空的安装（尚未拉到目录）：不建空白名单（引擎里空 allow 的语义是
  // 「全部拒绝」，写进去会把所有对话拦死）。这是改动前后都必须成立的护栏。
  test('never writes an empty allowlist when the model map has no entries', () => {
    const previous = fixture([]);
    previous.meta = { migrations: { modelPolicyAllowlist: true } };
    const next = sync(fixture([]), previous);
    expect(next.agents.defaults.modelPolicy).toBeUndefined();
    expect(next.meta?.migrations?.modelPolicyAllowlist).toBe(true);
  });
});