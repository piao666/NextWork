/**
 * 锚定弹层（`AnchoredPopover`）—— 贴着某个触发元素弹出的白色卡片。
 *
 * 2026-12-04 从进化工坊「8维质量体检详情」浮层里抽出来（用户：「封装成一个组件，
 * 因为回头咱其他地方也要调用」）。外观与过渡沿用那块已定稿的规格：
 *   白底 / 圆角 16 / 1px 黑色 8% 描边 / 阴影 `0 4px 12px rgba(0,0,0,.08)` / 内边距 16；
 *   标题 16px·500·#181818，右上角 16×16 的关闭 ×（#B5B5B5）。
 *
 * ── 怎么定位 ────────────────────────────────────────────────────────────────
 * 弹层**以触发元素为锚**：横向以锚点的中心为中心，纵向贴着锚点、留一段间距。
 * 方向由 `placement` 决定：不传 = 朝上（浮在锚点上方）；传 `'bottom'` = 朝下（落在锚点下方）。
 * 位置不写死：组件内部用 ref 量锚点在**窗口**里的位置，窗口大小一变、页面一滚动就重量。
 * 调用方只需要把 `anchorRef` 指向触发按钮。
 *
 * ── 怎么关闭 ────────────────────────────────────────────────────────────────
 * 点右上角的 ×，或者**点弹层外面的空白处**（默认开启，`closeOnOutsideClick` 可关掉）。
 * 点触发按钮本身不算「点到外面」—— 它自己负责开 / 关。
 *
 * ── 拖拽移动 ──────────────────────────────────────────────────────────────
 * 按住弹层拖动可以挪位置（默认开启，`draggable` 可关掉）。位置是一个「相对默认位置的偏移量」，
 * **关闭弹层时偏移清零**，下次打开回到默认位置。拖动过程中位移动画暂时关闭（否则弹层会滞后于鼠标）。
 *
 * ── 渲染在哪里（2026-12-08 起）─────────────────────────────────────────────
 * 弹层用 `createPortal` 渲染到 `document.body`，并用 `position: fixed` 相对**窗口**定位，
 * 层级 `z-[90]`。它不挂在任何页面内部的容器里，所以：
 *   · 不会被页面的滚动区域裁剪（窗口再小，弹层顶部也不会被切掉）；
 *   · 可以盖住页面顶部的栏（比如工坊的 `workshop-header`）。
 * 起因：工坊里窗口小时弹层朝上伸出了滚动区域，标题被切平（用户：「弹层上面被遮盖了」
 * 「层级要在这个之上：workshop-header」）。与项目里公共 `Modal` 的做法一致。
 * ⚠️ 原来「挂进一个 `position: relative` 的容器」的做法已废弃 —— 只要那个容器在滚动区域内部，
 *    弹层就会被裁剪，而且盖不到滚动区域外面的元素。`containerRef` 参数因此不再使用（保留是为了
 *    不改动调用方，见参数说明）。
 *
 * ── 打开 / 关闭的过渡 ──────────────────────────────────────────────────────
 * 弹层**关闭后仍留在页面里**（透明、不可交互、过渡播完后 `visibility: hidden`），
 * 这样才能播收起动画；重新打开时立刻可见。
 * ⚠️ 别用 `inert` + ref 回调来让关闭态不可交互：那个回调只在节点创建时执行一次，
 *    状态变化后不会重新执行，弹层会一直停在关闭态、点了也打不开（12-04 踩过）。
 */
import { XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** 弹层与基准元素之间的间距（px）。 */
export const ANCHORED_POPOVER_GAP_PX = 12;
/** 弹层打开 / 关闭过渡的时长（毫秒）。调用方给触发按钮做联动过渡时用这个值保持一致。 */
export const ANCHORED_POPOVER_TRANSITION_MS = 220;

/** 弹层展开的方向。 */
export type AnchoredPopoverPlacement = 'top' | 'bottom';

export interface AnchoredPopoverProps {
  /** 是否打开。关闭时弹层仍留在页面里（透明、不可交互），以便播放收起动画。 */
  open: boolean;
  /** 关闭弹层的回调：点右上角 ×、点弹层外面的空白处（见 `closeOnOutsideClick`）都会触发。 */
  onClose: () => void;
  /** 触发元素（「查看详情」这类按钮）。弹层以它的中心为横向锚点。 */
  anchorRef: React.RefObject<HTMLElement>;
  /**
   * 纵向基准（可选）：弹层与「它」之间留间距。
   * 不传时用触发元素自己。触发元素在某个条 / 卡片**内部**、而设计要求弹层贴着
   * 那个条 / 卡片的外沿时，把那个外层元素传进来。
   */
  alignBottomToRef?: React.RefObject<HTMLElement>;
  /**
   * 展开方向（可选，2026-12-04 用户要求）：
   *   · 不传 = `'top'`：弹层浮在基准元素的**上方**，底边与它的顶边留间距；
   *   · `'bottom'`：弹层落在基准元素的**下方**，顶边与它的底边留间距。
   */
  placement?: AnchoredPopoverPlacement;
  /**
   * 点击弹层外面的空白处时是否关闭（可选，2026-12-04 用户要求）。默认开启。
   * 判断规则：点击的位置既不在弹层内、也不在触发按钮内 ⇒ 关闭。
   */
  closeOnOutsideClick?: boolean;
  /**
   * 是否允许拖拽移动弹层（可选，2026-12-04 用户要求）。默认开启。
   * 按住弹层拖动即可挪位置；**关闭后偏移清零，下次打开回到原来的位置**。
   */
  draggable?: boolean;
  /**
   * 【已废弃，2026-12-08】弹层曾挂在哪个容器里。
   * 弹层现在渲染到 `document.body` 并相对窗口定位（理由见文件头），**不再使用这个参数**。
   * 保留它只是为了不改动现有的两处调用；新调用不需要传。传了也不会有任何效果。
   */
  containerRef?: React.RefObject<HTMLElement>;
  /** 标题栏文字。 */
  title: string;
  /** 弹层内容（标题栏以下的部分）。 */
  children: React.ReactNode;
  /** 弹层宽度（px）。默认 300。 */
  width?: number;
  /** 额外挂在弹层根节点上的类名。 */
  className?: string;
}

/**
 * 量出锚点在**窗口**里的位置：横向取触发元素的中心点；纵向取「纵向基准」的
 * 顶边和底边（没给纵向基准时用触发元素自己的）。任何一个量不到（元素还没渲染）时返回 null。
 * 朝上时用 `top`（弹层底边贴着它），朝下时用 `bottom`（弹层顶边贴着它）。
 *
 * 【2026-12-08】返回的是**窗口坐标**（`getBoundingClientRect` 的原值），不再减去容器的偏移 ——
 * 弹层现在用 `position: fixed` 相对窗口定位（理由见组件里的注释）。
 */
const measureAnchor = (
  anchor: HTMLElement | null,
  verticalTarget: HTMLElement | null,
): { centerX: number; top: number; bottom: number } | null => {
  if (!anchor) return null;
  const anchorRect = anchor.getBoundingClientRect();
  const targetRect = (verticalTarget ?? anchor).getBoundingClientRect();
  return {
    centerX: anchorRect.left + anchorRect.width / 2,
    top: targetRect.top,
    bottom: targetRect.bottom,
  };
};

export const AnchoredPopover: React.FC<AnchoredPopoverProps> = ({
  open,
  onClose,
  anchorRef,
  alignBottomToRef,
  placement = 'top',
  closeOnOutsideClick = true,
  draggable = true,
  // `containerRef` 已废弃、组件内不再读取（见参数说明），所以不从 props 里解构出来。
  title,
  children,
  width = 300,
  className = '',
}) => {
  /** 锚点位置（相对容器）。首次量到之前为 null —— 那段时间弹层不渲染。 */
  const [anchor, setAnchor] = useState<{ centerX: number; top: number; bottom: number } | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  /**
   * 拖拽移动（2026-12-04 用户：「允许拖拽移动位置，关闭的时候，还原」）。
   * `dragOffset` 是相对「默认位置」的偏移量（px），加在默认位置上就是当前显示的位置。
   * · 按下：记下起点；移动：累加位移；松手：结束。
   * · 关闭弹层时把偏移清零 ⇒ 下次打开回到默认位置。
   */
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);

  // 关闭时还原位置。
  useEffect(() => {
    if (!open) setDragOffset({ x: 0, y: 0 });
  }, [open]);

  const handleDragStart = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggable || !open) return;
    // 标题栏里的按钮（关闭 ×）不触发拖拽，否则点关闭时手一抖就变成拖动了。
    if ((event.target as HTMLElement).closest('button, a, input, textarea, select, [role="button"]')) return;
    // 只响应鼠标左键 / 触摸 / 笔；右键菜单等不拖。
    if (event.button !== 0) return;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: dragOffset.x,
      originY: dragOffset.y,
    };
    setDragging(true);
  };

  const handleDragMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDragOffset({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    });
  };

  const handleDragEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const remeasure = useCallback(() => {
    setAnchor(measureAnchor(anchorRef.current, alignBottomToRef?.current ?? null));
  }, [anchorRef, alignBottomToRef]);

  // 持续保持位置准确：窗口大小、内容高度一变，锚点的位置就会变。
  // ⚠️ 依赖里必须带 `open`：弹层关闭时它不可见，但锚点可能是在它关闭期间才出现的
  //    （工坊那边的真机现场就是这样 —— 组件挂载时提案列表还没回来）。
  //    只在挂载时量一次的话，会永远拿不到位置；所以打开的那一刻要再量一次。
  useEffect(() => {
    remeasure();
  }, [remeasure, open]);

  // 打开的那一帧再同步量一次（`useLayoutEffect`：在浏览器绘制之前执行）。
  // 上面那个 effect 也在 open 变化时量，但它执行时如果这一帧的布局还没稳定，量到的可能是旧值；
  // 这里赶在绘制前重量，保证弹层第一次出现时就在正确的位置上、不会先闪到别处再跳过来。
  useLayoutEffect(() => {
    if (open) remeasure();
  }, [open, remeasure]);

  // 【2026-12-08】弹层改成 `position: fixed` 之后**不会跟着页面滚动**（它相对窗口定位，
  // 而锚点是页面里的元素）。所以页面一滚动就得重新量锚点，否则弹层会留在原地、
  // 和「查看详情」按钮错开。
  // · 用捕获阶段的滚动监听（`capture`）：页面里**任何**滚动容器（不限于某一个）滚动都会触发，
  //   不需要知道锚点到底在哪个滚动容器里。
  // · 只在弹层打开时监听 —— 关闭状态下弹层不可见，没必要跟着量。
  // · 同时监听窗口尺寸变化：原来靠监听「容器」的尺寸，现在弹层不再依赖容器，直接监听窗口。
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', remeasure);
    window.addEventListener('scroll', remeasure, true);
    return () => {
      window.removeEventListener('resize', remeasure);
      window.removeEventListener('scroll', remeasure, true);
    };
  }, [open, remeasure]);

  // 点击弹层外面的空白处时关闭（2026-12-04 用户要求）。
  // 做法：监听整个页面的「鼠标按下」。点的位置既不在弹层内、也不在触发按钮内 ⇒ 关闭。
  // ⚠️ 触发按钮要排除在外：它自己就有「开 / 关」的点击逻辑，不排除的话会变成
  //    「点按钮 → 这里先关 → 按钮再把打开」，弹层关不掉。
  // ⚠️ 用页面级监听、**不铺一层透明遮罩**：遮罩会挡住下面的内容（比如 Mac 上窗口顶部的拖动区），
  //    而这里只想知道「有没有点到外面」。
  // 只在弹层打开时才监听；关闭状态下不响应任何点击。
  useEffect(() => {
    if (!open || !closeOnOutsideClick) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [open, closeOnOutsideClick, anchorRef, onClose]);

  // 【2026-12-08】弹层用 `createPortal` 渲染到页面最外层（`document.body`），并用
  // `position: fixed` 相对窗口定位。原因（用户：「客户端屏幕小的时候，弹层上面被遮盖了」
  // 「层级要在这个之上：workshop-header」）：
  // · 原来：弹层用 `position: absolute` 挂在调用方给的容器里。工坊里那个容器位于页面的滚动区域
  //   **内部**，而滚动区域会把它里面超出边界的内容裁掉 ⇒ 窗口小的时候弹层朝上伸出了滚动区域，
  //   顶部（连标题一起）被切平。这不是层级问题，调大 `z-index` 没有用。
  // · 而且**顶栏在滚动区域之外**，是它的兄弟 —— 弹层待在滚动区域里面，层级再高也盖不到顶栏上。
  // · 现在：渲染到 `document.body` + `fixed`，不受任何祖先的裁剪影响；层级在**整个窗口**范围比较，
  //   只要高于顶栏就能盖住它。这与项目里公共 `Modal` 的做法一致（同样是 `createPortal` + `fixed`）。
  // ⚠️ 用传送门而不是原地改 `fixed`：`fixed` 元素如果有一个带 `transform` / `filter` 的祖先，
  //    定位基准会变成那个祖先、裁剪问题也会回来；挂到 `body` 下就没有这层风险。
  // ⚠️ 层级 `z-[90]`：高于工坊里所有浮层与顶栏（工坊内最高 `z-[80]`），低于回退确认弹窗（`z-[9999]`）。
  const popover = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={title}
      // 关闭态：读屏读不到。
      aria-hidden={!open}
      style={{
        left: anchor?.centerX ?? 0,
        // 朝上（默认）：弹层底边 = 基准元素顶边往上留一段间距。
        //   `anchor.top` 是基准元素顶边到**窗口顶部**的距离，所以「窗口高度 − 它 + 间距」
        //   就是弹层底边到窗口底部的距离。
        // 朝下：弹层顶边 = 基准元素底边往下留一段间距。
        ...(placement === 'top'
          ? { bottom: anchor ? `calc(100% - ${anchor.top}px + ${ANCHORED_POPOVER_GAP_PX}px)` : undefined }
          : { top: anchor ? `${anchor.bottom + ANCHORED_POPOVER_GAP_PX}px` : undefined }),
        // 打开：透明度 0→1，并朝「弹入」的方向浮到位；关闭反向。
        // 朝上的弹层从下方 6px 处浮上来，朝下的弹层从上方 6px 处落下去。
        // 横向的「居中于锚点」用的是 translateX(-50%)，拖拽偏移量（dx / dy）也加在这里 ——
        // 三者写在同一个 `transform` 里（行内样式会盖掉 Tailwind 的 `-translate-x-1/2`，所以不拆开写）。
        opacity: open ? 1 : 0,
        transform: `translate(calc(-50% + ${dragOffset.x}px), ${open ? `${dragOffset.y}px` : `${dragOffset.y + (placement === 'top' ? 6 : -6)}px`})`,
        // 关闭态：鼠标点不到；过渡播完后彻底隐藏（里面的按钮不再能被 Tab 键聚焦）。
        // `visibility` 也在下面的过渡列表里 —— 关闭时它会等动画播完才切成 hidden。
        pointerEvents: open ? 'auto' : 'none',
        visibility: open ? 'visible' : 'hidden',
        // ⚠️ 拖动过程中**关掉位移动画**：带着动画拖，弹层会滞后于鼠标（手和弹层之间像隔了一层橡皮筋）。
        //    松手后恢复，打开 / 关闭的浮入浮出照常有过渡。
        transition: dragging
          ? 'none'
          : [
              `opacity ${ANCHORED_POPOVER_TRANSITION_MS}ms ease-out`,
              `transform ${ANCHORED_POPOVER_TRANSITION_MS}ms ease-out`,
              `visibility ${ANCHORED_POPOVER_TRANSITION_MS}ms`,
            ].join(', '),
        // 拖动时鼠标显示成「移动中」，其余时候在弹层上显示成可移动的光标（提示可以拖）。
        cursor: draggable && open ? (dragging ? 'grabbing' : 'grab') : undefined,
        // 拖动时不要选中文字（拖过标题时会把字刷蓝）。
        userSelect: dragging ? 'none' : undefined,
        width,
      }}
      onPointerDown={handleDragStart}
      onPointerMove={handleDragMove}
      onPointerUp={handleDragEnd}
      onPointerCancel={handleDragEnd}
      className={`fixed z-[90] rounded-2xl border border-black/[0.08] bg-white p-4 text-left shadow-[0px_4px_12px_0px_rgba(0,0,0,0.08)] ${className}`}
    >
      {/* 标题栏：标题在左，关闭 × 在右。 */}
      <div className="flex items-center justify-between">
        <h3 className="text-[16px] font-medium leading-6 tracking-normal text-[#181818]">{title}</h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          // 关闭图标 16×16、颜色 #B5B5B5。按钮盒与图标同为 16px —— 盒子更大的话，
          // 标题行的高度会被撑开。颜色恒定、不挂悬停变色（这是定稿的取值）。
          className="-mr-1 flex h-4 w-4 shrink-0 items-center justify-center text-[#B5B5B5]"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
      {children}
    </div>
  );

  return createPortal(popover, document.body);
};

/**
 * 展开 / 收起过渡（`CollapseTransition`）：`open` 切换时，高度在 0 与内容高度之间平滑过渡。
 *
 * 做法是 CSS 网格行高的 0fr ↔ 1fr：子元素始终渲染在页面里（不卸载）。
 * 相比「先量内容高度再设 max-height」，它不需要测量，也不会因为量得不准而抖动。
 * 收起态：高度 0 + 不透明度 0；过渡播完后 `visibility: hidden`（读屏不再读它）。
 */
export const CollapseTransition: React.FC<{ open: boolean; children: React.ReactNode }> = ({ open, children }) => (
  <div
    className="grid transition-[grid-template-rows,opacity,visibility]"
    style={{
      gridTemplateRows: open ? '1fr' : '0fr',
      opacity: open ? 1 : 0,
      overflow: 'hidden',
      transitionDuration: `${ANCHORED_POPOVER_TRANSITION_MS}ms`,
      transitionTimingFunction: 'ease-out',
      visibility: open ? 'visible' : 'hidden',
    }}
    aria-hidden={!open}
  >
    <div className="min-h-0">{children}</div>
  </div>
);

export default AnchoredPopover;
