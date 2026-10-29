/**
 * 进化工坊「待处理」—— 扫描进行中的舞台。
 *
 * 【2026-10-27 产品口径】点「开启自主进化」（或拨顶栏那个开关）的那一刻就开始扫描，
 * 主区换成「一句轮播文案 + 扫描动画」，文案按下面的次序**自动逐条切换**。
 * 未开启时仍然是「开启自主进化，让经验沉淀为SKILL」那套引导版式（见 ProposalBoard）。
 *
 * 几何是产品给死的，别自己调：
 *   · 文案卡片 **264 × 36** / 圆角 **8** / 内边距 **8px 12px** / 白底
 *     / 阴影 `0 2px 12px rgba(108, 100, 252, 0.1)`
 *   · 卡片**放在视频盒子外面**、紧贴盒子顶边（竖排流里的一行），不是叠在画面上
 *     —— 2026-10-28 用户定案：「给外套一个盒子放视频文件，然后这个盒子上面紧贴着放 title，
 *     这样永远不会重叠，并且 title 在视频上面」。
 *     所以位置靠**布局**保证，不再有 `top` / 偏移百分比这类推导。
 * 内容高 = 36 - 8×2 = **20px**，正好是 `leading-5`；最长那句（20 字 + 省略号）
 * 在 12px/240px 可用宽里刚好压线，所以必须 `truncate` 兜底，别改回 13px。
 */
import { useEffect, useRef, useState } from 'react';

/**
 * 轮播文案，**次序就是产品定的次序**（每个阶段取一句，按阶段推进）：
 * 开始扫描 → 扫描中 → 识别规律 → 提炼能力 → Skill进化 → 收尾检查。
 * 改次序前先回头对一遍设计稿，这是产品逐字给的，不是随手排的。
 */
const SCAN_CAPTIONS = [
  '正在翻阅对话，寻找那些值得留下的好方法...',
  '让聊过的每一句，都有机会派上新用场。',
  '正在划重点，这次不用你动手。',
  '你负责聊出灵感，我负责记住方法。',
  '正在寻找你的“常用招式”。',
  '把“这次做得不错”，变成“下次也会”。',
  '每一次复盘，都是下次少走的弯路。',
  '再检查一遍，好方法也要经得起推敲。',
] as const;

/**
 * 切换间隔。扫描动画一圈 3.63 秒，这里取 3.5 秒 —— 跟动画基本同步，
 * 文案不会在同一个扫描周期里跳两次。产品口径「跟动画同步」。
 */
const SCAN_CAPTION_INTERVAL_MS = 3500;

/** 扫描动画素材（`public/skill/` 下的资源统一走 BASE_URL 拼，别写死 `/skill/...`）。 */
const SCAN_ANIMATION = `${import.meta.env.BASE_URL}skill/scanning.mp4`;

/**
 * 深色模式的扫描动画素材（2026-10-29 用户点名：深色下这块换成 `scanningBlack.mp4`）。
 *
 * 做法沿用工坊深色适配的**既定手法**（见 `index.css` 里那三组"换图"规则：hero 底纹、
 * 空态插画、起草者 logo）：同一位置渲染两个 `<video>`，浅色不带 `hidden`、深色带 `hidden`，
 * 显隐由 `index.css` 的 `html:where([data-theme="classic-dark"]) …--light/--dark` 翻过来。
 * **组件不读主题 state** —— 这是那一整套做法的前提，别改成事件监听换 `src`。
 *
 * ⚠️ 两版素材的几何**互相等价**（无头 Electron 逐帧量过内容带，判据=与角落像素差 >30
 *    的像素在行内占比的中位数 >3%）：
 *      · `scanning.mp4`（浅色）1436×1080，内容带 257~793 共 537 行，宽/内容高 = 2.674
 *      · `scanningBlack.mp4`（深色）1664×1248，内容带 295~917 共 623 行，宽/内容高 = 2.671
 *    两版宽高比与「内容带在原始画面里的相对位置」都几乎相同，所以套同一组
 *    `object-fit: cover` + `object-position: 50% 48%` 之后，内容带在 960×470 盒子里的落位
 *    逐像素对齐（算下来都是距盒顶约 50px、距盒底约 61px）——
 *    ⇒ `index.css` 里 `.workshop-scan-box` 的 `aspect-ratio` 与 `.workshop-scan-video` 的
 *      `object-position` **不用分深浅各写一套**。换素材要重算，别拿这两个比例当常量抄。
 */
const SCAN_ANIMATION_DARK = `${import.meta.env.BASE_URL}skill/scanningBlack.mp4`;

