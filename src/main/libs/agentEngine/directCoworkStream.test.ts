import { beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * F4: framing in the direct main stream (readSseStream), verified end to end
 * through runDirectTurn. net.fetch is stubbed with SSE text; chunk broadcasts
 * are collected via setDirectChunkBroadcast.
 */
const fetchMock = vi.fn();

vi.mock('electron', () => ({
  net: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

import { runDirectTurn, setDirectChunkBroadcast } from './directCoworkStream';

function sseResponse(chunks: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function frame(content: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}`;
}

function split(text: string, step: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += step) chunks.push(text.slice(i, i + step));
  return chunks;
}

const OPTIONS = { sessionId: 's1', prompt: 'hi', port: 47880, model: 'm' };

let deltas: string[] = [];

beforeEach(() => {
  deltas = [];
  setDirectChunkBroadcast((payload) => {
    deltas.push((payload as { delta: string }).delta);
  });
});

async function run(chunks: string[]): Promise<{ ok: boolean; text: string }> {
  fetchMock.mockImplementation(async () => sseResponse(chunks));
  const result = await runDirectTurn(OPTIONS);
  return { ok: result.ok, text: deltas.join('') };
}

const LF = `${frame('A')}\n\n${frame('B')}\n\n${frame('C')}\n\ndata: [DONE]\n\n`;
const CRLF = LF.replace(/\n/g, '\r\n');

describe('readSseStream F4 framing', () => {
  test('LF: full text', async () => {
    expect(await run([LF])).toEqual({ ok: true, text: 'ABC' });
  });

  test('CRLF: same as LF (previously never split, text lost)', async () => {
    expect(await run([CRLF])).toEqual({ ok: true, text: 'ABC' });
  });

  test('bare CR: same as LF', async () => {
    expect(await run([LF.replace(/\n/g, '\r')])).toEqual({ ok: true, text: 'ABC' });
  });

  test('CRLF split at every chunk size: nothing lost or duplicated', async () => {
    for (let step = 1; step <= 13; step++) {
      deltas = [];
      expect(await run(split(CRLF, step))).toEqual({ ok: true, text: 'ABC' });
    }
  });

  test('frames after [DONE] are not delivered', async () => {
    const text = `${frame('a')}\r\n\r\ndata: [DONE]\r\n\r\n${frame('b')}\r\n\r\n`;
    expect(await run([text])).toEqual({ ok: true, text: 'a' });
  });

  test('proxy single line with no blank line, stream ends: last frame delivered', async () => {
    expect(await run([frame('Z')])).toEqual({ ok: true, text: 'Z' });
  });

  test('proxy single line with no blank line, stream still open: delivered immediately', async () => {
    expect(await run([frame('1'), `\n\n${frame('2')}\n\n`])).toEqual({ ok: true, text: '12' });
  });

  test('single-line JSON cut mid-chunk: no early partial, parsed once complete', async () => {
    const line = frame('whole');
    const mid = Math.floor(line.length / 2);
    expect(await run([line.slice(0, mid), line.slice(mid)])).toEqual({ ok: true, text: 'whole' });
  });
});
