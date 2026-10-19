import { describe, expect, it } from 'vitest';

import { createDsmlTextFilter } from './deepseekDsmlText';

/** 把若干增量喂进过滤器，返回最终显示的文本。 */
const run = (chunks: string[]): string => {
  const filter = createDsmlTextFilter();
  let out = '';
  for (const chunk of chunks) {
    out += filter.push(chunk);
  }
  out += filter.flush();
  return out;
};

describe('createDsmlTextFilter', () => {
  it('passes ordinary text through untouched', () => {
    expect(run(['你好，', '这是一段普通回复。'])).toBe('你好，这是一段普通回复。');
  });

  it('strips a complete DSML tool-call block', () => {
    const leaked = '好的<|DSML|tool_calls><|DSML|invoke name="Bash">'
      + '<|DSML|invoke parameter name="command">Is /workspace/</|DSML|invoke>'
      + '</|DSML|tool_calls>我来安排。';
    expect(run([leaked])).toBe('好的我来安排。');
  });

  it('strips a block whose opening token was split across chunks', () => {
    expect(run([
      '调研一下<|DSML|tool',
      '_calls><|DSML|invoke name="Bash">ls</|DSML|invoke></|DSML|tool_calls>',
      '然后开始。',
    ])).toBe('调研一下然后开始。');
  });

  it('handles the full-width marker form seen in provider output', () => {
    expect(run(['前言<｜DSML｜tool_calls>中间</｜DSML｜tool_calls>正文'])).toBe('前言正文');
  });

  it('drops an unterminated block at flush instead of leaking half of it', () => {
    expect(run(['好的<|DSML|tool_calls><|DSML|invoke name="Bash">'])).toBe('好的');
  });

  it('does not swallow a lone angle bracket in ordinary prose', () => {
    expect(run(['a < b 成立'])).toBe('a < b 成立');
  });

  it('buffers a trailing prefix that could still become a marker', () => {
    const filter = createDsmlTextFilter();
    // '<' 可能是标记开头：先不吐，等下一个 chunk 判明。
    expect(filter.push('abc<')).toBe('abc');
    // 判明不是标记后，补发。
    expect(filter.push('d')).toBe('<d');
    expect(filter.flush()).toBe('');
  });

  it('emits the same result whether the text arrives whole or byte by byte', () => {
    const whole = '提示<|DSML|tool_calls>x</|DSML|tool_calls>收尾';
    const streamed = run(whole.split(''));
    expect(streamed).toBe('提示收尾');
    expect(run([whole])).toBe('提示收尾');
  });

  it('keeps text that arrives after a recovered block', () => {
    const filter = createDsmlTextFilter();
    let visible = filter.push('A<|DSML|tool_calls>B</|DSML|tool_calls>');
    visible += filter.push('C');
    visible += filter.flush();
    expect(visible).toBe('AC');
  });
});