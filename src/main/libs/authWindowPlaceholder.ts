import type { BrowserWindow } from 'electron';

/**
 * 授权窗先渲染本地占位页，再加载远端授权页。
 *
 * 为什么需要这一层：`BrowserWindow` 默认 `show: true`，窗口在 `loadURL` 发起的
 * 那一刻就已经显示出来了，而钉钉登录页实测要 3~6 秒才 load 完——这段等待期用户
 * 看到的是「窗口弹出来一片空白，好几秒才有内容」。cowork.log 里的实测值：
 *   15:41:45.067 建窗 → 15:41:48.381 加载完成 = 3.31s
 *   15:57:33.297 建窗 → 15:57:39.617 加载完成 = 6.32s
 *
 * 三处授权窗是同一个形态，统一走这里：
 *   - A 轨钉钉扫码窗（mcp/dingtalkMcpAuth.ts）
 *   - B 轨 dws 工作台授权窗（libs/dingtalkDwsInstall.ts）
 *   - 企查查授权窗（mcp/qichachaMcpAuth.ts）
 *
 * **这只遮住等待，不缩短它**：三处窗口的 partition 都是每次随机 UUID
 * （`dingtalk-auth-${randomUUID()}` 等），等于没有 HTTP 缓存与 DNS 预解析，
 * 每次授权都要全量重下一次登录页。要真变快得改成固定 partition，但那会让钉钉
 * 登录态（cookie）跨授权保留——换我们的账号时授权窗里还是上一个人的登录态，
 * 属功能取舍，未改。
 *
 * 占位页是本地 data URL，加载失败也不该打断授权：吞掉它的错误，照常加载真实页；
 * `loadURL` 的失败语义由真实页那一次决定，与原实现一致。
 */
export function loadAuthUrlWithPlaceholder(
  authWindow: BrowserWindow,
  url: string,
  options?: { text?: string; hint?: string },
): Promise<void> {
  const text = options?.text ?? '正在打开授权页面…';
  const hint = options?.hint ?? '请稍候';
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${text}</title></head>
<body style="margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:#ffffff;font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;color:#1f2329">
<div style="width:26px;height:26px;border:3px solid #d8e0ea;border-top-color:#2f7cf6;border-radius:50%;animation:dlspin .9s linear infinite"></div>
<div style="font-size:14px">${text}</div>
<div style="font-size:12px;color:#8a919f">${hint}</div>
<style>@keyframes dlspin{to{transform:rotate(360deg)}}</style>
</body></html>`;
  const placeholderUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  return authWindow
    .loadURL(placeholderUrl)
    .catch((): void => {
      /* 占位页加载失败无需处理：真实页面的成败由下面那次 loadURL 决定 */
    })
    .then(() => authWindow.loadURL(url));
}