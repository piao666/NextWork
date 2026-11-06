import { AuthNotificationType, AuthWebSocketEvent } from '@shared/auth/constants';
import { SessionProbeStatus, WebSocketRecoveryPolicy } from '@shared/auth/sessionRecovery';
import { Client } from '@stomp/stompjs';

import { EmployeeNotificationType, employeeUpdateDedupKey } from './employeeUpdateNotification';
import { getWebSocketUrl } from './endpoints';

// WebSocket 消息类型
export interface WebSocketMessage {
  type: string;
  message: string;
  data: any;
  timestamp?: string | number[];
}

// 更新通知数据
export interface EmployeeUpdateNotification {
  employeeId: number;
  employeeName: string;
  version: string;
  updateContent: string;
}

class WebSocketService {
  private client: Client | null = null;
  private allowReconnect = false;
  private reconnectAttempts = 0;
  private recoveryClient: Client | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelayMs: number = WebSocketRecoveryPolicy.InitialDelayMs;
  private listeners: Map<string, Set<(data: any) => void>> = new Map();
  private pendingEmployeeUpdateIds: Set<number> = new Set();
  // 消息去重缓存，防止断网重连时收到重复消息
  private recentMessages: Set<string> = new Set();
  private readonly MAX_DEDUP_CACHE = 200;

