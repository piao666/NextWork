import { buildManagedSessionKey } from '../../main/libs/openclawChannelSessionSync';
import {
  BindingKind,
  buildPersistentSessionTarget,
  DeliveryChannel,
  DeliveryMode,
  OriginKind,
  RunBehavior,
  SessionTarget,
  WakeMode,
} from '../constants';
import type { ExecutionBinding, TaskOrigin } from '../origin';
import type { PolicyDelivery, PolicyTaskInput, PolicyTaskModel, TaskPolicy, WireBinding } from './types';

export class CoworkTaskPolicy implements TaskPolicy {
  readonly kind = OriginKind.Cowork;

  getCreateDefaults(origin: TaskOrigin): Partial<PolicyTaskInput> {
    if (origin.kind !== OriginKind.Cowork) {
      throw new Error('Invalid origin for CoworkTaskPolicy');
    }
    return {
      sessionTarget: SessionTarget.Main,
      wakeMode: WakeMode.Now,
      delivery: { mode: DeliveryMode.Announce, channel: DeliveryChannel.Last },
    };
  }

  normalizeDraft(draft: PolicyTaskModel): PolicyTaskModel {
    return draft;
  }

  onDeliveryChanged(draft: PolicyTaskModel, newDelivery: PolicyDelivery): PolicyTaskModel {
    // Cowork tasks: delivery change does NOT affect binding (always bound to original session)
    return { ...draft, delivery: newDelivery };
  }

  toWireBinding(binding: ExecutionBinding, agentId?: string | null): WireBinding {
    if (binding.kind === BindingKind.UISession) {
      const sessionKey = buildManagedSessionKey(binding.sessionId, agentId ?? undefined);
      return { sessionTarget: buildPersistentSessionTarget(sessionKey), sessionKey };
    }
    if (binding.kind === BindingKind.SessionKey) {
      return { sessionTarget: SessionTarget.Isolated, sessionKey: binding.sessionKey };
    }
    return { sessionTarget: SessionTarget.Main, sessionKey: null };
  }

  describeRunBehavior(task: PolicyTaskModel): string {
    if (task.binding.kind === BindingKind.UISession) {
      return RunBehavior.uiSession;
    }
    return RunBehavior.newSession;
  }

  getReadonlyFields(): string[] {
    return ['origin'];
  }
}
