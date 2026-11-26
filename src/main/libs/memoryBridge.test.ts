import { describe, expect, test, vi } from 'vitest';

import { canListenOnLoopback } from '../../../tests/loopback';
import { MemoryErrorCode, MemoryWrite } from '../../shared/memory/constants';
import { McpBridgeServer } from './mcpBridgeServer';

const testIfLoopback = await canListenOnLoopback() ? test : test.skip;
const secret = 'memory-test-secret';
const request = { text: 'remember', agentId: 'main', sessionKey: 'agent:main:lobsterai:desktop' };

describe('memory bridge isolation', () => {
  testIfLoopback('requires authentication, complete context and a ready handler', async () => {
    const server = new McpBridgeServer(secret);
    try {
      await server.start();
      const post = (body: unknown, authenticated = true) => fetch(server.memoryWriteCallbackUrl!, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', ...(authenticated ? { 'x-mcp-bridge-secret': secret } : {}) }, body: JSON.stringify(body) });
      expect((await post(request, false)).status).toBe(401);
      expect((await post(request)).status).toBe(503);
      const handler = vi.fn().mockResolvedValue({ success: false, code: MemoryErrorCode.Unauthorized });
      server.onMemoryWrite(handler);
      expect((await post({ text: 'hello', agentId: 'main' })).status).toBe(400);
      expect(handler).not.toHaveBeenCalled();
      const response = await post(request);
      expect(await response.json()).toMatchObject({ success: false, code: MemoryErrorCode.Unauthorized });
      expect(handler).toHaveBeenCalledWith(request);
      const correction = { ...request, text: 'new value', supersedes: 'old value' };
      await post(correction);
      expect(handler).toHaveBeenLastCalledWith(correction);
    } finally { await server.stop(); }
  });

  testIfLoopback('rejects oversized and malformed bodies without dispatch; hides internal errors', async () => {
    const server = new McpBridgeServer(secret);
    const handler = vi.fn().mockRejectedValue(new Error('private-path'));
    const logging = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await server.start();
      server.onMemoryWrite(handler);
      const post = (body: string) => fetch(server.memoryWriteCallbackUrl!, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', 'x-mcp-bridge-secret': secret }, body });
      expect((await post('{')).status).toBe(400);
      expect((await post(JSON.stringify({ ...request, text: 'x'.repeat(MemoryWrite.MaxTextBytes * 9) }))).status).toBe(413);
      expect(handler).not.toHaveBeenCalled();
      const response = await post(JSON.stringify(request));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('private-path');
    } finally { logging.mockRestore(); await server.stop(); }
  });
});
