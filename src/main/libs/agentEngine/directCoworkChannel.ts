/**
 * Direct-channel cowork conversation.
 *
 * When the OpenClaw engine is still booting (starting/not-present), the
 * renderer can still produce a working conversation by streaming the model
 * through the existing token proxy (/v1/chat/completions SSE) — the proxy is
 * main-process-owned and does not depend on the engine. As soon as the engine
 * reports ready, the renderer switches the same worker over to the engine's
 * real session (handoff). coworkStore stays the single source of truth for
 * messages on both paths.
 *
 * This module owns that direct path: an IPC surface used by the renderer,
 * an in-process EventEmitter bridge into the stream events, and a tiny
 * state machine so a handoff neither double-sends nor drops text.
 */
import { EventEmitter } from 'events';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';

export type DirectChannelState = 'idle' | 'streaming' | 'regenerating' | 'handingOff' | 'error';

export type DirectChannelStatus = {
  state: DirectChannelState;
  sessionId: string | null;
  enginePhase: string;
  hasStreamedChunk: boolean;
  error?: string;
};

export type DirectStartRequest = {
  sessionId: string;
  prompt: string;
  systemPrompt?: string;
  model?: string;
  modelSpec?: string;
  selectedTextSnippets?: CoworkSelectedTextSnippetLike[];
};

export type CoworkSelectedTextSnippetLike = {
  sessionId: string;
  text: string;
};

export type DirectChunkPayload = {
  sessionId: string;
  delta: string;
  reasoning?: string;
  done?: boolean;
  error?: string;
};

export type DirectStopRequest = {
  sessionId: string;
  /** True when the engine became ready mid-stream and the turn was taken over. */
  handoff?: boolean;
};

const emitsDirectEvent = Symbol('direct-event-bridge');

export class DirectCoworkChannel extends EventEmitter {
  private state: DirectChannelState = 'idle';
  private activeSessionId: string | null = null;
  private enginePhase = 'unknown';
  private hasStreamedChunk = false;
  private bridge: ((event: string, payload: unknown) => void) | null = null;

  /** Attach the renderer broadcast bridge (main registers this once). */
  attachBridge(
    bridge: (event: string, payload: unknown) => void,
  ): void {
    this.bridge = bridge;
  }

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'chunk' && this.bridge && args[0]) {
      const payload = args[0] as DirectChunkPayload;
      this.bridge(CoworkIpcChannel.StreamDirectChunk, payload);
      return true;
    }
    return super.emit(event, ...args);
  }

  getStatus(): DirectChannelStatus {
    return {
      state: this.state,
      sessionId: this.activeSessionId,
      enginePhase: this.enginePhase,
      hasStreamedChunk: this.hasStreamedChunk,
    };
  }

  start(request: DirectStartRequest): { ok: boolean; error?: string } {
    if (this.state === 'streaming' || this.state === 'regenerating') {
      return { ok: false, error: 'direct_channel_busy' };
    }
    this.activeSessionId = request.sessionId;
    this.state = 'streaming';
    this.hasStreamedChunk = false;
    this.bridge?.(CoworkIpcChannel.StreamDirectState, {
      sessionId: request.sessionId,
      state: 'streaming',
    });
    this.emit('direct:started', request);
    return { ok: true };
  }

  /** Push one SSE delta (incremental content or reasoning). */
  pushChunk(sessionId: string, delta: string, reasoning?: string): void {
    if (this.activeSessionId !== sessionId) return;
    this.hasStreamedChunk = this.hasStreamedChunk || delta.length > 0 || Boolean(reasoning);
    this.emit('chunk', { sessionId, delta, ...(reasoning ? { reasoning } : {}) } satisfies DirectChunkPayload);
  }

  finishChunk(sessionId: string, error?: string): void {
    if (this.activeSessionId !== sessionId) return;
    this.emit('chunk', { sessionId, delta: '', done: true, error } satisfies DirectChunkPayload);
    this.state = error ? 'error' : 'idle';
  }

  stop(request: DirectStopRequest): void {
    if (this.activeSessionId !== request.sessionId) return;
    this.state = 'idle';
    this.activeSessionId = null;
    this.bridge?.(CoworkIpcChannel.StreamDirectState, {
      sessionId: request.sessionId,
      state: 'idle',
      handoff: Boolean(request.handoff),
    });
  }

  markHandoff(sessionId: string): void {
    if (this.activeSessionId !== sessionId) return;
    this.state = 'handingOff';
    this.bridge?.(CoworkIpcChannel.StreamDirectState, {
      sessionId,
      state: 'handingOff',
    });
  }

  notifyEnginePhase(phase: string): void {
    const prev = this.enginePhase;
    this.enginePhase = phase;
    if (phase === 'ready' || phase === 'running') {
      if (prev !== phase && this.state === 'streaming' && this.activeSessionId) {
        this.bridge?.(CoworkIpcChannel.DirectHandoffReady, {
          sessionId: this.activeSessionId,
          phase,
        });
      }
    }
  }

  isActive(): boolean {
    return this.state === 'streaming' || this.state === 'regenerating';
  }

  /** Exposed only for tests: force override chunk accumulation. */
  _setStateForTest(state: DirectChannelState): void {
    this.state = state;
  }
}