// ws 包的最小类型声明（0914）：主进程 ASR 直连只用到这个子集，
// 不引 @types/ws 依赖。ws 是传递依赖（node_modules 内置 8.21.1），
// Electron 主进程的原生 WebSocket 不支持自定义 headers（sauc 协议
// 鉴权必需），所以火山直连一律走这个库。
declare module 'ws' {
  import { EventEmitter } from 'node:events';

  class WebSocket extends EventEmitter {
    constructor(address: string, options?: { headers?: Record<string, string> });
    send(data: Uint8Array, callback?: (error?: Error) => void): void;
    close(): void;
    readonly readyState: number;
    static readonly CONNECTING: number;
    static readonly OPEN: number;
    static readonly CLOSING: number;
    static readonly CLOSED: number;
  }

  export = WebSocket;
}
