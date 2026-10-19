import { authService } from './auth';
import { i18nService } from './i18n';
import { websocketService } from './websocket';

interface CommandDispatchMessage {
  type: 'REMEDIATION_SCRIPT' | 'FORCE_EXIT' | 'KICK_OFFLINE';
  data: unknown;
}

const kickOfflineMessageKeys: Record<string, string> = {
  ADMIN_ACTION: 'commandDispatcher.kickOffline.adminAction',
  COMPLIANCE_VIOLATION: 'commandDispatcher.kickOffline.complianceViolation',
  LICENSE_EXPIRED: 'commandDispatcher.kickOffline.licenseExpired',
  NEW_DEVICE_LOGIN: 'commandDispatcher.kickOffline.newDeviceLogin',
};

const resolveKickOfflineMessage = (reason: string, userMessage?: string): string => {
  if (userMessage && userMessage.trim()) return userMessage;
  const key = kickOfflineMessageKeys[reason];
  if (key) return i18nService.t(key);
  // Unknown reasons fall back so the server can add new ones without a
  // client release (backend confirmed 2026-09-17).
  return i18nService.t('commandDispatcher.kickOffline.fallback');
};

class CommandDispatcherService {
  private initialized = false;

  init(): void {
    if (this.initialized) return;
    this.initialized = true;

    websocketService.on('command-dispatch', async (message: CommandDispatchMessage) => {
      if (!message || typeof message !== 'object' || !message.data) return;
      try {
        const result = await window.electron.commandDispatcher.handleCommand(message.data);
        console.log(`[CommandDispatcher] command handled: ${result.status}`, result);
      } catch (error) {
        console.error('[CommandDispatcher] failed to dispatch command to main:', error);
      }
    });

    window.electron.commandDispatcher.onKickOffline((event) => {
      const message = resolveKickOfflineMessage(event?.reason, event?.userMessage);
      console.log(`[CommandDispatcher] kicked offline (${event?.reason}), forcing logout`);
      // forceLogout covers the full local path: WebSocket disconnect, credential
      // stores, redux state, and the global toast with the reason text.
      void authService.forceLogout(message);
    });
  }

  onForceExitDialog(callback: (event: {
    commandId: string;
    message: string;
    delaySec: number;
  }) => void): () => void {
    return window.electron.commandDispatcher.onForceExitDialog(callback);
  }

  confirmForceExit(commandId: string): Promise<{ success: boolean }> {
    return window.electron.commandDispatcher.confirmForceExit(commandId);
  }
}

export const commandDispatcherService = new CommandDispatcherService();
