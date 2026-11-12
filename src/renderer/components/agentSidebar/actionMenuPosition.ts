export function getActionMenuPosition(
  anchor: { top: number; right: number },
  sidebarRight: number,
  viewport: { width: number; height: number },
  menuHeight: number,
) {
  const padding = 8;
  const menuWidth = 140;
  return {
    left: Math.max(padding, Math.min(sidebarRight + padding, viewport.width - menuWidth - padding)),
    top: Math.max(padding, Math.min(anchor.top, viewport.height - menuHeight - padding)),
  };
}
