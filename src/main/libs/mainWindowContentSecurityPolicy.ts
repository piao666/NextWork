import { ArtifactPreviewProtocol } from '../../shared/artifactPreview/constants';
import { SkinProtocol } from '../../shared/skin/constants';

export function buildMainWindowContentSecurityPolicy({
  isDev, devPort, allowWordWasm,
}: { isDev: boolean; devPort: string; allowWordWasm: boolean }): string {
  const wordWasmSource = allowWordWasm ? " 'wasm-unsafe-eval'" : '';
  return [
    "default-src 'self'",
    isDev
      ? `script-src 'self'${wordWasmSource} 'unsafe-inline' http://localhost:${devPort} ws://localhost:${devPort}`
      : `script-src 'self'${wordWasmSource}`,
    "style-src 'self' 'unsafe-inline' https:",
    `img-src 'self' data: blob: https: http: ${ArtifactPreviewProtocol.LocalFile}: ${SkinProtocol.Scheme}:`,
    // 允许连接到所有域名，不做限制。data: 必须显式列出——'*' 只匹配网络
    // 协议（http/https/ws/wss），不含 data:；文档预览的 dataUrlToArrayBuffer
    // 用 fetch(dataUrl) 解码 base64（比 atob 逐字节循环快一个量级），
    // 2026-11-23 诊断包 2eb16678 复测发现被拦后静默退回同步解码并刷
    // CSP 错误。
    'connect-src * data:',
    "font-src 'self' data: blob: https:",
    `media-src 'self' data: blob: file: https: http: ${ArtifactPreviewProtocol.LocalFile}:`,
    "worker-src 'self' blob:",
    "frame-src 'self' file: http://127.0.0.1:*",
  ].join('; ');
}
