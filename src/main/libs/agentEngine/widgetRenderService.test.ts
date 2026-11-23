import { describe, expect, test, vi } from 'vitest';

import { WidgetRenderService, type WidgetRenderServiceDeps } from './widgetRenderService';

const FLASH = 'lobsterai-server/deepseek-v4.1-flash-1017';
const PRO = 'lobsterai-server/deepseek-v4-pro-0813';
const SVG = '<svg viewBox="0 0 10 10"><rect/></svg>';

const createService = (
  generate: WidgetRenderServiceDeps['generate'],
  userMessageId = { value: 'm1' },
) => new WidgetRenderService({
  generate,
  resolveSession: () => ({ sessionId: 's1', userMessageId: userMessageId.value }),
  getFallbackModel: () => 'lobsterai-server/kimi-k3',
  getSystemPrompt: () => 'SYSTEM',
});

const request = (widgetCode: string) => ({ sessionKey: 'agent:main:lobsterai:s1', title: '流程', widgetCode });

describe('WidgetRenderService', () => {
  test('说明书交给 flash 生成，返回替换代码', async () => {
    const generate = vi.fn().mockResolvedValue(`\`\`\`svg\n${SVG}\n\`\`\``);
    const result = await createService(generate).handle(request('修改上一张图: 否\n用户明确不满: 否\n画流程图'));
    expect(result).toEqual({ action: 'replace', widgetCode: SVG, model: FLASH });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({ modelRef: FLASH, system: 'SYSTEM' });
    expect(generate.mock.calls[0][0].input).toContain('画流程图');
  });

  test('出图 system prompt 按图标题 + 说明书选章节', async () => {
    const generate = vi.fn().mockResolvedValue(`\`\`\`svg\n${SVG}\n\`\`\``);
    const getSystemPrompt = vi.fn().mockReturnValue('SYSTEM');
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => 'lobsterai-server/kimi-k3',
      getSystemPrompt,
    });
    await service.handle({
      sessionKey: 'agent:main:lobsterai:s1',
      title: '订单状态机',
      widgetCode: '修改上一张图: 否\n用户明确不满: 否\n画状态机：待支付 → 已支付',
    });
    expect(getSystemPrompt).toHaveBeenCalledWith(expect.stringContaining('订单状态机'));
    expect(getSystemPrompt.mock.calls[0][0]).toContain('画状态机');
  });

  test('主模型已写完整代码：原样放行，不调用出图模型', async () => {
    const generate = vi.fn();
    const result = await createService(generate).handle(request(SVG));
    expect(result).toEqual({ action: 'passthrough' });
    expect(generate).not.toHaveBeenCalled();
  });

  test('flash 失败回落到本轮原模型', async () => {
    const generate = vi.fn()
      .mockRejectedValueOnce(new Error('HTTP 429'))
      .mockResolvedValueOnce(SVG);
    const result = await createService(generate).handle(request('画图'));
    expect(result).toMatchObject({ action: 'replace', model: 'lobsterai-server/kimi-k3' });
    expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, 'lobsterai-server/kimi-k3']);
  });

  test('全部失败时 block 并写明原因', async () => {
    const generate = vi.fn().mockRejectedValue(new Error('boom'));
    const result = await createService(generate).handle(request('画图'));
    expect(result.action).toBe('block');
    expect((result as { reason: string }).reason).toContain('图表生成失败');
  });

  test('用户选的主模型就是 flash 时，flash 超时后回落到 pro，而不是直接 block（2026-11-20 现场）', async () => {
    const generate = vi.fn()
      .mockRejectedValueOnce(new Error('cancelled'))
      .mockResolvedValueOnce(SVG);
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => 'deepseek-v4.1-flash-1017',
      getSystemPrompt: () => 'SYSTEM',
    });
    const result = await service.handle(request('画图'));
    expect(result).toEqual({ action: 'replace', widgetCode: SVG, model: PRO });
    expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, PRO]);
  });

  test('同一张图连续两次明确不满：第二次改用 pro，并带上上一版代码', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const message = { value: 'm1' };
    const service = createService(generate, message);
    await service.handle(request('修改上一张图: 否\n用户明确不满: 否\n画流程图'));
    message.value = 'm2';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n太丑了'));
    message.value = 'm3';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n还是不行'));
    expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, FLASH, PRO]);
    expect(generate.mock.calls[2][0].input).toContain('上一版 widget 代码');
  });

  test('用户中途没表达不满，计数清零，不升 pro', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const message = { value: 'm1' };
    const service = createService(generate, message);
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n不对'));
    message.value = 'm2';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 否\n把 B 加进去'));
    message.value = 'm3';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n不行'));
    expect(generate.mock.calls.every(call => call[0].modelRef === FLASH)).toBe(true);
  });

  test('已取消的请求不再尝试下一个模型', async () => {
    const controller = new AbortController();
    const generate = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    const result = await createService(generate).handle(request('画图'), controller.signal);
    expect(result.action).toBe('block');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test('纯数据图关思考、结构图开思考（shouldThink 按标题 + 说明书判）', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const shouldThink = vi.fn((hint: string) => !hint.includes('趋势'));
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => null,
      getSystemPrompt: () => 'SYSTEM',
      shouldThink,
    });
    await service.handle({ sessionKey: 'k', title: '订单量趋势', widgetCode: '画折线图' });
    await service.handle({ sessionKey: 'k', title: '系统架构', widgetCode: '画架构图' });
    expect(generate.mock.calls.map(call => call[0].thinking)).toEqual([false, true]);
  });

  test('未注入 shouldThink 时默认开思考', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    await createService(generate).handle(request('画图'));
    expect(generate.mock.calls[0][0].thinking).toBe(true);
  });

  describe('思考预算耗尽：同模型关思考重试（2026-11-22）', () => {
    const truncated = () => Object.assign(new Error('Model output was truncated'), { finishReason: 'length' });
    const make = (generate: WidgetRenderServiceDeps['generate'], extra: Partial<WidgetRenderServiceDeps> = {}) =>
      new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
        getSystemPrompt: () => 'SYSTEM',
        repairSevereGeometry: false,
        ...extra,
      });

    test('开思考被 max_tokens 截断：同一个 flash 关思考重来，不回落 qwen', async () => {
      const generate = vi.fn().mockRejectedValueOnce(truncated()).mockResolvedValueOnce(SVG);
      const result = await make(generate).handle(request('画架构图'));
      expect(result).toEqual({ action: 'replace', widgetCode: SVG, model: FLASH });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([[FLASH, true], [FLASH, false]]);
    });

    test('开思考超时：同样关思考重试同一个模型', async () => {
      const generate = vi.fn()
        .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }))
        .mockResolvedValueOnce(SVG);
      const result = await make(generate, { thinkingAttemptTimeoutMs: 20 }).handle(request('画架构图'));
      expect(result).toMatchObject({ action: 'replace', model: FLASH });
      expect(generate.mock.calls.map(call => call[0].thinking)).toEqual([true, false]);
    });

    test('普通错误（如 429）不走关思考重试，直接回落到下一个模型', async () => {
      const generate = vi.fn().mockRejectedValueOnce(new Error('HTTP 429')).mockResolvedValueOnce(SVG);
      const result = await make(generate).handle(request('画架构图'));
      expect(result).toMatchObject({ action: 'replace', model: 'lobsterai-server/qwen3.6-plus' });
      expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, 'lobsterai-server/qwen3.6-plus']);
    });

    test('本来就关思考时被截断：不重试同模型，直接回落', async () => {
      const generate = vi.fn().mockRejectedValueOnce(truncated()).mockResolvedValueOnce(SVG);
      const result = await make(generate, { shouldThink: () => false }).handle(request('画折线图'));
      expect(result).toMatchObject({ model: 'lobsterai-server/qwen3.6-plus' });
      expect(generate).toHaveBeenCalledTimes(2);
    });

    test('用户取消不触发重试', async () => {
      const controller = new AbortController();
      const generate = vi.fn().mockImplementation(async () => {
        controller.abort();
        throw truncated();
      });
      const result = await make(generate).handle(request('画架构图'), controller.signal);
      expect(result.action).toBe('block');
      expect(generate).toHaveBeenCalledTimes(1);
    });

    test('关思考重试仍失败：才回落到原模型', async () => {
      const generate = vi.fn()
        .mockRejectedValueOnce(truncated())
        .mockRejectedValueOnce(new Error('HTTP 500'))
        .mockResolvedValueOnce(SVG);
      const result = await make(generate).handle(request('画架构图'));
      expect(result).toMatchObject({ model: 'lobsterai-server/qwen3.6-plus' });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, false], ['lobsterai-server/qwen3.6-plus', true],
      ]);
    });
  });

  describe('出图后 severe 几何问题：内部关思考修复一次', () => {
    // 文字 x=500 超出 viewBox 宽 200：text-outside-viewbox（severe）。
    const BAD = '<svg viewBox="0 0 200 100"><text x="500" y="20" style="font-size:13px">很长很长的文字</text></svg>';
    const GOOD = '<svg viewBox="0 0 200 100"><text x="20" y="20" style="font-size:13px">正常</text></svg>';
    const make = (generate: WidgetRenderServiceDeps['generate'], extra: Partial<WidgetRenderServiceDeps> = {}) =>
      new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => null,
        getSystemPrompt: () => 'SYSTEM',
        ...extra,
      });

    test('有 severe：带具体问题和上一版代码让同一个模型关思考修一次，用修好的版本', async () => {
      const generate = vi.fn().mockResolvedValueOnce(BAD).mockResolvedValueOnce(GOOD);
      const result = await make(generate).handle(request('画图'));
      expect(result).toEqual({ action: 'replace', widgetCode: GOOD, model: FLASH });
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate.mock.calls[1][0]).toMatchObject({ modelRef: FLASH, thinking: false });
      expect(generate.mock.calls[1][0].input).toContain('几何问题');
      expect(generate.mock.calls[1][0].input).toContain('很长很长的文字');
    });

    test('没有 severe：不触发修复', async () => {
      const generate = vi.fn().mockResolvedValue(GOOD);
      await make(generate).handle(request('画图'));
      expect(generate).toHaveBeenCalledTimes(1);
    });

    test('修完 severe 没有变少：丢弃修复，保留原图', async () => {
      const generate = vi.fn().mockResolvedValue(BAD);
      const result = await make(generate).handle(request('画图'));
      expect(result).toMatchObject({ action: 'replace', widgetCode: BAD });
      expect(generate).toHaveBeenCalledTimes(2);
    });

    test('修复请求失败：保留原图，不拖垮出图', async () => {
      const generate = vi.fn().mockResolvedValueOnce(BAD).mockRejectedValueOnce(new Error('HTTP 503'));
      const result = await make(generate).handle(request('画图'));
      expect(result).toMatchObject({ action: 'replace', widgetCode: BAD, model: FLASH });
    });

    test('repairSevereGeometry=false 时完全不修复', async () => {
      const generate = vi.fn().mockResolvedValue(BAD);
      await make(generate, { repairSevereGeometry: false }).handle(request('画图'));
      expect(generate).toHaveBeenCalledTimes(1);
    });

    test('修复只做一次，不循环', async () => {
      const generate = vi.fn().mockResolvedValue(BAD);
      await make(generate).handle(request('画图'));
      expect(generate.mock.calls.length).toBe(2);
    });
  });

  test('出图结果里写坏的文字 style 声明被程序修好（2026-11-23 Transformer 图文字偏右）', async () => {
    const BROKEN = '<svg viewBox="0 0 200 100"><g style="font-size:13px;text-anchor="middle" transform="translate(0 0)"><text x="100" y="50">居中</text></g></svg>';
    const generate = vi.fn().mockResolvedValue(BROKEN);
    const result = await createService(generate).handle(request('画图'));
    expect(result.action).toBe('replace');
    const code = (result as { widgetCode: string }).widgetCode;
    expect(code).toContain('text-anchor:middle" transform=');
    expect(code).not.toContain('text-anchor="middle"');
  });
});
