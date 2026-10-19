import { contextBridge, ipcRenderer } from 'electron';

// 钉钉授权窗（A轨扫码窗 + B轨 dws 授权窗）的轻量 preload。
// 两个窗加载的都是远端钉钉页面，页面自身没有正确的 window.close()
// 语义（非脚本打开）。这里用 contextBridge 暴露一个 close 入口，
// 主进程把渲染端点关闭按钮（executeJavaScript 注入的 ✕）转成关窗动作。
// 只暴露唯一能力，不碰页面其余环境。
contextBridge.exposeInMainWorld('dingtalkAuthClose', () => {
  ipcRenderer.send('dingtalk-auth-window-close');
});