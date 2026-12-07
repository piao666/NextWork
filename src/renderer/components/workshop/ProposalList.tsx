/**
 * 进化工坊「看板」—— 对应 openclaw 的 board 模式。
 *
 * 版式（设计稿 2026-10-23，宽屏 + 小屏两张）：
 *   顶部状态 tab（全部 / 待处理 / 已采纳 / 已拒绝 / 已隔离 / 已过时，**选中项是一颗浅灰胶囊**）
 *   ├ 左栏（`200px`~`320px`，**随窗口宽连续变化**，公式在 index.css）：搜索框 + 按「今天 / 更早」分组的卡片式列表
 *   └ 右栏（`flex-1`）：提案详情（见 `ProposalDetail.tsx`）
 *
 * ⚠️ **「小屏（≤960px）左栏整列隐藏」这条口径已于 2026-10-26 撤掉**（原 `max-[960px]:hidden`；
 * 设计稿小屏那张画的就是「tab 紧下面是详情、中间没有列表」）。
 * 撤的理由：左栏要收窄，而隐藏区间（≤960）正好把收窄断点包在里面
 * ⇒ 不撤的话那条响应式**在真机上永远看不到**。
 * ⇒ 现在左栏**任何窗口宽都在场**，「窄屏下没有选提案的入口」这个已知缺口**随之消失**。
 * ⚠️ **宽度同一天走过三版**（两档断点 → 连续公式），别按前两版改回去：
 *   ① 设计稿的 **540** 断点 —— 他真机撞到的是 **800**（「屏幕宽度到了 800，收不下去了」，
 *      右栏的「采纳 / 修改 / 不采纳」已经挤到换行）⇒ 判据是**右栏还站不站得住**，
 *      不是「设计稿写了多少」；
 *   ② `w-[328px]` + `max-[800px]:w-[200px]` 两档 —— 800→801 一跳 128px，
 *      他拖窗口时看着「一下弹出、不顺滑」；
 *   ③ **现状**：值搬进 index.css（`.workshop-proposal-rail` / `.workshop-proposal-card`），
 *      **≤800 恒 200 / ≥1024 恒 320 / 中间线性**，右栏 `flex-1` 自然吃剩下的
 *      （这就是他要的「左侧一点变大、右侧再自适应」）。
 *      上界取 1024 是为了**客户机（1024×768）上左栏仍是设计稿的宽度**。
 *      ⚠️ **2026-10-29 上界从 328 收到 320**（用户：「这块宽度 320」），卡片同步 276 → 268。
 * tab 行在窄屏下横向滚动（设计稿里最后一项被裁在右边缘，没有渐隐遮罩）。
 *
 * 本组件不发请求，只呈现 + 回调；请求编排在 WorkshopView。
 */
import { XMarkIcon } from '@heroicons/react/24/outline';
import React, { useLayoutEffect, useMemo, useState } from 'react';

import type { ProposalActionBlockedReason } from './ProposalChrome';

import type {
  SkillProposalInspectResult,
  SkillProposalManifestEntry,
} from '../../../shared/skills/workshop';
import { i18nService } from '../../services/i18n';
import ProposalDetail from './ProposalDetail';
import {
  canShowRollbackAction,
  displayProposalHeading,
  displayProposalSkillName,
  displayProposalTitle,
  formatListAge,
  listStatusDotClass,
  listStatusTextClass,
  PROPOSAL_TABS,
  type ProposalTabKey,
  RECENCY_GROUP_ORDER,
  recencyGroupOf,
  SKILL_PROPOSAL_STATUS_LABEL,
} from './proposalView';
import WorkshopCategoryStrip from './WorkshopCategoryStrip';

/** 待处理页空态插画（`public/skill/noData.webp`，480×325 的两倍图）。
    跟同目录其它素材一样用 `BASE_URL` 拼，别写死 `/skill/...`（生产环境 vite base 是 `./`）。
    ⚠️ 2026-10-28 加了**深色版** `noDataBlack.webp`（用户给）。
    · 整图比例两者一致（480/325 = 1.477 vs 2040/1376 = 1.483），所以 `w-[240px]` 给哪张
      框都是 240×162 —— **尺寸类原样共用，只换图源**。
    · 但深色那张**画布四周是大片透明**（真内容只占中间 288×394，约画布宽 14%），
      内容看起来会明显比浅色那张小。这是素材本身的样子，不是尺寸没对上。
    显隐由 `index.css` 里 `.workshop-empty-illustration--*` 切，组件不读主题 state。 */
const EMPTY_IMAGE = `${import.meta.env.BASE_URL}skill/noData.webp`;
const EMPTY_DARK_IMAGE = `${import.meta.env.BASE_URL}skill/noDataBlack.webp`;