  private logLifecycle(message: string): void {
    console.log(`[WebSocket] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('info', 'WebSocket', message);
    } catch {
      return;
    }
  }

  private async recoverConnection(client: Client, token: string): Promise<void> {
    if (this.recoveryClient === client) return;
    this.recoveryClient = client;
    const current = () => this.allowReconnect && this.client === client;
    client.reconnectDelay = 0;
    this.logLifecycle(`Reconnect paused for session check; failures=${this.reconnectAttempts}`);
    try {
      await client.deactivate({ force: true });
      if (!current()) return;
      const { authService } = await import('./auth');
      if (!current()) return;
      const result = await authService.checkWebSocketSession();
      if (!current()) return;
      this.logLifecycle(`Session check finished; status=${result.status}`);
      if (result.status === SessionProbeStatus.Expired || result.status === SessionProbeStatus.Superseded) {
        this.disconnect();
        return;
      }
      this.scheduleReconnect(client, result.accessToken || token);
    } catch (error) {
      if (!current()) return;
      console.warn('[WebSocket] Session check unavailable; retaining login:', error);
      this.scheduleReconnect(client, token);
    }
  }

  private scheduleReconnect(client: Client, token: string): void {
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, WebSocketRecoveryPolicy.MaxDelayMs);
    this.logLifecycle(`Reconnect scheduled; delayMs=${this.retryDelayMs}`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.allowReconnect || this.client !== client) return;
      this.client = null;
      this.recoveryClient = null;
      this.reconnectAttempts = 0;
      this.connect(token);
    }, this.retryDelayMs);
  }

  /**
   * P1: 处理消息并进行去重
   * 防止断网重连时后端补投导致的重复消息
   */
  private processMessage(msg: any, messageSource: string): WebSocketMessage | null {
    try {
      const data = JSON.parse(msg.body);
      
      // 生成消息唯一 ID：优先使用 STOMP message-id，否则用 type + 业务 ID
      const messageId = msg.headers['message-id'] || (data.type === EmployeeNotificationType.Update
        ? employeeUpdateDedupKey(data)
        : `${data.type}_${data.data?.departmentId || data.data?.employeeId || data.data?.id || Date.now()}`);
      
      // P1: 幂等性检查，防止重复消息
      if (messageId && this.recentMessages.has(messageId)) {
        console.debug(`[WebSocket] 重复消息已跳过 (${messageSource}):`, messageId);
        return null;
      }
      
      // 添加到去重缓存
      if (messageId) this.recentMessages.add(messageId);
      
      // FIFO 清理，防止 Set 无限增长
      if (this.recentMessages.size > this.MAX_DEDUP_CACHE) {
        const firstIterator = this.recentMessages.values().next();
        if (!firstIterator.done) {
          this.recentMessages.delete(firstIterator.value);
        }
      }
      
      return data;
    } catch (error) {
      console.error(`[WebSocket] 解析${messageSource}消息失败:`, error);
      return null;
    }
  }

  private rememberEmployeeUpdate(data: any) {
    console.log('[EmployeeUpdate] Notification received', {
      employeeId: data?.employeeId ?? data?.id,
      employeeIds: data?.employeeIds,
      updateTime: data?.updateTime,
    });
    if (data && typeof data.employeeId === 'number') {
      this.pendingEmployeeUpdateIds.add(data.employeeId);
      return;
    }
    if (data && typeof data.id === 'number') {
      this.pendingEmployeeUpdateIds.add(data.id);
      return;
    }
    if (data && Array.isArray(data.employeeIds)) {
      data.employeeIds.forEach((id: unknown) => {
        if (typeof id === 'number') {
          this.pendingEmployeeUpdateIds.add(id);
        }
      });
    }
  }

  /**
   * 初始化 WebSocket 连接
   */
  connect(token: string) {
    if (this.client && this.client.active) {
      console.log('[WebSocket] 连接已存在，跳过重复连接');
      return;
    }
    
    const wsUrl = getWebSocketUrl();
    const endpoint = new URL(wsUrl);
    this.logLifecycle(`Connection requested; endpoint=${endpoint.origin}${endpoint.pathname}`);
    console.log('[WebSocket] 🔌 准备连接 WebSocket');
    console.log('[WebSocket] URL:', wsUrl);
    
    // P0: 对 token 进行 URL 编码，防止特殊字符导致后端解析失败
    const buildUrl = (value: string) => `${wsUrl}?token=${encodeURIComponent(value)}`;

    const fullWsUrl = buildUrl(token);
    console.log('[WebSocket] 完整连接 URL (不含token):', wsUrl + '?token=***');
    
    this.allowReconnect = true;
    const isCurrentConnection = () => this.allowReconnect && this.client === client;
    const client = new Client({
      brokerURL: fullWsUrl,
      // 主进程的 passive refresh 只把新 token 写进 sqlite，不推给渲染层；
      // 渲染层手里的 userConfig.userInfo.token 可能已经过期。于是首跳必 1006，
      // STOMP 内部重连又是同一个 brokerURL，只能靠第 5 次失败后的
      // recoverConnection 会话探测换 token —— 表现为「败 5 次、等 6 秒才连上」。
      // stompjs 7.3 每次 _connect 都会先 await beforeConnect 再读 brokerURL
      // （client.js:422 / 525），所以在这里取一次主进程的最新 token 即可。
      beforeConnect: async (target) => {
        if (!isCurrentConnection()) return;
        try {
          const latest = await window.electron?.auth?.getAccessToken?.();
          if (!latest || !isCurrentConnection()) return;
          const next = buildUrl(latest);
          if (next === target.brokerURL) return;
          target.brokerURL = next;
          // 只记事实、不记 token：看到这行就说明主进程那份和渲染层手里那份
          // 确实不一样，按新的重连；看不到就说明首跳时还来得及，或主进程也没换。
          this.logLifecycle('beforeConnect: swapped in the latest access token');
        } catch (error) {
          console.warn('[WebSocket] 取最新 token 失败，沿用当前 token:', error);
        }
      },
      // P2: 重连 jitter，避免滚动重启时所有客户端同时重连造成惊群效应
      reconnectDelay: this.retryDelayMs + Math.random() * 1000,
      connectionTimeout: WebSocketRecoveryPolicy.ConnectionTimeoutMs,
      // P0: 心跳配置，与后端保持一致（10s），防止 Nginx 30s 超时断开连接
      heartbeatIncoming: 10000,  // 期望服务端每 10s 发一次心跳
      heartbeatOutgoing: 10000,  // 客户端每 10s 发一次心跳
      
      onConnect: () => {
        if (!isCurrentConnection()) return;
        this.logLifecycle('STOMP connected');
        console.log('[WebSocket] ✅ 连接成功！');
        console.log('[WebSocket] 🔗 开始订阅频道...');
        this.reconnectAttempts = 0;
        this.retryDelayMs = WebSocketRecoveryPolicy.InitialDelayMs;
        
        // 订阅广播频道（所有人都能收到）
        console.log('[WebSocket] 订阅广播频道: /topic/broadcast');
        client.subscribe('/topic/broadcast', (msg) => {
          if (!isCurrentConnection()) return;
          const data = this.processMessage(msg, '广播');
          if (!data) return; // 重复消息或解析失败，跳过
          
          console.log('[WebSocket] 收到广播:', data);
          console.log('[WebSocket] 广播消息类型:', data.type);
          this.notifyListeners('broadcast', data);
          
          // 如果是员工内容更新通知，触发特定监听器
          if (data.type === EmployeeNotificationType.Update) {
            console.log('[WebSocket] 广播中检测到员工内容更新，触发 employee-update 事件');
            console.log('[WebSocket] data.data 详细内容:', JSON.stringify(data.data, null, 2));
            this.rememberEmployeeUpdate(data.data);
            this.notifyListeners('employee-update', data.data);
          }

          if (data.type === 'MODEL_AUTH_CHANGED') {
            console.log('[WebSocket] detected MODEL_AUTH_CHANGED, triggering model-list-update');
            this.notifyListeners('model-list-update', data.data);
          }
          
          // 如果是员工状态更新通知（禁用/启用），触发特定监听器  
          if (data.type === 'EMPLOYEE_STATUS_CHANGE' || data.type === 'EMPLOYEE_STATUS_UPDATE') {
            console.log('[WebSocket] 广播中检测到员工状态更新，触发 employee-status-update 事件, data:', data.data);
            this.notifyListeners('employee-status-update', data.data);
          }
          
          // 如果是系统警告且内容是模型缓存刷新，触发模型列表更新
          if (data.type === 'SYSTEM_ALERT' && data.message === '模型类型缓存已刷新') {
            console.log('[WebSocket] 广播中检测到模型缓存刷新，触发 model-list-update 事件');
            this.notifyListeners('model-list-update', data.data);
          }

          // 企业 logo 变更（后端推送 { type: 'ENTERPRISE_LOGO_CHANGED', data: { action: 'upload'|'delete' } }）
          // 消息体不含 logoUrl，仅作为信号：upload → 重新拉取接口；delete → 清除本地图标。
          if (data.type === 'ENTERPRISE_LOGO_CHANGED') {
            console.log('[WebSocket] 广播中检测到企业 logo 变更，触发 logo-update 事件:', data.data);
            this.notifyListeners('logo-update', data.data);
          }
        });

        // 订阅个人通知（仅自己收到，按租户推送）
        console.log('[WebSocket] 订阅个人通知: /user/queue/notifications');
        client.subscribe('/user/queue/notifications', (msg) => {
          if (!isCurrentConnection()) return;
          const data = this.processMessage(msg, '个人通知');
          if (!data) return; // 重复消息或解析失败，跳过

          if (data.type === AuthNotificationType.AccountDisabled) {
            this.logLifecycle(`ACCOUNT_DISABLED received; destination=/user/queue/notifications; listeners=${this.listeners.get(AuthWebSocketEvent.AccountDisabled)?.size ?? 0}`);
            this.disconnect();
            console.warn('[WebSocket] Account disabled; reconnect stopped');
            this.notifyListeners(AuthWebSocketEvent.AccountDisabled, data);
            return;
          }

          console.log('[WebSocket] 收到个人通知:', data);
          this.notifyListeners('notification', data);

          // 服务端管理指令（Command Dispatcher）：整体转发给
          // commandDispatcherService，验签/执行/回执全部在主进程完成。
          if (
            data.type === 'REMEDIATION_SCRIPT' ||
            data.type === 'FORCE_EXIT' ||
            data.type === 'KICK_OFFLINE'
          ) {
            console.log('[WebSocket] 检测到管理指令，转发 command-dispatch:', data.type);
            this.notifyListeners('command-dispatch', data);
            return;
          }

          if (data.type === 'MODEL_AUTH_CHANGED') {
            console.log('[WebSocket] detected MODEL_AUTH_CHANGED from personal notification, triggering model-list-update');
            this.notifyListeners('model-list-update', data.data);
          }
          
          // 如果是员工更新通知，触发特定监听器
          if (data.type === EmployeeNotificationType.Update) {
            console.log('[WebSocket] 个人通知中检测到员工更新');
            this.rememberEmployeeUpdate(data.data);
            this.notifyListeners('employee-update', data.data);
          }
          
          // 如果是模型列表更新通知，触发特定监听器
          if (data.type === 'NOTIFICATION' && data.message === '部门模型配置已更新') {
            console.log('[WebSocket] 个人通知中检测到模型列表更新');
            this.notifyListeners('model-list-update', data.data);
          }

          // 企业 logo 变更（个人通知渠道，租户级投递）
          if (data.type === 'ENTERPRISE_LOGO_CHANGED') {
            console.log('[WebSocket] 个人通知中检测到企业 logo 变更，触发 logo-update 事件:', data.data);
            this.notifyListeners('logo-update', data.data);
          }
        });

        // P3: 订阅完成后立即触发就绪事件，并主动拉取最新数据
        this.logLifecycle('Personal subscription sent; destination=/user/queue/notifications; broker acknowledgement not requested');
        // 不再依赖固定延迟（可能不够），而是通过 API 主动同步数据
        console.log('[WebSocket] ✅ 所有频道订阅完成');
        console.log('[WebSocket] 📡 触发 connected 事件，通知组件连接就绪');
        this.notifyListeners('connected', { ready: true });
      },
      
      onDisconnect: () => {
        console.log('[WebSocket] 连接断开');
      },
      
      onStompError: (frame) => {
        if (!isCurrentConnection()) return;
        console.error('[WebSocket] STOMP 错误:', frame.headers['message']);
        console.error('[WebSocket] 错误详情:', frame.body);
        
        // 检查是否是认证失败（401 / token 失效）
        const errorMessage = frame.headers['message'] || frame.body || '';
        if (errorMessage.includes('401') || errorMessage.includes('Unauthorized') || errorMessage.includes('认证失败')) {
          void this.recoverConnection(client, token);
          return;
        }
      },
      
      onWebSocketClose: (event) => {
        if (!isCurrentConnection() || this.recoveryClient === client) return;
        this.reconnectAttempts += 1;
        this.logLifecycle(`Transport closed; code=${event.code}; clean=${event.wasClean}; reconnectEnabled=${this.allowReconnect}`);
        if (this.reconnectAttempts >= WebSocketRecoveryPolicy.MaxFailures) void this.recoverConnection(client, token);
      },

      onWebSocketError: (error) => {
        if (!isCurrentConnection()) return;
        console.error('[WebSocket] WebSocket 错误:', error);
        
        // WebSocket 连接失败也可能是 token 问题，但不立即触发登出
        // 让 STOMP 的错误处理来判断具体原因
      },
    });
    this.client = client;

    try {
      this.client.activate();
      console.log('[WebSocket] 🚀 客户端已激活，正在建立连接...');
    } catch (error) {
      console.error('[WebSocket] ❌ 连接失败:', error);
    }
  }

  /**
   * 断开 WebSocket 连接
   */
  disconnect() {
    this.allowReconnect = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.recoveryClient = null;
    this.reconnectAttempts = 0;
    this.retryDelayMs = WebSocketRecoveryPolicy.InitialDelayMs;
    const client = this.client;
    this.client = null;
    if (client) {
      this.logLifecycle(`Disconnect requested; connected=${client.connected}; reconnectEnabled=false`);
      client.reconnectDelay = 0;
      void client.deactivate({ force: true }).catch(error => {
        console.error('[WebSocket] Failed to deactivate connection:', error);
      });
      console.log('[WebSocket] 已断开连接');
    }
    // 清理去重缓存（断开连接后重新连接时，缓存应该重置）
    this.recentMessages.clear();
    this.pendingEmployeeUpdateIds.clear();
  }

  /**
   * 添加消息监听器
   */
  on(event: string, callback: (data: any) => void) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)?.add(callback);
  }

  /**
   * 移除消息监听器
   */
  off(event: string, callback: (data: any) => void) {
    this.listeners.get(event)?.delete(callback);
  }

  getPendingEmployeeUpdateIds(): number[] {
    return Array.from(this.pendingEmployeeUpdateIds);
  }

  clearPendingEmployeeUpdateIds(employeeIds?: number[]) {
    if (!employeeIds) {
      this.pendingEmployeeUpdateIds.clear();
      return;
    }
    employeeIds.forEach(id => this.pendingEmployeeUpdateIds.delete(id));
  }

  /**
   * 通知所有监听器
   */
  private notifyListeners(event: string, data: any) {
    const callbacks = this.listeners.get(event);
    if (callbacks) {
      callbacks.forEach(callback => {
        try {
          callback(data);
        } catch (error) {
          console.error(`[WebSocket] 执行监听器回调失败 (${event}):`, error);
        }
      });
    }
  }

  /**
   * 检查连接状态
   */
  isConnected(): boolean {
    return this.client?.connected || false;
  }

  /**
   * 使用新 token 重新连接
   * 当 token 刷新后调用此方法
   */
  reconnectWithNewToken(newToken: string) {
    if (!this.allowReconnect) return;
    console.log('[WebSocket] 使用新 token 重新连接');
    
    // 先断开旧连接
    this.disconnect();
    
    // 重置重连计数
    this.reconnectAttempts = 0;
    
    // 用新 token 连接
    this.connect(newToken);
  }
}

export const websocketService = new WebSocketService();
