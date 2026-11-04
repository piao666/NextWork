import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connections: [] as Array<Record<string, (...args: unknown[]) => void>>,
  subscriptions: new Map<string, (frame: { headers: Record<string, string>; body: string }) => void>(),
}));

vi.mock('./endpoints', () => ({ getWebSocketUrl: () => 'wss://example.test/ws' }));
vi.mock('@stomp/stompjs', () => ({ Client: class {
  active = false;
  reconnectDelay = 0;
  constructor(config: Record<string, (...args: unknown[]) => void>) { mocks.connections.push(config); }
  activate() { this.active = true; }
  deactivate() { this.active = false; return Promise.resolve(); }
  subscribe(destination: string, callback: (frame: { headers: Record<string, string>; body: string }) => void) {
    mocks.subscriptions.set(destination, callback);
  }
} }));

import { EmployeeNotificationType } from './employeeUpdateNotification';
import { websocketService } from './websocket';

const UPDATE_EVENT = 'employee-update';
const BROADCAST = '/topic/broadcast';
const listener = vi.fn();

beforeEach(() => {
  mocks.connections.length = 0;
  mocks.subscriptions.clear();
  listener.mockClear();
  websocketService.on(UPDATE_EVENT, listener);
  websocketService.connect('test-token');
  mocks.connections[0].onConnect();
});

afterEach(() => {
  websocketService.off(UPDATE_EVENT, listener);
  websocketService.disconnect();
});

describe('employee update STOMP reception', () => {
  test('receives backend data.id, marks pending updates and delivers later revisions', () => {
    const receive = mocks.subscriptions.get(BROADCAST)!;
    const first = { headers: {}, body: JSON.stringify({ type: EmployeeNotificationType.Update, data: { id: 1001, updateTime: 'first' } }) };
    receive(first);
    receive(first);
    receive({ ...first, body: JSON.stringify({ type: EmployeeNotificationType.Update, data: { id: 1001, updateTime: 'second' } }) });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith({ id: 1001, updateTime: 'second' });
    expect(websocketService.getPendingEmployeeUpdateIds()).toContain(1001);
    websocketService.clearPendingEmployeeUpdateIds([1001]);
    expect(websocketService.getPendingEmployeeUpdateIds()).not.toContain(1001);
  });

  test('deduplicates STOMP message ids and does not discard unversioned events by employee id', () => {
    const receive = mocks.subscriptions.get(BROADCAST)!;
    const body = JSON.stringify({ type: EmployeeNotificationType.Update, data: { id: 1002 } });
    receive({ headers: { 'message-id': 'event-1' }, body });
    receive({ headers: { 'message-id': 'event-1' }, body });
    receive({ headers: { 'message-id': 'event-2' }, body });
    receive({ headers: {}, body });
    receive({ headers: {}, body });
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