interface ProposalListProps {
  proposals: SkillProposalManifestEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** 当前选中提案的 inspect 结果；未加载完为 null */
  detail: SkillProposalInspectResult | null;
  detailLoading: boolean;
  detailError: string | null;
  /** 有请求在飞时禁用动作按钮，避免乐观锁连撞 */
  busy: boolean;
  /** 引擎未 running：详情按钮组整组换「扫描中…」加载行（透传给 ProposalDetail）。
      【2026-10-26 文案】界面说「扫描中…」不说「引擎启动中…」（用户：「用户不知道啥叫引擎」）。 */
  engineStarting?: boolean;
  /** 首次列表还在拉（引擎冷启动可达 20~40s）。左栏空态不说「没有符合条件的提案」——
      那是拉完之后的结论，加载中说它就是误导。 */
  listLoading?: boolean;
  /** 当前选中提案的修订 run 是否仍在执行（2026-10-29，透传给 ProposalDetail）。
      语义与「busy」不同：busy 只覆盖一次 IPC 往返，修订是引擎侧一整个 agent run。 */
  revisionRunning?: boolean;
  onApply: (entry: SkillProposalManifestEntry) => void;
  onAdjust: (entry: SkillProposalManifestEntry) => void;
  /** 「修改」被锁住时点下去的回调（锁住仍可点，点了弹一句提示，见 ProposalDetail 同名 prop）。 */
  onAdjustBlocked?: () => void;
  /** 「采纳 / 不采纳」被锁住时点下去的回调（1130，透传给 ProposalDetail，理由见那边）。 */
  onActionBlocked?: (reason: ProposalActionBlockedReason) => void;
  onReject: (entry: SkillProposalManifestEntry) => void;
  /** 【2026-11-18 S4】已应用提案的「回退上一版」，透传给 ProposalDetail。 */
  onRollback?: (entry: SkillProposalManifestEntry) => void;
}

