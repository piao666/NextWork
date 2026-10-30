import React, { useEffect, useRef } from 'react';

interface ToastProps {
  message: string;
  type?: 'success' | 'error' | 'info' | 'warning';
  duration?: number;
  onClose: () => void;
  position?: 'top-center' | 'center-right'; // 新增：位置选项
}

const Toast: React.FC<ToastProps> = ({ message, type = 'success', duration = 2000, onClose, position = 'top-center' }) => {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    // `duration <= 0` = **常驻，不自动关闭**。
    // 这个分支原本是给工坊调样式临时加的（配合样板一直挂着看间距），那个调试开关已经删了，
    // **当前没有任何调用方传 0**。机制本身保留：以后要盯住某条提示（比如排查一闪而过的
    // 报错）时，传 0 就能让它停在那儿，比改代码加日志快。
    // ⚠️ 常驻态**没有手动关闭入口**（本组件没做点击关闭），别在正式提示上传 0，
    //   否则它会永远糊在界面顶部。
    if (duration <= 0) return undefined;
    const timer = setTimeout(() => {
      onCloseRef.current();
    }, duration);

    return () => clearTimeout(timer);
  }, [duration, message, type]);

  // 根据 position 计算样式
  const positionStyles = position === 'center-right' ? {
    top: '70px', // 标题和 tab 之间的位置
    left: 'calc(50% + 100px)', // 向右偏移以适应左侧边栏（假设边栏约200px宽）
    transform: 'translateX(-50%)'
  } : {
    top: '60px',
    left: '50%',
    transform: 'translateX(-50%)'
  };

  return (
    <div 
      className="fixed z-[9999]"
      style={positionStyles}
    >
      <div
        // ⚠️ **2026-10-26：这个 toast 是「恒定浮层」，不跟主题、也不跟皮肤。**
        //   用户口径：「我这块 message 应该不用跟着主题变，都是白色」。
        //   原来底是 `bg-surface dark:bg-surface-raised`（**跟着主题翻**），而下面文案是
        //   写死的 T2 `#181818`（**不跟**）—— 两头不一致，主题/皮肤一深就是**黑字压深底**
        //   （用户：「结果主题换了，这块看不见」）。⇒ **底写死白色**，与写死的字色配对，
        //   两边都不再跟主题走（与 banner「底写死、字就必须配对写死」同一个手法）。
        //   ⚠️ `data-toast-constant` 是给皮肤态**豁免**用的：Toast 在 DOM 上落在触发它的页面里，
        //   工坊的 toast 就在 `data-skin-management-page` 子树内，会被皮肤那批文字重绑
        //   （`.text-[#181818]` → 皮肤前景色）翻成近白 ⇒ 白底白字。
        //   豁免规则在 `skinPresentation.css`，**删了这个属性就会中招**。
        data-toast-constant="true"
        className="flex items-center justify-center gap-2 rounded-lg bg-white"
        style={{
          padding: '12px 20px',
          boxShadow: '0px 0px 10px 0px rgba(0, 0, 0, 0.08)'
        }}
      >
        {/* 【2026-10-28 用户定案】`success` 档图标换成 **iconfont 字体图标**。
            用户原话：「然后icon用这个，icon-NC_icon_tianjiawancheng，左侧显示，20 * 20」
            —— 这条是冲着工坊「技能已修改！」那条 toast 说的，但 `success` 档是**全应用共用**的，
            换一次「技能已修改！」「技能已进化！」以及别处所有 success 提示都跟着换（这是他要的效果：
            20.png 里「技能已修改！」「技能已进化！」两张稿子用的是同一颗绿勾）。
            · 原来是 `public/addtoast.svg`（20×20 的**绿实心圆底 + 白色对勾**，两色拼成的图）。
              换成字体图标后只剩**单色字形**，圆底没有了 —— 这是换字体图标的必然结果，
              别为了"保留圆底"再套一层 `rounded-full bg-[#06BC64]`。
            · 类名 `.icon-NC_icon_tianjiawancheng`（content `\e6a6`，见
              `public/iconfont/iconfont.css:700`）。⚠️ **别抄成带 `1` 的
              `icon-NC_icon_tianjiawancheng1`** —— 那是另一颗（`employeeIconData.ts` 的 `Success`
              在用），用户点名的是**不带 1** 的这个。图标字体类名区分大小写与后缀。
            · 尺寸 20×20 = 上面 `info` 档那颗同规格（`h-5 w-5` + `text-[20px]`），
              `inline-flex + items-center justify-center` 用来把字形 advance width 收进正方形容器。
            · **左侧显示**由外层容器的 flex 顺序 + `gap-2` 天然保证（图标在文案之前），
              不用额外写 `order` / `mr-*`。
            · 颜色 `#06BC64`：**用户没给**这一档的字色，取的是被替换掉那张 svg 圆底的绿
              （`addtoast.svg` 里 `fill="#06BC64"`），与 20.png 那颗绿勾同色。
              写死值不套 token：本 toast 是**恒定浮层**（底在下层写死白），颜色必须跟底配对写死；
              而且工坊那套「已采纳」色也是 `#06BC64`（见 `proposalView.ts:401` 的注释），同一个绿。
            · ⚠️ 写了 `text-[#06BC64]` 就必须同步在 `skinPresentation.css` 的
              `[data-toast-constant="true"]` 挂点下补一条同名豁免 —— 与 `#3A3A3A` 那条同手法。 */}
        {type === 'success' && (
          <i
            className="iconfont icon-NC_icon_tianjiawancheng inline-flex h-5 w-5 shrink-0 items-center justify-center text-[20px] leading-none text-[#06BC64]"
            aria-hidden="true"
          />
        )}
        {/* 【2026-10-27 用户定案】`info` 档的图标。
            用户原话：「技能未采纳，点击的时候没有加图标：icon-NC_icon_tishiS，public 里面的，
            补一下」「就是 message 消息弹窗里面的图标」。
            工坊的「不采纳 / 技能未采纳」走的正是 `type='info'`（见 `WorkshopView` 的
            `handleReject` / `handleSkip`，那两处注释早就写着「设计稿里是灰色信息图标，不是绿勾」）
            —— 而本组件原来**只给 `success` 渲染图标**，info / error 一律光板，所以那条 toast
            一直缺图标。全应用只有工坊在用 `info`（另两个调用方 AgentCreateModal / AgentsView
            只传 error 与 success）⇒ 补这一档不影响别处。

            · 图标走 **iconfont 字体**，不是图片：`public/iconfont/iconfont.css:692` 的
              `.icon-NC_icon_tishiS`（content `\e6a4`）。
              （注：`success` 档 2026-10-28 也已从图片换成字体图标，两档现在是同一套来源。）
            · 尺寸对齐上面那张 `w-5 h-5`（20px）；`inline-flex + items-center justify-center`
              是仓内 iconfont 的通用写法（见 `ExecutionIcon` / `Sidebar`），用来把字形的
              advance width 收进正方形容器，免得撑歪这一行的居中。
            · 颜色 **2026-10-27 二次定案：`#3A3A3A`**。用户原话：「这块未采纳的字体图标，
              颜色给我改成这个：background: #3A3A3A;」—— 他给的是设计标注里的 `background`，
              但**字体图标是字形，没有可填的底**（`background` 上去只会糊出一个方块），
              真要改的就是字形的 `color`，所以落点是 `text-[#3A3A3A]`。
              （前值是 `#868686` = 工坊 T4 中性灰。现在这个更深，且**不在工坊那套 T1-T5 灰阶里**
              —— 它是用户直接点的值，就按他给的写精确值。）
            · 颜色写精确值、**不套 token** —— 本模块的口径就是「T2 以下不套 token」
              （见 `ProposalBoard` 的注释），而且本 toast 是**恒定浮层**（底在下面写死白），
              颜色必须跟底配对写死。
            · ⚠️ **写了 `text-[#3A3A3A]` 就必须同时去 `skinPresentation.css` 加豁免**：那边
              `[data-skin-management-page] .text-[#3A3A3A]`（或同类灰阶重绑）会把它翻成
              皮肤的前景色，而本 toast 底恒为白 ⇒ 白底浅色看不清。
              豁免已经加在同一文件的 `[data-toast-constant="true"]` 挂点下，
              **改这里的色值就要同步改那条规则的类名，两头必须一致**。 */}
        {type === 'info' && (
          <i
            className="iconfont icon-NC_icon_tishiS inline-flex h-5 w-5 shrink-0 items-center justify-center text-[20px] leading-none text-[#3A3A3A]"
            aria-hidden="true"
          />
        )}
        {/* 文案（设计稿 2026-10-23 用户给的截图指向这个弹窗）：
            `16px / normal / 行高 24px / 字距 0 / 居中`，颜色 = **文字/T2 `#181818`**。
            原来是 `text-sm font-medium text-foreground`（14px / 500 / `#0D0D0D`）。
            · 居中已经由外层 `justify-center` 保证，这里不用再写 `text-center`。
            · 颜色写精确值：`--lobster-foreground` 是 T1 档 `#0D0D0D`，比设计给的 T2 深一档。
              跟本模块其它几处（`#585858` T3 / `#868686` T4 / `#B5B5B5` T5）一个口径。
            · ⚠️ 这是**公共组件**，改的是全应用的 toast 文案，不止进化工坊。
            · 上面那个图标 `w-5 h-5` = **20×20**，与用户给的尺寸一致，未改。 */}
        <span className="text-[16px] font-normal leading-6 tracking-normal text-[#181818] whitespace-nowrap">{message}</span>
      </div>
    </div>
  );
};

export default Toast;
