import { initialIMBindingsSchema } from '../../shared/agentDistillation/contracts';
import { PlatformRegistry } from '../../shared/platform';
import type { IMGatewayManager } from './imGatewayManager';

export type BindCreatedAgent = (agentId: string, bindings: string[]) => () => void;

export function bindCreatedAgent(getManager: () => Pick<IMGatewayManager, 'getConfig' | 'setConfig'> | null,
  agentId: string, requested: string[]): () => void {
  const keys = [...new Set(initialIMBindingsSchema.parse(requested))];
  if (!keys.length) return () => {};
  const manager = getManager();
  if (!manager) throw new Error('IM configuration is unavailable');
  const config = manager.getConfig();
  for (const key of keys) {
    const platform = PlatformRegistry.platforms.find(candidate => key === candidate || key.startsWith(`${candidate}:`));
    const channel = platform ? config[platform] : undefined;
    const configured = channel && ('instances' in channel
      ? channel.instances.some(instance => instance.enabled && key === `${platform}:${instance.instanceId}`)
      : channel.enabled && key === platform);
    if (!configured) throw new Error(`IM channel is no longer configured: ${key}`);
  }
  const previous = config.settings.platformAgentBindings ?? {};
  const bindings = { ...previous };
  for (const key of keys) bindings[key] = agentId;
  const rollback = () => {
    const current = manager.getConfig().settings;
    const restored = { ...current.platformAgentBindings };
    let changed = false;
    for (const key of keys) {
      if (restored[key] !== agentId) continue;
      if (previous[key] === undefined) delete restored[key];
      else restored[key] = previous[key];
      changed = true;
    }
    if (changed) manager.setConfig({ settings: { ...current, platformAgentBindings: restored } });
  };
  try {
    manager.setConfig({ settings: { ...config.settings, platformAgentBindings: bindings } });
  } catch (error) {
    try { rollback(); }
    catch (cleanupError) { console.error('[Agents] Could not restore IM bindings', cleanupError); }
    throw error;
  }
  return rollback;
}