const ProposalList: React.FC<ProposalListProps> = ({
  proposals,
  selectedId,
  onSelect,
  detail,
  detailLoading,
  detailError,
  busy,
  engineStarting,
  listLoading,
  revisionRunning,
  onApply,
  onAdjust,
  onAdjustBlocked,
  onActionBlocked,
  onReject,
  onRollback,
}) => {
  const [activeTab, setActiveTab] = useState<ProposalTabKey>('pending');
  const [search, setSearch] = useState('');

  const countOf = (key: ProposalTabKey): number =>
    key === 'all' ? proposals.length : proposals.filter(p => p.status === key).length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proposals.filter(p => {
      if (activeTab !== 'all' && p.status !== activeTab) return false;
      if (!q) return true;
      // 搜索要匹配**用户看到的标题**：引擎的 title 是 `Create X` / `Update X` 机器串，
      // 界面上剥了前缀，拿原文匹配的话搜「办公文档」能中、搜「创建办公文档」反而中不了。
      // ⚠️ **别在这里改用 `displayProposalHeading`**（2026-10-29）：本过滤在 `useMemo` 里，
      // deps 只有 proposals/activeTab/search，而 heading 要读**已装技能表 + 翻译缓存**——
      // 那两样异步落地时本 memo 不会重算 ⇒ 搜索用着一份陈旧的标题。
      // 实际上也不必要：heading 只在命中已装技能时与 title 后缀不同，而命中要么是**同一条技能名**
      // （exact，title 剥前缀后就是它），要么是**以它开头的派生 slug**（derived，title 里含它）
      // ⇒ `displayProposalTitle` 的子串匹配本来就覆盖这两类，零损失。
      return (
        displayProposalTitle(p.title).toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.skillKey.toLowerCase().includes(q)
      );
    });
  }, [proposals, activeTab, search]);

  const groups = useMemo(
    () =>
      RECENCY_GROUP_ORDER.map(name => ({
        name,
        items: filtered.filter(p => recencyGroupOf(p.updatedAt) === name),
      })).filter(g => g.items.length > 0),
    [filtered],
  );

  const flat = useMemo(() => groups.flatMap(g => g.items), [groups]);
  // 选中项可能因为切 tab 掉出当前列表，此时回落到第一条，避免右侧空着。
  const selected = flat.find(p => p.id === selectedId) ?? flat[0] ?? null;

  /**
   * 【2026-10-29 修 bug：切 tab 后「标题变了、正文没变」】
   *
   * 上面那处回落**只在本组件内部生效**，而详情正文不在本组件手里 ——
   * `ProposalDetail` 的 `detail` 由 `WorkshopView` 用 `details[activeProposalId]` 取，
   * 看板 tab 下 `activeProposalId` **就是 `selectedId` 本身、没有任何回落**
   * （见 `WorkshopView.tsx` 那行 `activeTab === 'board' ? selectedId : ...`）。
   * 于是切「待处理 → 已应用」时两边各自算一套：
   *   · 本组件：`selected` 已回落成新 tab 的第一条 ⇒ 标题 / 徽章 / 等待时长全换成新提案；
   *   · 上层：`selectedId` 还是旧那条 ⇒ `detail` 仍是**旧提案的正文**。
   * ⇒ 界面出现「标题是 A、正文是 B」（现场截图：标题 `nextclaw video generation`，
   *   正文首行却是 `name: "weather-location-validation"`）。
   *
   * 回落的判据（tab 过滤 + 搜索过滤）住在本组件，上层**算不出来**，所以只有一条路：
   * 把回落结果回灌上去，让上下层用同一个 id。
   *
   * ⚠️ 只在「当前选中项不在过滤结果里」时补：用户主动点的那条只要还在列表里就尊重他的选择
   * （哪怕它排在第二位），别每次 `flat` 变化都无脑 `onSelect(flat[0])`。
   * ⚠️ `flat.length === 0` 时提前返回：没有可选项，上层保持原 `selectedId`，
   * 空态由 `ProposalDetail` 那边自己兜，这里补一下反而会把选中项无谓清掉。
   * ⚠️ **必须是 `useLayoutEffect` 不是 `useEffect`**：后者在浏览器绘制**之后**才跑，
   * 中间会有一帧「entry 已经是新的、detail 还是旧的」被画出来 —— 那正是用户报的那个画面。
   * `useLayoutEffect` 在绘制前同步回灌，React 会在同一帧内重渲染，用户看不到错配帧。
   */
  useLayoutEffect(() => {
    if (flat.length === 0) return;
    if (selectedId && flat.some(p => p.id === selectedId)) return;
    const first = flat[0];
    if (first) onSelect(first.id);
  }, [flat, selectedId, onSelect]);

  // 详情正文是否属于**另一条**提案（切换 tab / 搜索导致 `selected` 回落后，
  // 上层 `detail` 要等一次 setState + 一次 inspect 才跟上 ⇒ 中间这段是错配）。
  // ⚠️ 只在 `detail` 非空且 id 不符时才为 true：`detail === null` 是「还没读到」或
  // 「读失败」，那两种交给 `detailLoading` / `detailError` 自己表达，别在这里吞掉
  // —— 否则 inspect 失败会永远停在「正在读取提案内容…」。
  const detailMismatch = Boolean(selected && detail && detail.record?.id !== selected.id);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 状态 tab。
          ⚠️ **选中态是浅灰胶囊、不是下划线**（设计稿 2026-10-23 改的，原来是 `border-b` + 一条
          主色下划线）。横线现在归整行管（`border-b` 挂在容器上，不是某个 tab 上），
          这样窄屏横向滚动时横线始终铺满可视宽度。
          `overflow-x-auto`：窄屏放不下就横向滚（设计稿小屏那张最后一项被裁在右边缘）。
          `shrink-0` + `whitespace-nowrap` 是前提 —— 否则 flex 会把每颗 tab 压缩换行。
          ⚠️ **2026-10-23 加了 `px-6`（左右 24px）**（用户：「tab 是看板界面的时候：
          `scrollbar-hidden flex shrink-0 items-center gap-6 overflow-x-auto border-b border-border pb-4`，
          左右 padding 24px」）—— 本组件**只在看板 tab 下渲染**，所以无条件加就等于「看板时才加」。
          · 这是给根容器那 `px-6` 在看板下不挂打的补丁（跟顶栏那条同批）。
          · ⚠️ **连带：那条 `border-b` 横线现在左右各缩进 24px**（它挂在这个带 padding 的容器上），
            不再铺满可视宽度 —— 上面注释里那句「始终铺满」**只对窄屏横向滚动的场景成立**了。
            要横线仍铺满，得把线挪到不含 padding 的外层；**他没说，没动**。
          · ⚠️ **跟左栏内容对齐**：左栏自己的 padding 当天从 `px-5`(20) 改成了 `px-6`(24)
            ⇒ **两边都是 24px，标题/tab 胶囊与左栏第一张卡片对得齐**
            （曾差 4px，已消解 —— **别再单独动其中一处**）。
          ⚠️ **2026-10-23 行内 `gap-6`(24px) 改成 `gap-2`(8px)**（用户：「这块里面的按钮
            gap 改成：8px」）—— 这是**胶囊之间的间距**，跟下面内容容器那个被删掉的 `gap-6`
            是**两处不同的东西**（那个是左右两栏之间的间距）。**别把两个 `gap` 混着改**。 */}
      <WorkshopCategoryStrip>
        {PROPOSAL_TABS.map(tab => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] leading-5 transition-colors ${
                active
                  ? 'bg-surface-raised font-medium text-foreground'
                  : 'text-[#585858] hover:text-foreground'
              }`}
            >
              {tab.label} ({countOf(tab.key)})
            </button>
          );
        })}
      </WorkshopCategoryStrip>

      {/* ⚠️ **上间距的 `pt-4` 去掉了、而且没加回来**（2026-10-23 用户：
            「`flex min-h-0 flex-1 gap-6 pt-4`，去掉这块的 padding」）——
            跟他同批说的「根容器 `px-6` 去掉」那条，他随后要了回去（「这块左右padding改回来」），
            **这一条没有**（原话只说**左右**）⇒ 保持删除。
            · 顶上那道竖直留白现在由左栏自己的 `py-4` 给（视觉上仍有 16px，只是画在左栏内部）。
            · 去掉后 tab 行那条 `border-b` 跟内容之间**只隔 tab 行的 `pb-4`**，不再叠加。
            ⚠️ **2026-10-23 又把 `gap-6`（24px）也去掉了**（用户：「`flex min-h-0 flex-1 gap-6`，
            这块的 gap 去掉」）—— 两栏之间**不再有间隙**，左栏那条 `border-r` 直接紧贴右栏。
            · 之所以能去掉：**左右两栏各自都带了内边距**（左栏 `px-6`、右栏 `py-4 px-5`），
              间距由它们给 —— 跟「外层不留白、各块自己给」是同一条思路。
            · ⚠️ **分割线两侧的间距因此不对称、是刻意的**：
              左栏内容 → 线 = **24px**（左栏 `px-6`）；线 → 右栏正文 = **20px**（右栏 `px-5`）。
              **别为了「看着对称」把其中一个改掉**。
            · ~~窄屏（≤960）左栏整列 `hidden`，右栏自己撑满，不受影响~~ ——
              **这条随 2026-10-26 撤掉 `max-[960px]:hidden` 一起作废**（见文件头）：
              窄屏下左栏只是收窄，右栏始终跟它并排，`gap-6` 这条「无间隙」的结论**不受影响**
              （两栏本来就是靠各自的 padding 隔开的）。 */}
      {/* ⚠️ **2026-10-28 新增：整个看板区在「当前 tab 没数据」时整块换成空态插画**。
          用户截图定的版式：插画居中 + 底下一行「暂无待处理的Skills」，
          **左栏（搜索 + 列表）和右侧「选择左侧提案查看详情」占位都不展示**。
          用户原话：「看板没数据的时候：`workshop-proposal-rail ...`、
          `mx-auto flex w-full ... 选择左侧提案查看详情` 这块应该不展示」。

          ⚠️ 判据是 **`flat.length === 0`（过滤后的当前 tab 结果）**，不是 `proposals.length`：
          用户明确要「当前 tab 没数据就显示」，所以点「已拒绝 (0)」这种空 tab 也要出插画，
          哪怕「全部」里还有东西。文案则**固定这一句、不随 tab 变**（同一次确认的）。

          ⚠️ 两个**必须排除**的情况，少一个就会出真机事故：
          · `listLoading` —— 引擎冷启动 20~40s 期间列表还是空的，这时候说「暂无」是误导
            （同文件里那条「加载中不说没有符合条件」的旧口径）。加载中仍走原两栏，
            左栏显示 spinner + 「正在加载提案…」。
          · 搜索词非空 —— 用户在搜索框里打了字、结果为空，这时候把搜索框一起藏掉，
            他就**没法清空搜索**了，界面直接卡死在这屏。搜索无结果仍走原两栏的左栏提示。
          ⚠️ 拉取失败（`listError`）**不需要在这里判**：本组件根本没有这个 prop，
            上层 `WorkshopView` 在 `listError && proposals.length === 0` 时渲染的是自己的
            错误块 + 重试按钮，压根不会渲染本组件。别为一个不存在的状态加分支。

          插画规格（用户给的）：**宽 240px、高度自适应**（素材 480×325 两倍图 ⇒ 逻辑 240×162.5），
          与下方文字间距 **16px**（`mb-4`）。
          文字规格（设计稿给的）：13px / 400 / 行高 24px / `#868686`。
          `text-justify` 按规格写上 —— 跟扫描舞台那张卡片同一个已知空转（单行不拉伸），
          视觉等同左对齐，别改成 `text-align-last` 那是另一个决定。 */}
      {flat.length === 0 && !listLoading && !search.trim() ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
          {/* 深浅两版插画都渲染，靠 `index.css` 里 `.workshop-empty-illustration--*` 切显隐
              （工坊的硬约束：判据全在 CSS，组件不读主题 state）。
              ⚠️ 其它 14 套主题（含 AI 换肤）一律落回浅色那张 —— 规则只认 `classic-dark`。 */}
          <img
            src={EMPTY_IMAGE}
            alt=""
            aria-hidden="true"
            className="workshop-empty-illustration--light mb-4 w-[240px] max-w-full select-none"
          />
          <img
            src={EMPTY_DARK_IMAGE}
            alt=""
            aria-hidden="true"
            className="workshop-empty-illustration--dark mb-4 hidden w-[240px] max-w-full select-none"
          />
          <p className="text-justify text-[13px] font-normal leading-6 text-[#868686]">
            暂无待处理的Skills
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* 左：搜索 + 分组列表。**2026-10-26 起窄屏不再隐藏、只收窄**（见文件头与下面那段）。
            ⚠️ **2026-10-23 加了右侧分割线**（用户给了 `border-width: 0 1px 0 0` +
            `#EBEBEB`）⇒ `border-r border-[#EBEBEB]`。
            · 这条线挂在**本元素**上（不是父级的 `gap`/伪元素）⇒ 整列隐藏时它会一起消失、
              不会留一条孤线。**这条性质现在暂时用不上**（窄屏不再 `hidden` 了），
              但别因此就把线挪到父级去。
            ⚠️ **2026-10-23 加了自己的内边距，且当天改过一次**：
            · 先 `py-4 px-5`（上下 16 / 左右 20，用户：「这块的 padding，16px 20px」）；
            · **随即改成 `px-6`**（用户：「这块左右padding **24px**」）—— 改它的目的是
              **跟顶栏 / 状态 tab 行的 24px 对齐**（那两条同一天也补了 `px-6`）。
            ⇒ 现在看板那屏的**左边界统一是 24px**（根容器在看板 tab 下不挂 `px-6`，
              所以这 24px 就是唯一来源；它跟顶栏、tab 行**对得齐**）。
            · **`py-4` 没动**（他只说了「左右」）⇒ 纵向仍是 16。
            · ⚠️ **`py-4` 是画在滚动容器外面的**：本元素是 `flex-col`，上面是搜索框、
              下面是 `overflow-y-auto` 的列表区 ⇒ 那 16px **不随列表滚动**，
              滚动时卡片不会从这条留白里穿过去（这才是「给栏加 padding」而不是「给列表加」）。
            ⚠️ **栏宽随之从 320 加到 `w-[328px]`**（那个类现已搬进 index.css，
            见下面那段）—— 这**不是他念的数，是算出来的**：
            卡片固定 `276` + `px-6`(24×2) + 1px 右边框 = **325**，再留 3px 余量 ⇒ **328**
            （**余量口径跟上一版 320 一致**）。
            · **「加宽栏、不动卡片」这条口径是他定的**：`px-5` 那次我给了
              「左栏加宽」/「卡片改自适应」两个选项，他选**加宽** ⇒
              这次 `px-5`→`px-6` **沿用同一口径、没再问**，卡片那 276 一直没动。
            · ⇒ **栏宽跟卡片宽是配对的，别再单独动其中一个**：
              要调栏宽先按 `卡片 + 左右 padding×2 + 1 + 3` 算；
              想让栏窄回去，**卡片必须同批收窄**（栏 − 卡片 ≥ 49 是硬约束）。
              ⚠️ **这套手算 2026-10-26 起作废、改去 index.css 改公式**（见下）。
            ⚠️ **2026-10-29 栏宽 328 → 320、卡片 276 → 268**（用户：「这块宽度 320」）。
              两端一起动的，验算见 index.css（`320 − 268 = 52`，跟 328 那版同样余 3px）。
            ⚠️ **宽度当天先落成两档断点、又改成连续公式，值是搬去 index.css 的**：
              · 第一版：`w-[328px]` + `max-[800px]:w-[200px]`（用户：「如果是小于 800 的时候，
                左侧侧边栏，宽度 200px」；那之前断点还是设计稿的 540，他真机撞到 800 才改的）。
              · 第二版（现状）：**没有 `w-[...]` 了**，走 `workshop-proposal-rail` ——
                用户「800 以上慢慢展开的时候，这块一下弹出了，不是很顺滑，我想让左侧
                一点变大，然后右侧再自适应」⇒ 两档之间那一跳是 128px，太硬，改成
                **≤800 恒 200 / ≥1024 恒 320 / 中间线性**。
              · **公式、配对关系、验算全在 index.css 那段注释里**（`.workshop-proposal-rail`
                与 `.workshop-proposal-card` 两条），改值只改那儿。
                端点 200/320、151/268，变的只是「怎么从一档走到另一档」。
              · ⚠️ **卡片那 156→151 是被 200 逼的**：156 塞进 200 的栏里会溢出 5px
                （滚动区把 `overflow-x` 一并算成 `auto` ⇒ 卡片右侧被裁）。
                **栏宽 − 卡片必须 ≥ 49**（= `px-6`×2 + 1px 边框），这条约束在 CSS 里已验算。
              · ⚠️ **`max-[960px]:hidden` 同批撤掉了**：收窄断点落在隐藏区间内，
                不撤则那条响应式在真机上永远看不到（理由见文件头）。⇒ 窄屏改成收窄、不再隐藏。 */}
          <div className="workshop-proposal-rail flex shrink-0 flex-col border-r border-[#EBEBEB] pt-4 pb-6 pl-6 pr-5">
            <div className="relative mb-[23px] shrink-0">
              {/* 图标 2026-10-23 换成项目自己的图标字体（用户点名 `icon-NW_icon_sousuo`，
                16×16、色 `#868686`）—— 原来是 heroicons 的 `MagnifyingGlassIcon`
                （`h-4 w-4` + `text-[#B5B5B5]`）。**尺寸碰巧都是 16**，但色从 T5 提到了 T4。
                写法跟 `WorkshopView` 顶栏那两个 tab 图标一致（`iconfont` + `icon-NW_icon_*`
                + `text-[16px] leading-none`）；图标字体是文本，所以尺寸走 `text-[16px]` 而不是 `h-4 w-4`。 */}
              <i
                className="iconfont icon-NW_icon_sousuo pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[16px] leading-none text-[#868686]"
                aria-hidden="true"
              />
              {/* 输入框（2026-10-23 用户给的自动布局导出）：`h 32 / radius 8 / padding 0 12 / gap 8 / 白底 / 1px #EBEBEB`。
                原来是 `h-10`(40) + `rounded-xl`(12)。
                · **左侧留位 `pl-9`(36px) 保留**：设计稿是 `padding 0 12` → 图标 16 → `gap 8`，
                  文字正好从 `12+16+8 = 36` 起 —— 跟 `pl-9` 精确对上，别改成 `pl-3`。
                · `bg-surface` 保留（浅色下 surface 就是设计稿给的 `#FFFFFF`，写死会在深色主题变白块）。
                · 字号 13px / placeholder `#B5B5B5` / focus ring 他没给新值，**没动**。
                · ⚠️ **focus 那圈 ring 的浓度改过**（2026-10-23 用户：「这块输入框选中的时，
                  颜色太深了，浅一点」）—— 原来是 `focus:ring-primary`（实心主色 `#294afb`），
                  现在是 **`focus:ring-primary/30`**（主色 30% alpha）。**只调浓度、没动 1px 宽度**。
                  还嫌深就 `/20`。 */}
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="搜索技能"
                className="h-8 w-full rounded-lg border border-black/[0.08] bg-surface pl-9 pr-9 text-[14px] text-foreground placeholder-[#B5B5B5] transition-[border-color,box-shadow] hover:border-primary focus:border-primary focus:outline-none focus:shadow-[0_0_0_2px_rgba(5,145,255,0.1)]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label={i18nService.t('libraryClearSearch')}
                  className="absolute right-3 top-1/2 flex h-3.5 w-3.5 -translate-y-1/2 items-center justify-center rounded-full bg-[#B5B5B5] text-white hover:bg-[#868686]"
                >
                  <XMarkIcon className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* 滚动条隐藏（2026-10-23 用户：「`min-h-0 flex-1 overflow-y-auto`，这个滚动条隐藏」）
              —— 走项目自己的 `scrollbar-hidden`（跟顶部 tab 行那处同一个类，不是新造）。
              顺带把卡片固定宽的隐患也解了：没有滚动条占位，
              可视宽就是 295px（320 − 1px 右边框 − `px-6` 的 24×2），卡片 268 放得下、不会冒横向滚动条。
              ⚠️ **这个 295 是「栏宽 320」算出来的**，栏宽一动它就跟着动。
              ⚠️ 别的滚动区（`ProposalBoard` 大卡列、`ProposalDetail` 正文块）
              **类串跟这条不一样，没跟着改** —— 他只念了这一条。 */}
            <div className="scrollbar-hidden -mx-2 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {flat.length === 0 ? (
                <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border px-4 text-center text-[13px] text-secondary">
                  {listLoading ? (
                    <span className="flex items-center gap-2">
                      <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                      正在加载提案…
                    </span>
                  ) : activeTab === 'quarantined' ? (
                    '没有已隔离的提案。提案在应用前重跑安全扫描未通过时才会被隔离。'
                  ) : activeTab === 'stale' ? (
                    '没有已过时的提案。目标技能或支持文件在提案生成后被改动过，才会标记为已过时。'
                  ) : (
                    '没有符合条件的提案'
                  )}
                </div>
              ) : (
                groups.map(group => (
                  <div key={group.name} className="mb-4 last:mb-0">
                    {/* ⚠️ 注释**只能写在元素内部**（也就是这儿）—— 上面 `=> (` 之后是
                      **箭头函数的返回位置**，直接挂 JSX 注释会被当成对象字面量/语句块，
                      TS1005/TS1381 一串报错（我这次就是这么写坏的，跟 `ProposalList`
                      空态那次是同一个坑：**大括号注释不是哪里都能放**）。
                      分组之间的竖直间距 **16px**（2026-10-23 用户：「`mb-5 last:mb-0`，
                      这块上间距 16px」）—— 原来是 `mb-5` = 20px。他说的「上间距」我按
                      **组与组的间距**落（`mb-4` + `last:mb-0` 跟「每组 `margin-top: 16`」
                      在渲染上等效，且不会让末尾多出一段空白）。 */}
                    {/* 分组头：左组名、右「N Skills」。
                      两边都是中性灰精确值（主题的 secondary/muted 偏蓝，对不上设计稿）。
                      ⚠️ **2026-10-23 用户把下面那道 1px 横线去掉了**（「去掉这个下边线」）
                      —— 原来是 `border-b border-[#EBEBEB] pb-2`，现在**两个都去掉**
                      （`pb-2` 也去：间距改由下方的 `mt-[15px]` 一处给，两处都留会叠成 23px）。
                      头 → 卡片的间距是 **15px**。 */}
                    <div className="flex items-baseline justify-between gap-2 px-2 text-[12px] leading-[18px] text-[#868686]">
                      <span>{group.name}</span>
                      <span>{group.items.length} Skills</span>
                    </div>
                    {/* 分组头 → 列表、以及卡片之间，**都是 12px**（`mt-3` + `space-y-3`）。
                       ⚠️ **2026-10-28 用户改的**：「`workshop-proposal-card ... hover:bg-[#F3F4F6]/60`，
                       这块上 margin 改成 12px」⇒ 卡片的上 margin 统一 12px。
                       前值是「分组头 → 列表 15px（`mt-[15px]`）+ 卡片之间 2px（`space-y-0.5`）」，
                       **两个都跟着改成 12**：`space-y-3` 生成的正是每张卡的 `margin-top: 12px`，
                       第一张也吃得到，所以不用再给卡片单独加 `mt-3`（加了会变成 24px）。
                       ⚠️ 别再往卡片上加 `mt-*` —— 这条 `space-y-3` 的特异性（0,2,0）比 `mt-3`（0,1,0）高，
                       加了也不生效，只会让人以为改错了地方。 */}
                    <div className="mt-[15px] space-y-3">
                      {group.items.map(item => {
                        const isSelected = selected?.id === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => onSelect(item.id)}
                            // 选中项：浅灰底 + 圆角，右侧一条**贴着右边缘的黑色竖条**。
                            // `relative` 是给竖条定位用的（它是绝对定位，不占流）。
                            //
                            // ⚠️ **2026-10-23 用户给了这张卡的完整盒模型**（一整段自动布局导出）：
                            // `w 276 / h 88 / radius 12 / padding 12 / flex column`，
                            // 选中底 `#F3F4F6`（设计稿标注是「右侧/对话框下bg」那一档）。
                            // ⚠️ **高度没写成固定 `h-[88px]`**（用户随后补：「height88 可以去掉，
                            //   按照内容自动撑大，或者最大高度 88px」）⇒ 落成 **`min-h-[88px]`**：
                            //   保底 88、内容多就撑开，**两边都不裁**。
                            //   眼下三行都 `truncate`（单行），所以实际高度恒等于 88，
                            //   跟固定值等价；换成像样多行时才会体现差别。
                            // ⚠️ 88 这个数是能对上的，**别随手改任一项**：
                            //   padding 12×2 + 状态行 16 + `mt-1.5`(6) + 标题 22
                            //   + `mt-0.5`(2) + 描述 18 = **88** ✓
                            // ⚠️ 所以**行间距不是统一的 gap**：状态行→标题 6px、标题→描述 **2px**
                            //   （用户：「这块上下间距 6，2px」）。**别合并成一个父级 gap** ——
                            //   合并成 6px 会让高度变成 96，跟设计稿差一档。
                            // ⚠️ `#F3F4F6` 跟主题的 `--lobster-surface-raised`（`#F0F1F4`）**不是一个值**，
                            //   用户点名要 `#F3F4F6` ⇒ 浅色这里写精确值、不走 token。
                            //   **深色态已单独定案**（2026-10-28）：选中 `#2C3141` + 20% 淡白描边 + 投影、
                            //   未选中 `#1B1D27` + `#242731` 描边，规则在 `index.css` 的
                            //   `.workshop-proposal-card` 那段 —— **别在这里加 `dark:` 类**（工坊判据一律在 CSS）。
                            //   ⇒ 上面那两个 `bg-[...]` 只管浅色，深色下被 CSS 整体盖掉。
                            //   `rounded-xl` = 12px；`p-3` = 12px。
                            // ⚠️ 卡片宽**不再在这个文件里**（原来是 `w-[276px]` 固定宽）：
                            //   2026-10-26 搬进 index.css 的 `.workshop-proposal-card`
                            //   （先落成窄屏那档 `max-[800px]:w-[151px]`，父栏同批
                            //   `max-[800px]:w-[200px]`，151 = 200 − 48 − 1，是被 200 逼着
                            //   从 156 改过来的；随后因为「800 以上慢慢展开时会一下弹出」
                            //   改成连续公式），现在是跟父栏配对的 `clamp(151px, …, 268px)`。
                            //   父栏 320 − 1px 右边框 − `px-6`(24×2) = **295**，余 27px。
                            //   ⚠️ **栏宽 − 卡片必须 ≥ 49**（= `px-6`×2 + 1px 边框），
                            //   2026-10-29 收成 320/268 时这条仍成立（320 − 268 = 52）。
                            //   ⇒ **别在这儿再加 `w-[...]` 回去**：加了就是两套值打架。
                            //   公式与验算在 index.css 那段注释里，改值去那儿。
                            className={`workshop-proposal-card relative flex min-h-[88px] shrink-0 flex-col rounded-xl border border-black/[0.08] p-3 text-left transition-colors ${
                              isSelected ? 'bg-[#F3F4F6] shadow-[0_2px_8px_rgba(0,0,0,0.08)]' : 'bg-surface hover:bg-[#F3F4F6]'
                            }`}
                          >
                            {isSelected && (
                              // 选中竖条：设计稿 2026-10-23 给了精确值 `3 × 24 / radius 99 /
                              // background #000000`（标注「文字/T1」⇒ 色走 token `bg-foreground`，
                              // 跟标题同一档口径）。
                              // ⚠️ 原来是 `h-10 w-1`（40×4），**两个数都改小了**；
                              // `right-1` / `top-1/2 -translate-y-1/2` 这次没动（他没给位置）。
                              <span
                                aria-hidden="true"
                                className="absolute -right-px top-1/2 h-6 w-[3.5px] -translate-y-1/2 rounded-l-full bg-foreground"
                              />
                            )}
                            <span className="flex items-center justify-between gap-2">
                              {/* 状态行：12px / 字重 500 / 行高 16px（共用规格，颜色按状态给）。
                                时间那半边是 12px / normal / 16px / `#B5B5B5`（用户单独确认过，
                                已经是这个值，别被这里的 `font-medium` 顺带改掉 —— 它是兄弟节点）。 */}
                              <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium leading-4">
                                <span
                                  className={`h-2 w-2 shrink-0 rounded-full ${listStatusDotClass(item.status)}`}
                                  aria-hidden="true"
                                />
                                <span className={`truncate ${listStatusTextClass(item.status)}`}>
                                  {SKILL_PROPOSAL_STATUS_LABEL[item.status]}
                                </span>
                              </span>
                              <span className="shrink-0 text-[12px] leading-4 text-[#B5B5B5]">
                                {formatListAge(item.updatedAt)}
                              </span>
                            </span>
                            {/* 标题：14px / 500 / 22px。色走 token `text-foreground`
                              （设计稿标注是「文字/T1」= `#000000`，但 T1 这一档按本模块既定口径
                              **走 token、让深色主题翻**；T2 以下的精确值才写死）。 */}
                            <span className="mt-1.5 block truncate text-[14px] font-medium leading-5 text-foreground">
                              {displayProposalHeading(item)}
                            </span>
                            {/* 副标题 = **技能名的中文**（2026-10-26 用户：「这块内容挂接的不对，
                              应该是副标题，技能名称的翻译，结果现在是正文翻译了」——
                              ⇒ 这行原来挂的是 `description`（正文），挂错了）。
                              实现**复用**「待处理」那张大卡副标题那一行的 `displayProposalSkillName`
                              （ProposalBoard 里 `h-6 shrink-0 truncate text-[15px] leading-6
                              text-[#585858]` 那行），别再写第二套取值。
                              字阶不变：12px / normal / 18px / `#868686`（文字/T4）——
                              用户只说了挂接内容不对，样式没让改。
                              描述**不在本卡渲染**（这张是窄栏的紧凑卡，两行文字就是标题 + 副标题）。 */}
                            <span className="mt-1 block truncate text-[12px] leading-[18px] text-[#868686]">
                              {displayProposalSkillName(item)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 右：提案详情。空态占位跟 `ProposalDetail` 的根容器用**同一组宽度类**
            （`mx-auto min-w-0 w-[min(100%,max(972px,95.29%))] flex-1`），否则有没有选中项，
            右栏宽度会跳一下。
            ⚠️ **2026-10-29 封顶从 `max-w-[972px]` 换成宽度百分比 `w-[95.29%]`**（用户要求把工坊里
            所有 max-width 都改成 width 百分比），理由与待处理那张卡一致。**改一边就得改另一边**，
            这条配对关系仍是本文件里唯一容易漏的地方。
            ⚠️ **2026-10-31 两处又一起补了 972px 下限**：纯百分比在窄窗口下跟着缩，两侧留白比改前多，
            所以写成 `min(100%, max(972px, 95.29%))` —— 窄窗口恒 972、宽窗口按比例。
            **改宽度值必须同时改 `ProposalDetail.tsx` 那一处。**
            ⚠️ 那组注释只能写在这儿 —— 三元的分支位置放不了 JSX 注释（大括号+星号那种），
            写进去会直接是语法错误（TS1005/TS1381）。
            ⚠️ 也别在这段注释正文里写出 JSX 注释的**字面开闭标记**：里面的结束标记会把注释
            提前闭合掉，后面半句就变成代码了（这一版第一次就是这么写坏的）。 */}
          {selected ? (
            <ProposalDetail
              entry={selected}
              // ⚠️ **`detail` 必须跟 `selected` 是同一条提案**（2026-10-29）。
              // 上面那段回灌要等一次 setState，而 `detail` 是从 `WorkshopView` 的
              // `details[selectedId]` 里取的 —— 两者在切 tab 的一瞬间会短暂不同步。
              // 对不上就传 `null` + loading，让正文显示「正在读取提案内容…」：
              // **宁可空一帧也不要把 A 的正文配 B 的标题**。（现场就是那一帧被用户截到：
              // 标题 `nextclaw video generation`、正文 `name: "weather-location-validation"`。）
              detail={detailMismatch ? null : detail}
              detailLoading={detailLoading || detailMismatch}
              detailError={detailMismatch ? null : detailError}
              busy={busy}
              revisionRunning={revisionRunning}
              engineStarting={engineStarting}
              onApply={onApply}
              onAdjust={onAdjust}
              onAdjustBlocked={onAdjustBlocked}
              onActionBlocked={onActionBlocked}
              onReject={onReject}
              // 【2026-11-26 用户点名】待处理（pending）详情右下角不出现「回退上一版」：
              // 入口处就掐掉 —— 只有已应用提案才把 onRollback 交给详情。
              // 判据与详情内部的渲染闸同源（`canShowRollbackAction`），别再各写一份。
              onRollback={canShowRollbackAction(selected) ? onRollback : undefined}
            />
          ) : (
            <div className="mx-auto flex min-w-0 w-[min(100%,max(972px,95.29%))] flex-1 items-center justify-center py-4 px-5 text-[13px] text-secondary">
              选择左侧提案查看详情
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ProposalList;