export function WorkshopScanningStage() {
  const [captionIndex, setCaptionIndex] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const darkVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setCaptionIndex((prev) => (prev + 1) % SCAN_CAPTIONS.length);
    }, SCAN_CAPTION_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    // React 的 `muted` 属性在部分版本里不会真的落到 DOM，自动播放会被拦。
    // 显式再设一次，双保险（静音是 autoplay 的前提）。**两支视频都要**。
    for (const video of [videoRef.current, darkVideoRef.current]) {
      if (video) video.muted = true;
    }
  }, []);

  useEffect(() => {
    // 深浅两版**同时挂在 DOM 上**（换图那套做法），但视频比图片贵：藏起来的那支不该继续解码。
    // ⚠️ 判据仍然全在 CSS —— 这里只是问一句「你被 CSS 藏起来了吗」，不自己判断主题，
    //    所以 `classic-dark` 之外 14 套主题（含 AI 换肤）一律落回浅色这支的行为自动一致。
    // 主题切换只会改 `html` 的 `data-theme`（极少数皮肤会动 `class`），观察这两个属性即可。
    const syncPlayback = () => {
      for (const video of [videoRef.current, darkVideoRef.current]) {
        if (!video) continue;
        if (window.getComputedStyle(video).display === 'none') {
          video.pause();
        } else if (video.paused) {
          // `play()` 返回的 Promise 在极少数情况下会 reject（窗口不可见等），吞掉即可，
          // 下次主题变化/重挂载会再试一次。
          void video.play().catch(() => {});
        }
      }
    };
    syncPlayback();
    const observer = new MutationObserver(syncPlayback);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return () => observer.disconnect();
  }, []);

  return (
    // ⚠️ **2026-10-28 最终结构（用户定案）：竖排 —— 文案卡在外、紧贴视频盒子顶边**。
    //   用户原话：「给外套一个盒子放视频文件，然后这个盒子上面紧贴着放 title，这样永远不会重叠，
    //   并且 title 在视频上面。」后来又补一句：「title 放到外面懂么？紧贴着盒子」。
    //   ⇒ 卡片**不是**叠在画面上，而是 `.workshop-scan-stack` 里紧挨在 `.workshop-scan-box` 上面的
    //      一行普通流元素。位置由布局保证：两张图片/两行永远不重叠，也不需要 `top` 百分比、
    //      `absolute`、`translate`。之前 30px → 10px → 16px → 2.2222% 那整条推导链**全部作废**。
    //   ⇒ 以后想调卡片离画面多远，加 `gap` 或 `mb` 就行，别回到绝对定位。
    //   ⚠️ 视频盒子仍然要裁掉上下白边（素材 960×720 里画面只占中间 470 行）：
    //      不裁的话盒子高 = 整段素材高，窗口一大被拉到 774，画面在盒子中间、四周全是白，
    //      卡片贴在盒子顶上会离画面老远（用户原话「视频周围的最大高度影响到咱的定位了」）。
    //      裁法现在是**视频自己 `width/height: 100%` + `object-fit: cover` + `object-position: 50% 48%`**，
    //      数值推法全在 `index.css` 的 `.workshop-scan-video` 注释里。
    //      2026-10-28 从「`height: auto` + 负 `margin-top`」改成这套，是因为旧写法视频的**布局盒**
    //      总比盒子可见区高一大截（931×698 vs 931×455），DevTools 选中视频时高亮出一大块，
    //      用户会误判成「父级的高度限制没生效」。改成 cover 之后两者尺寸完全一致。
    //   ⚠️ **宽度一次性算在 `.workshop-scan-stack` 上**
    //      （`min(100%, (可用高 − 60px) × 960/470, calc(322px × 960/470))`），盒子只写 `width: 100%`。
    //      别再让盒子自己去 `min(100%, …)` 参照父宽 ——
    //      舞台是 `items-center` 的 flex 纵列，子项不再被 stretch，那种写法会形成循环依赖，
    //      整块塌成「正中一个白色小胶囊」（2026-10-28 真机踩过，详见 `index.css` 舞台那段注释）。
    //      扣减的 60px = 卡片 36px + 卡片下方 `mb-6` 的 24px：可用高先让出这些，剩下的才是视频的。
    //      末尾那项是**高度上限**（用户 2026-10-28 先后说「视频的高度整个减少 48」「再小 100」
    //      ⇒ 从 470 收到 322px），防止窗口最大化时画面撑满整屏；
    //      写成 `calc(322px × 960/470)` 是为了让「按高度调」这件事一眼可见。
    //   ⚠️ 舞台的 `p-6`（四边各 24px）是用户 2026-10-28 指定的：「父级盒子加个上 padding24」，
    //      随后改为「上下左右都改成 padding24」。原来是左右 150px 的宽边距，现在收窄成 24px，
    //      画面因此可以铺得更宽（宽度公式里的 `100%` 就是内容盒宽度，padding 一变自动跟随，
    //      公式本身不用动）。
    //      上下那 24px 会从 `100cqh` 里被扣掉（`cqh` 参照内容盒），所以宽度公式那边**不用**再减一次。
    <div className="workshop-scan-stage flex h-full min-h-0 flex-col items-center justify-center p-6">
      <div className="workshop-scan-stack flex shrink-0 flex-col items-center">
        {/* 卡片：`mb-6`（24px）是用户 2026-10-28 指定的「title 向上 24px」，即卡片底边
            与视频盒子顶边之间留 24px 的间隙（原来是 `mb-0` 严丝合缝）。
            ⚠️ 改这个数字**必须同步改** `index.css` 里 `.workshop-scan-stack` 的高度扣减项
            （原本只让出卡片 36px，现在要让出 36 + 24 = 60px），否则矮窗口下整栈会顶出舞台。
            `shrink-0` 防止被 flex 压扁。尺寸/圆角/内边距/阴影/字体规格都是产品给死的，
            注释见文件头与 `<span>` 处。
            ⚠️ **深色版底色/阴影不走 Tailwind 类**（2026-10-29 用户给死值：
               `background: rgba(49, 43, 129, 0.8)` / `box-shadow: 0 2px 12px rgba(14, 12, 52, 0.1)`），
               改成挂 `workshop-scan-caption-card` 这个钩子、由 `index.css` 在 `classic-dark` 下覆盖。
               理由是那两条 Tailwind 任意值类（`bg-white` / `shadow-[…]`）特异性都是 0,1,0，
               而深色规则是 0,2,0，能压住 —— 跟工坊其它深色适配同一个路子，组件不读主题 state。 */}
        <div className="workshop-scan-caption-card mb-6 flex h-9 w-[264px] max-w-full shrink-0 flex-col items-center justify-center rounded-lg bg-white px-3 py-2 shadow-[0px_2px_12px_0px_rgba(108,100,252,0.1)]">
          {/* `key` 换值即重新挂载，靠 index.css 的淡入动画做切换过渡。
              字体规格是产品给的：PingFang SC / 12px / 400 / 20px / **`text-align: justify`**
              / 字距 0 / 颜色 **#4239D4**。
              ⚠️ `justify` 对**单行**其实是空转（CSS 规范里最后一行不拉伸），产品标注里自己也写了
              「浏览器可能不支持」；这里按规格写下来，视觉上等同左对齐 —— 真要让字撑满得用
              `text-align-last: justify`，那是另一个决定，等设计确认再说。
              `truncate` 兜底：最长那句在 240px 可用宽里压线，宁可省略也别顶出卡片。 */}
          <span
            key={captionIndex}
            className="workshop-scan-caption w-full truncate text-justify text-[12px] font-normal leading-5 tracking-normal text-[#4239D4]"
          >
            {SCAN_CAPTIONS[captionIndex]}
          </span>
        </div>
        {/* 视频盒子：裁切掉上下白边的画面内容带。宽 100% 由 `.workshop-scan-stack` 定死。
            ⚠️ 里面是**两支视频、只显示一支**（2026-10-29 深色换 `scanningBlack.mp4`）：
               浅色那支不带 `hidden`、深色那支带 `hidden`，显隐由 `index.css` 的
               `.workshop-scan-video--light/--dark` 规则在 `classic-dark` 下翻过来 ——
               跟工坊 hero 底纹/空态插画/起草者 logo 那三组完全同一个手法，组件不读主题 state。
               两支的 `src` 不同，浏览器按各自元素缓存/解码，不共享；被藏起来的那支由上面那个
               effect 暂停，避免双份解码。
               深色那支**不写 `autoPlay`、只 `preload="metadata"`**：它默认被 `hidden` 藏住，
               自动播放等于白解一份 6.1MB 的码；但留 `metadata` 是为了让切到深色时首帧出得快
               （只拉 moov，不拉全片。写成 `none` 会先空一瞬再出画面）。
               切到深色时上面的 effect 会调 `play()` 把它拉起来。 */}
        <div className="workshop-scan-box shrink-0">
          <video
            ref={videoRef}
            className="workshop-scan-video workshop-scan-video--light"
            src={SCAN_ANIMATION}
            autoPlay
            loop
            muted
            playsInline
            aria-hidden="true"
          />
          <video
            ref={darkVideoRef}
            className="workshop-scan-video workshop-scan-video--dark hidden"
            src={SCAN_ANIMATION_DARK}
            preload="metadata"
            loop
            muted
            playsInline
            aria-hidden="true"
          />
        </div>
      </div>
    </div>
  );
}