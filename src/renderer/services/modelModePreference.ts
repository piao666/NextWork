/**
 * 模型模式（auto / 手选）偏好的归属。
 *
 * 背景（2026-09-24 用户实测）：模式偏好原本只有一枚 app 级 localStorage 键
 * `cowork.manualModelMode`，于是「新建任务里拨回 auto」会把**所有**对话的
 * 开关、按钮、以及提交时带给主进程的 `manualModelSelection` 一起翻成 auto
 * —— 用户原话「以前的对话也变成了 Auto 模式，我不要影响到其他对话」。
 *
 * 现在拆成两层：
 * - 会话级 `cowork.manualModelMode.bySession`：某个对话自己的模式。用户在这个
 *   对话里拨过开关就写这里，别的对话一概不动。
 * - app 级 `cowork.manualModelMode`（沿用旧键，兼容线上已写下的 '1'）：只作
 *   「新建任务」上下文（没有 sessionId 时）的预设值，决定下一个新建对话继承
 *   什么模式。
 *
 * 会话没有自己的记录时（本次改动之前建的老对话）按数据层事实判定：override
 * 存在且不等于 agent 默认模型 = 用户在这个对话里真手选过；否则按 auto（那种
 * override 是新建会话时的预填）。判定后固化到会话记录，之后再拨别处的开关都
 * 不再影响它 —— 这是「不影响其他对话」这条诉求的落点。
 *
 * ⚠️ 只固化「手选」，不固化「auto」（2026-09-28 用户实测后改）：auto 是"没有
 * 记录时"的默认结论，固化它没有任何收益，却会让判定再也回不去 —— 会话记录在
 * resolveManualModelMode 里优先级最高，数据层后来出现什么变化都不再被采信。
 * 当时的现场：重新登录后一整批历史任务显示 Auto，而它们数据库里的
 * model_override 明明还写着 qwen3.6-flash（当时那批会话正是被 pin 固化出来的，
 * 该固化入口已在 09-29 之四连同函数一起删除）。
 * 同理，写用户意图的入口也只该由「用户拨开关/点模型」触发 —— 系统自愈绝不能
 * 走 applyModelModePreference（见 CoworkPromptInput 的 restoreAutoModelMode）。
 *
 * ## 2026-09-29：新建对话一律 auto（用户口径）
 *
 * 用户原话「新建对话的时候默认是 auto 模式」。原实现把 app 级键当「下一个新建
 * 对话继承什么模式」的预设，于是用户在**任意一处**手选过模型之后，**每一个**新建
 * 对话都继承手选：底部胶囊显示模型名而不是 Auto，提交时 manualModelSelection 还是
 * true —— 复杂度路由在新对话里被整个抑制掉。
 *
 * 现在「新建对话上下文」有自己的记录（HOME_CONTEXT_KEY，与草稿的 '__home__'
 * 同一字面量）：
 * - 新建对话只读它，没有记录就是默认的 auto；用户在这个上下文里当场手选才写它。
 * - 回到首页（coworkService.clearSession）清掉它 —— 手选只对那一次新建上下文有效。
 * - 新建会话发第一条消息时把记录移交给新会话（CoworkView.handleStartSession 的
 *   migrateSessionModelMode），于是「首页手选 → 发消息」仍然延续手选。
 *
 * app 级键**保留**（写入语义另有变化，见下一段）：它现在只服务「会话没有自己的记录、
 * override 又恰好等于 agent 默认」那种预填态的兜底（resolveManualModelMode 的最后
 * 一条），0928 的恢复动作（在新建任务里手选一次即救回那批历史会话）依赖它。
 *
 * 配套（缺一不可）：新建会话不再预填 modelOverride（CoworkView.handleStartSession）。
 * 预填值与 agent 默认同值、引擎本来就照用它，唯一实际效果是让新会话在老会话的判据
 * 里「同形」（override == agent 默认），把上面那条兜底也套到新对话头上 —— 表现就是
 * 发完第一条消息界面由 Auto 跳成模型名。
 *
 * ## 2026-09-29 之二：app 级键只置位、不再清除（补上 0928 病灶的另一半）
 *
 * app 级键原先用 removeItem 表达 auto，于是"用户选了 auto"与"从来没选过"不可区分
 * —— 0928 那三条里当时只堵住了系统自愈那一路（`restoreAutoModelMode` 带
 * persist:false），用户**手拨**这一路还开着：任何一次「在某个对话里拨回 auto」都会
 * 把它抹掉，那批「没有会话记录 + override == agent 默认」的老会话随即整片翻成 auto，
 * 而拨开关的人本意只是这一个对话改回 auto（原话「我不要影响到其他对话」）。
 *
 * 现在写入口只在手选时置 '1'，永不 removeItem —— 这枚键退化成单向前进的历史标记，
 * 回答的是"用户曾经手选过吗"这个历史问题，而"后来选了 auto"并不会让这个历史变成
 * "没选过"。想回 auto 随时回得去：那是会话记录（写 'auto'）加"override 被一起清空"
 * 一起兜住的，见下一段第 ① 条。
 *
 * ## 2026-09-29 之三：记录不是最高权威，顺序也是判据
 *
 * 下面三条都是当天实测报障（「手选过的对话显示 Auto」「发完消息自己切回 auto」）
 * 逼出来的，缺一条症状都还在：
 *
 * ① **auto 记录不再无条件采信**。老规矩是"会话记录优先于数据层事实"，但线上用户
 *    机器的表里躺着一批被刷成 auto 的脏记录（取证：连续二十多条 auto），记录优先
 *    就把用户的手选整片吃掉。现在只有 'manual' 记录直接采信；'auto' 记录要让位给
 *    数据层 —— 会话 override 指向别的模型 = 用户真在这个对话里点选过，压过记录。
 *    override 为空才是 auto（新会话、拨回 auto 后清空、IM 渠道、老数据都在这一条）。
 *    （这一步原本还"顺手把那条脏记录修正回 manual"，2026-10-09 删掉了，见之五。）
 *
 * ② **「用户曾经手选过吗」不能只问 app 级键**（hasEverPickedManually）。那枚键在
 *    用户机器上根本不存在（0929 之前写 auto 走 removeItem），一缺，所有依赖它的
 *    兜底就恒判 auto，那批「没有记录 / 记录被刷成 auto」的老会话再也回不到模型名。
 *    现在再补一条：整张会话表里只要有一处 'manual' 就算数 —— 表是用户手选的直接
 *    产物，比 app 级键结实。
 *
 *    ⚠️ 但它**只能用在"override 恰好等于 agent 默认"那一条**（之四收紧）：它是一个
 *    全局历史标记，回答不了"**这个**会话是不是手选"。放在别处就是"用户在任意一处
 *    手选过 → 传染给每一个会话"。
 *
 * ③ **「会话数据还没到位」不等于「没有记录」**（resolveManualModelModeBeforeSessionLoad）。
 *    记录存在 localStorage 里、同步可读，过渡期也该先问它；老实现直接拿 app 级
 *    预设猜，而新建会话、切换会话、发完首条消息恰好都落在这个窗口里 —— 表现出来
 *    就是"不管输入啥都走 auto"。**没有记录时按 auto**，不再回落到全局标记（之四）。
 *
 * 另有一条**顺序纪律在调用方**（CoworkPromptInput 里那两个依赖 sessionId 的
 * effect）：把记录从 temp- 搬到真 id 的那个必须排在"重算显示态"之前 —— 两条 effect
 * 在同一次 commit 内按定义顺序执行，而写 localStorage 不触发 React 重渲染，顺序
 * 反了，那个 auto 就永远停在界面上（2026-09-29 实测日志里两条只差 3ms）。
 *
 * ## 2026-09-29 之四：全局标记不能冒充"这个会话的意图"
 *
 * 报障（原话）：「我选了个 glm-5.1，结果之前的历史对话好几个都变成了 glm-5.1」，
 * 截图那条会话的消息标签是 `qwen3.6-flash`、底部胶囊却是 `glm-5.1`。
 *
 * ④ **两个病灶叠在一起**：
 *    1. **显示层取错了模型**。胶囊（CoworkPromptInput 的 effectiveSelectedModel）
 *       在会话上下文返回的是 `agentSelectedModel` —— agent 级的**全局选中模型**，
 *       不是这个对话自己的 override。所以"在任意一处换模型"会让所有手选态会话的
 *       胶囊一起跟着变。修：resolveEffectiveModel 接受 `sessionOverrideModel` 并
 *       优先返回它（解析不出来才回落 agent 默认）。
 *    2. **"就地钉住判定"把错误结论固化了**。CoworkPromptInput 的 effect 里
 *       `resolved` 为真就 pinSessionModelModeIfAbsent(sessionId, 'manual')，而
 *       resolved 在没有会话记录时会回落全局标记 —— 每打开一个历史对话都被钉成
 *       manual，且 **manual 记录洗不掉**（下面 `stored === 'manual'` 直接采信）。
 *       用户机器取证：`18:27:03 ~ 18:29:10` 每 2~5 秒写一条 `write <sid> → manual`，
 *       同一时刻 `[ModelModeSet]`（用户真点开关/选模型才打）一条都没有。
 *       修：pin 连同函数一起删除；改由 reconcileSessionModelMode 把「记录 manual、
 *       override 却是空的」脏记录清成 auto。
 *
 *    为什么 override 为空的会话非清不可：那种会话**没有任何"自己用过哪个模型"的
 *    证据**，manual 态下胶囊唯一能显示的就是 agent 当前的默认模型 —— 不清掉的话，
 *    判定链改得再对，界面上那几个历史对话还是跟着 agent 默认模型漂。
 *
 * ⑤ **判据来源必须与会话绑定**。收紧后的完整判定链（override 空 → auto；agent 默认
 *    未知 → auto；override ≠ agent 默认 → 手选；override == agent 默认 → 先看这个会话
 *    自己的记录，没记录才问全局标记）。全局标记只影响**显示**，不再写任何会话记录。
 *
 * ## 2026-10-09：主进程把「清空 override」读成「设成 agent 默认」
 *
 * 报障（用户原话）：「选择 auto 之后又自动切换回原来的模型，压根没办法切换 auto」。
 * 该用户狂点了 30+ 次开关，日志里每轮都是同一个循环（时间戳取自现场）：
 *
 *   [ModelModeSet] manual=false persist=false caller=restoreAutoModelMode
 *   switching session <sid> back to auto (clearing model override); was=<模型名>
 *   [ModelModeTrace] resolved=false … stored=auto override=(empty)      ← 界面变 auto
 *   [ModelModeTrace] resolved=true  … stored=auto override=<agent 默认>  ← 19ms 后跳回
 *
 * 两层病因，缺一不成案：
 *
 * ① **根因在主进程侧**（openclawRuntimeAdapter.ts 的 extractModelOverrideFromPatchResult）。
 *    引擎清空 override 的写法是把它置成 `undefined`，JSON 序列化时整个 key 消失，回包里
 *    "已清空"没有任何显式痕迹；主进程于是落到 `resolved` 分支 —— 那是清空后**重新解析出
 *    的有效模型**（即 agent 默认 / auto 基线），"清空"被写成了"把会话钉在 agent 默认上"。
 *    点一次钉一次，所以 override 恒等于 agent 默认。修：调用方传 `model: null`（明确要求
 *    清空）时直接返回 null，不再往下猜。
 *
 * ② **判定链在"override == agent 默认"这一档不看记录**（上面 ⑤ 的末一条）：override 被
 *    回弹后恰等于 agent 默认，判定回落到全局标记 hasEverPickedManually()（只置位、永不
 *    清除）→ 恒判手选 → 界面跳回模型名。用户刚写下的 'auto' 一次都没被读过。
 *    修：这一档先 `if (stored === 'auto') return false;`。
 *
 * 另外删掉了之三① 里"顺手把脏 auto 记录修正回 manual"那一步：它分不清"历史脏记录"与
 * "用户几百毫秒前刚拨的 auto、override 还没清干净"，把后者的意图反写成 manual 之后就再
 * 没有重算机会（manual 记录在链首直接被采信）。日志取证：用户 11:01:41.446 拨 auto 写下
 * 'auto'，11:01:41.996 同一会话的记录已经变成 'manual'，此后几十次点击全部判手选。
 *
 * 复现/验证判据：点开关后看 `[ModelModeTrace]` 是否出现"`override=(empty)` 紧跟着
 * `override=<非空>`"的回弹；修好后最后一轮应停在 `resolved=false`（override 保持空）。
 *
 * 排查用日志：`[ModelModeTrace]`（每次重算打全部判据）、`[ModelModeSet]`（显示态
 * 翻转 + 调用栈）、`[ModelModeStore]`（写入 / 迁移 / reconcile）。后两者必须走
 * log.fromRenderer 落盘，`console.debug` **不会被转发到主进程日志**（当天先踩了
 * 这个坑，白等一轮）。
 *
 * ## 2026-10-09 之二：手选模型要有自己的存档（auto 开关是单向门）
 *
 * 报障（用户原话）：「我默认是 auto 对吧？我手动选择了模型，对话了。为啥切换
 * 历史对话的时候展示的还是 auto？」日志里那条会话（b4650743）的完整时序：
 *
 *   16:33:01  handoff home → b4650743 (override=lobsterai-server/qwen3.6-flash)  ← 首页选模型发消息
 *   16:33:21  用户拨开 auto 开关 → restoreAutoModelMode 清空 override (was=…qwen3.6-flash)
 *   16:33:23  用户关掉 auto 开关 → handleToggleAutoModelMode 只写记录 manual
 *   16:33:33  reconcile b4650743: manual → auto (no override on the session)      ← 十秒后自己变回 auto
 *
 * 两层病因：
 *
 * ① **auto 开关是单向门**。打开 auto 那一侧（restoreAutoModelMode）会把 override
 *    清空、还会把 agent 默认模型恢复成 auto 基线；而关掉 auto 这一侧原先**只写
 *    记录、不碰数据层**。于是"手选的模型"这个事实一旦经过一次 auto 往返就彻底
 *    消失了 —— override 空了、agent 默认也换了，只剩"用户曾经关过 auto"这个
 *    记录，而它正落在 ② 的枪口上。
 *    修：新增 `SESSION_MANUAL_MODEL_KEY`（会话最近一次手选的模型），用户手选时
 *    写、打开 auto 清 override 前存档、关掉 auto 时读出来钉回 override。三处
 *    缺一不可（只写不存/只存不还，用户照样拿不回模型）。
 *
 * ② **reconcile 的判据被 ① 污染**。它把「记录 manual + override 空」一律当历史
 *    脏记录清掉，而 ① 造出的正是这个形状。它本身还要求"每个会话只清一次"，但
 *    那条守卫原先放在**组件内 ref** 里：切走一次（回首页发消息）组件重挂载、ref
 *    重置，切回来就清了第二次 —— 时间戳正好对得上（16:33:30 重挂载、16:33:33
 *    清）。修：守到模块级 Set（`reconciledSessionIds`，见 CoworkPromptInput），
 *    进程重启才重置。
 *
 * 复现/验证判据：首页选模型 → 发消息 → 在会话里拨开 auto 再关掉 → 切走切回。
 * 期望界面仍是模型名；日志里应看到 `anchoring session … to manual model …`，
 * 且**没有** `reconcile … manual → auto (no override on the session)`。
 *
 * ## 2026-10-26：数字员工自带的模型 = 这个新建上下文的模型（用户口径）
 *
 * ⚠️ **本节已被下面「之二」取代**：取值范围从"所有员工（含主 agent）"收窄成
 * "设过模型的非主 agent"。留着它是为了记住当时的判断依据与踩过的坑，**判定链以之二为准**。
 *
 * 报障（用户原话）：「数字员工设置了模型，结果对话的时候，选择该数字员工的时候，
 * 之前的模型变成了 auto」。他要的行为（AskUserQuestion 钉死）：**选中一个数字员工
 * = 按该员工配置的模型跑**，胶囊显示该模型名、提交时按手选透传（不走 auto 复杂度
 * 路由）；改的范围**只限"新建对话"上下文**（点员工名开新对话），已存在的会话维持
 * 原判定（override 为空 = auto），免得重现 09-29 之四那次「历史对话集体跟着 agent
 * 默认模型漂」。
 *
 * **为什么以前不是这样**：09-29 的口径是「新建对话一律 auto」，于是点员工 → 新对话
 * 永远是 Auto 字样。执行上 auto 的基线本来就是这个员工的模型，看着"没错"，但
 * ① 界面上看不出员工配了什么模型；② auto 档的复杂度路由会照常换档（简单消息降档、
 * 复杂升档），员工点名要的模型可能压根没被执行。
 *
 * **判据顺序（缺一不可）**：先看这个上下文自己的记录 —— 'manual' 采信、**'auto'
 * 也采信**（那是用户刚在这个新对话里拨开关写的，见下），都没有记录才按员工模型判。
 * 与 `resolveManualModelMode` 里"auto 记录让位给数据层"那条**刻意不同**：那条防的是
 * 用户机器上批量脏 auto 记录（09-29 之三），而 HOME 记录只会由用户拨开关或下面这次
 * 物化写下，且每次回首页/换员工都清；这里若让位，用户在新对话里刚拨的 auto 会被
 * 员工模型立刻顶回去，正是 2026-10-09「压根没办法切换 auto」那种报障的形状。
 *
 * **"没有记录"不等于"一直按员工模型"**：判定按员工模型，但记录只在**发消息那一刻**
 * 物化一次（CoworkView.handleStartSession），好让既有的 migrate 把它交给新会话 ——
 * 会话内判定走的是"override == agent 默认"那一档，没有记录就只剩全局标记兜底。
 * 物化写的是会话级记录，**绝不碰 app 级键**（`markUserPickedModelOnce`）：那是
 * "用户曾经手选过吗"的全局历史标记，员工模型不是用户手选，不能去污染它。
 *
 * **切员工要重置**：换员工 = 换上下文，`agentService.switchAgent` 会把 HOME 记录清掉，
 * 否则上一个员工（或上一个新对话）的手选/auto 意图会串到新员工身上。
 *
 * **模型解析不出来时按 auto**（员工模型被上游下架、未登录清单为空）：那时该由 auto
 * 的自愈去修基线，而不是把一个失效引用钉成手选（钉了就是发送前被"模型不可用"拦死）。
 *
 * ## 2026-10-26 之二：四条口径（用户原话逐条钉死，推翻上一版的"所有员工一律按 model 跑"）
 *
 * 上一版把**主 agent 也**锁成了手选，用户当场在界面上抓到「主 agent 新建对话显示
 * qwen3.6-flash、auto 开关是关的」。当天补的四条口径，按顺序就是判定链：
 *
 * ① **主 agent 的新建对话 = auto**（`isPrimaryAgent`）。主 agent 就是"默认助手"，
 *    它的 model 是 auto 的意图分类基线，不是用户的选择。
 * ② **已有对话**：用户手选过 → 回显他选的模型；auto → 回显 auto。**这条没改**，
 *    既有判定链（override ≠ agent 默认 → 手选）本来就是它，别再自作主张去动。
 * ③ **数字员工设了模型 → 点它进新对话就显示该模型**（并按它执行）。
 * ④ **数字员工没设模型 → auto**；此时**关掉 auto 要回显"最近一次手选的模型"**。
 *
 * ⚠️ ③④ 的「设过 / 没设过」判据**当天晚上又改过一次**（见下面「之三」）：
 * 曾用「`agents.model` 等于 auto 基线就算没设」，被真机证伪。**现行判据 = 字段非空且能解析**。
 *
 * 「最近一次手选的模型」是**跨对话**的 app 级存档（`RECENT_MANUAL_MODEL_KEY`）：
 * 关掉 auto 时，先看这个新建上下文自己的存档，没有才用它 —— 否则"关掉 auto 回显之前
 * 用的模型"这句话在没手选过的新上下文里等于没生效（只会显示 auto 基线那个名字）。
 *
 * ⚠️ 它**只由用户点模型写下**（`rememberRecentManualModel`），系统锚定（restoreAutoModelMode
 * 的存档）不算手选，别往里塞。
 *
 * ## 2026-10-26 之三：「设过模型」不认基线，只认"字段非空 + 能解析"（当晚真机证伪之二）
 *
 * 用户贴来两张截图质疑：「我当前不是数字员工么？我的模型默认是3.6qwen，为我开始对话，
 * 这块是auto？」—— 左边是数字员工设置页写着「默认模型 qwen3.6-flash」，右边是新对话
 * 胶囊写着 **Auto**。追问后他的口径：**一律显示它自己的模型**。
 *
 * **证伪过程**：从 `nextclaw.sqlite` 里挖出全量模型元数据（grep `"isDefaultText"`）——
 * 服务端下发的 31 个模型里**唯一** `isDefaultText=1` 的就是 `qwen3.6-flash`。而它同时
 * 又是给新建/预设员工**自动填**的默认模型（`AgentManager.createAgent` 的
 * `request.model?.trim() || defaultModel?.trim() || ''`）。两件事撞在一起：用户看到设置页
 * 明明白白写着这个模型，判定却说"等于基线 = 没设置过" → auto。界面自己跟自己打架。
 *
 * 之二的判据还有更根本的问题：它依赖 `resolveAutoBaselineModel` 的**降级链**（服务端
 * 没有 `isDefaultText` 标记时会退到"清单第一条"，见 0921 那次下架）。基线随清单漂，
 * 员工模型与它撞车/错开都变成不可预期的判据 —— 一条"内容相等"的规则，实际上在比两个
 * 会各自漂移的值。
 *
 * **现行判据（③④ 只剩两档）**：
 * - 非主 agent + `agents.model` 非空 + 能解析 → **手选**（显示该模型、按它执行）；
 * - 空 / 解析不出来 → auto（交给 auto 自愈链去修基线）。
 *
 * 好处是渲染层显示的值与**数字员工设置页显示的值恒等** —— 那正是用户反复在问的东西。
 * 代价（得知道）：所有配了模型的数字员工，其新对话都按手选走，**不再享受 auto 的复杂度
 * 升降档**；反过来说，以前那条"恰好等于平台默认就被降级成 auto"的路没有了。
 * 主 agent 不受影响（口径①仍短路成 auto）。
 *
 * ## 2026-10-26 之四：`agents.model` 改成「这个员工最后一次的档位」（用户口径）
 *
 * 之三 上线当场被用户否掉的不是判据，是它的**代价**：「所有配了模型的员工新对话都按
 * 手选走、不再走 auto 的复杂度升降档」。他给的方向是**让数据层跟着用户的操作走**
 * （原话：「如果她切换了模型，auto非auto要更新数字员工这块对应的模型，如果她设置的
 * 是auto，那么数字员工也要更新」，追问后钉死三点：任何入口都写 / auto 就是**清空
 * model** / 主 agent 不跟着更新）。
 *
 * - 用户在**任何地方**切模型（新建对话、已有会话、关掉 auto 钉回某个模型）→
 *   写回 `agents.model`；
 * - 用户拨到 **auto** → `agents.model` **清空**；
 * - **主 agent 一律不写**（口径①：它的 model 是 auto 的意图分类基线，写它 =
 *   2026-10-09 之三 那次「普通对话影响了我 auto 的意图分类」的报障原形状）。
 *
 * 于是 `agents.model` 的语义从"这个员工配的模型"变成"**这个员工最后一次的档位**"：
 * **空 = 跟随 auto**，非空且能解析 = 手选。之三那条判据一个字都不用改，代价却没了
 * —— auto 与手选两态都能表达，用户拨成 auto 之后这个员工的新对话就真走复杂度升降档。
 *
 * 配套（缺一条这套就自相矛盾，全部同一轮落地）：
 * - `AgentManager.createAgent` 不再 `|| defaultModel` 自动填平台默认模型：新员工
 *   model 为空 = auto。这正是之三那个「设置页写着模型、对话却显示 auto」的病根 ——
 *   自动填的值与用户显式设置的值在数据层同形。
 * - `coworkStore.backfillEmptyAgentModels` 连同 main.ts 里的启动调用**已删除**：
 *   它每次启动把所有空 model 回填成平台默认，用户拨一次 auto、重启一轮就白拨。
 * - `CoworkPromptInput.restoreAutoModelMode` 的 ② 分支（把 agent 默认拉回服务端
 *   基线）**只对主 agent 生效**，否则非主 agent 一拨 auto 就被"恢复基线"改回手选。
 * - `migrateAgentModelRefs` 的悬空 ref 纠正按主 / 非主分流：主 agent 回落平台默认，
 *   非主 agent **清空**（把下架的引用悄悄换成平台默认 = 伪造一次用户选择）。
 * - 数字员工设置页的模型栏不再对非主 agent 兜底成全局默认模型：空就显示 Auto。
 *
 * ⚠️ 与 2026-10-09 之三 的关系：那一刀（首页手选不落库）现在**只对主 agent 有效**，
 * 而且是被 `persistAgentModelChoice` 内部短路实现的，不是靠调用点自觉。非主 agent
 * 的 model 没有"auto 基线"那层含义，它就是这个员工自己的档位，写它正是用户要的。
 *
 * 相关：`docs/2026-10-26-数字员工模型在新建对话显示成auto-根因与修法.md`。
 */
export type ModelModePreference = 'auto' | 'manual';

/**
 * app 级：**只**用于「老会话没有自己的记录、override 又恰好等于 agent 默认」那种
 * 预填态的兜底判定（见 resolveManualModelMode 最后一条）。不再当「新建对话的预设」，
 * 见文件头 09-29 段。沿用旧键：'1' = 用户曾手选过，而且**只会被写下、不会被删掉**
 * （见 markUserPickedModelOnce）。
 */
const APP_PREFERENCE_KEY = 'cowork.manualModelMode';
/** 会话级：sessionId → 模式，一张表存全部会话，便于迁移与将来清理。 */
const SESSION_PREFERENCE_KEY = 'cowork.manualModelMode.bySession';
/**
 * 会话级：某个对话**最近一次手选的模型**（sessionId → openclaw model ref）。
 *
 * 为什么不拿 `cowork_sessions.model_override` 兼任：那是引擎语义的字段，用户一
 * 打开 auto 开关就被 restoreAutoModelMode 清空（引擎侧 auto 本来就该是空的），
 * 而且清完**不可逆** —— 同一个动作还会把 agent 默认模型恢复成 auto 基线。用户
 * 随后关掉 auto 想回到手动，手里已经没有任何"我刚才选的是哪个模型"的锚点：
 * override 空了、agent 默认也被换走了，胶囊只剩 auto 基线那个名字可显示。
 *
 * 2026-10-09 用户实测原话：「我默认是 auto 对吧？我手动选择了模型，对话了。为啥
 * 切换历史对话的时候展示的还是 auto？」——日志里那条会话（b4650743）正是走完
 * "拨开 auto（override 被清）→ 关掉 auto（只写记录）"，10 秒后 reconcile 又把
 * 那份 manual 记录当脏数据清成了 auto。
 *
 * 只在**用户表意**时写（手选、打开 auto 前存档），系统自愈一概不碰；会话删除时
 * 与模式记录一起清。
 */
const SESSION_MANUAL_MODEL_KEY = 'cowork.manualModel.bySession';
/**
 * **app 级**：用户**最近一次手选的模型**（单个 openclaw model ref，跨对话）。
 *
 * 2026-10-26 之二第 ④ 条：数字员工没有 model（或引用已失效）时这个新对话是 auto，
 * 用户**关掉 auto** 要回显"我最近一次手选的模型"。没有这枚键的话，关掉 auto 只能显示
 * auto 基线那个名字（这个上下文自己的存档是空的），用户的原话就落不了地。
 *
 * 与会话级那份 `SESSION_MANUAL_MODEL_KEY` 的分工：那份回答"**这个对话**上次选的是
 * 什么"（会话内关掉 auto 时钉回去用，见 restoreManualModelAnchor）；这份回答
 * "**我**最近一次选的是什么"（新对话/没有自己存档的上下文用）。
 *
 * ⚠️ 只由**用户点模型**写下（`rememberRecentManualModel`）：`restoreAutoModelMode`
 * 打开 auto 前那次"存档"是系统锚定，不算用户这一次的选择，别往这里塞。
 */
const RECENT_MANUAL_MODEL_KEY = 'cowork.manualModel.recent';
/**
 * 首页 / 新建对话上下文（还没有 sessionId）在这张表里的 id。刻意与草稿的
 * `draftKey`（CoworkPromptInput 的 `sessionId || '__home__'`）用同一字面量：
 * 两者的"上下文"定义本来就该是同一个。
 */
export const HOME_CONTEXT_KEY = '__home__';

function readAppPreference(): ModelModePreference {
  try {
    return window.localStorage.getItem(APP_PREFERENCE_KEY) === '1' ? 'manual' : 'auto';
  } catch {
    // localStorage 不可用（隐私模式等）时按 auto 处理，与 UI 的既有降级一致。
    return 'auto';
  }
}

/**
 * 记下「用户手选过模型」这个全局事实：**只置位，没有反向操作**。
 *
 * 原先是 `writeAppPreference(mode)`，写 auto 用 removeItem —— 于是"用户选了 auto"
 * 与"从来没选过"在数据层不可区分，**任何一次「在某个对话里拨回 auto」都会把它抹掉**，
 * 那批「没有会话记录 + override == agent 默认」的老会话随即整片翻成 auto，而拨开关
 * 的人本意只是这一个对话改回 auto（0928 病灶的另一半，见文件头）。
 *
 * 现在退化为单调的历史标记：它回答的是"用户曾经手选过吗"，这个事实不会因为后来
 * 选了 auto 而变成"没选过"。会话级记录（写 sessionId 或 HOME_CONTEXT_KEY）优先级
 * 更高，随时盖得住它，所以不清除不会让用户「回不去 auto」。
 */
function markUserPickedModelOnce(): void {
  try {
    window.localStorage.setItem(APP_PREFERENCE_KEY, '1');
  } catch {
    // localStorage 不可用（隐私模式等）：退化为内存态由调用方的 useState 承担。
  }
}

/**
 * 「用户曾经手选过模型吗」——历史问题，不针对某个会话。
 *
 * app 级键是第一顺位；但它**可能不存在**：0929 之前写 auto 走的是 removeItem，
 * 线上用户机器实测（2026-09-29 取证：`AppData\Roaming\NextWorkDev\Local Storage`
 * 里只有 `...bySession`，没有 `cowork.manualModelMode`）。键一缺，所有依赖它的
 * 兜底就恒判 auto，那批「没有会话记录 / 记录被刷成 auto」的老会话再也回不到
 * 模型名。所以再补一条：**整张会话表里只要有一处 'manual'，就说明用户手选过**。
 * 会话表是用户手选的直接产物，比 app 级键更结实。
 *
 * ⚠️ 它回答的是"**用户**曾经手选过吗"，回答不了"**这个会话**是不是手选"
 * （2026-09-29 之四）。所以只允许用在"override 恰好等于 agent 默认、数据层完全
 * 同形"那一条兜底上（resolveManualModelMode 末尾、isManualModelSelectionForSession
 * 末尾）；放进 `!override` 或"会话数据没到位"那两条里，就会让"用户在任意一处手选
 * 过一次"传染给每一个打开的历史对话 —— 那正是本次报障的机制。
 */
export function hasEverPickedManually(): boolean {
  if (readAppPreference() === 'manual') return true;
  return Object.values(readSessionPreferenceMap()).includes('manual');
}

/**
 * 这个文件的写入/迁移留痕。
 *
 * ⚠️ 必须走 `log.fromRenderer` 落盘：`console.debug` **不会被转发到主进程日志**
 * （2026-09-29 实测踩过 —— 加了三条 console.debug，日志里一条都没有，排查时白跑
 * 一轮）。没有 bridge 时降级到 console，至少 dev 控制台看得到。
 */
function logModeStore(message: string): void {
  try {
    const fromRenderer = window.electron?.log?.fromRenderer;
    if (fromRenderer) {
      void fromRenderer('debug', 'ModelModeStore', message);
      return;
    }
  } catch {
    // 落到下面的 console。
  }
  console.debug(`[ModelModeStore] ${message}`);
}

function readSessionPreferenceMap(): Record<string, ModelModePreference> {
  try {
    const raw = window.localStorage.getItem(SESSION_PREFERENCE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, ModelModePreference> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key && (value === 'auto' || value === 'manual')) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeSessionPreferenceMap(map: Record<string, ModelModePreference>): void {
  try {
    window.localStorage.setItem(SESSION_PREFERENCE_KEY, JSON.stringify(map));
  } catch {
    // 同上。
  }
}

/** 读某个会话自己的模式；没记录过返回 null（≠ 'auto'，两者语义不同）。 */
export function readSessionModelMode(sessionId?: string | null): ModelModePreference | null {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return null;
  return readSessionPreferenceMap()[sid] ?? null;
}

/** 写下某个会话自己的模式（用户在该对话里拨过开关）。 */
export function writeSessionModelMode(sessionId: string, mode: ModelModePreference): void {
  const sid = sessionId.trim();
  if (!sid) return;
  const map = readSessionPreferenceMap();
  if (map[sid] === mode) return;
  logModeStore(`write ${sid} → ${mode}`);
  map[sid] = mode;
  writeSessionPreferenceMap(map);
}

/**
 * 把模式记录从一枚 id 搬到另一枚（搬完删掉旧的）。两个用途：temp- 会话拿到真实 id
 * 后搬过去，免得模式在首条消息后"重置"；新建对话发第一条消息时把 HOME_CONTEXT_KEY
 * 上的记录搬给新会话，让「首页手选 → 发消息」延续手选意图（见文件头 09-29 段）。
 */
export function migrateSessionModelMode(fromSessionId?: string | null, toSessionId?: string | null): void {
  const from = fromSessionId?.trim() ?? '';
  const to = toSessionId?.trim() ?? '';
  if (!from || !to || from === to) return;
  // 手选模型的存档跟着模式记录一起搬：temp- 会话转正、首页上下文移交新会话时，
  // 只要模式搬过去了而模型没搬，用户一拨 auto 开关就再也拿不回自己选的那个
  //（见 SESSION_MANUAL_MODEL_KEY 注释）。
  const manualMap = readSessionManualModelMap();
  const manualModel = manualMap[from];
  if (manualModel) {
    logModeStore(`migrate ${from} → ${to} (manual model ${manualModel})`);
    delete manualMap[from];
    manualMap[to] = manualModel;
    writeSessionManualModelMap(manualMap);
  }
  const map = readSessionPreferenceMap();
  const mode = map[from];
  if (!mode) {
    logModeStore(`migrate ${from} → ${to} skipped (no record on ${from})`);
    return;
  }
  logModeStore(`migrate ${from} → ${to} (${mode})`);
  delete map[from];
  map[to] = mode;
  writeSessionPreferenceMap(map);
}

/** 会话被删掉时清掉记录，避免这张表随会话历史无限长大。 */
export function forgetSessionModelMode(sessionId?: string | null): void {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return;
  const map = readSessionPreferenceMap();
  if (sid in map) {
    // 留痕：这条原先不打日志，于是"首页记录是什么时候被清的"在日志里完全看不见，
    // 排查「点新建对话回空白页、胶囊还显示上一个模型」时缺的就是这一环
    // （2026-10-10 用户报障，先取证后改）。
    logModeStore(`forget ${sid} mode=${map[sid]}`);
    delete map[sid];
    writeSessionPreferenceMap(map);
  }
  // 手选模型的存档跟着会话一起消失，两枚键的口径必须一致。
  const manualMap = readSessionManualModelMap();
  if (sid in manualMap) {
    logModeStore(`forget ${sid} manual model=${manualMap[sid]}`);
    delete manualMap[sid];
    writeSessionManualModelMap(manualMap);
  }
}

function readSessionManualModelMap(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(SESSION_MANUAL_MODEL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key && typeof value === 'string' && value.trim()) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeSessionManualModelMap(map: Record<string, string>): void {
  try {
    window.localStorage.setItem(SESSION_MANUAL_MODEL_KEY, JSON.stringify(map));
  } catch {
    // 与模式记录同一降级口径：localStorage 不可用时退化成内存态。
  }
}

/** 读某个会话最近一次手选的模型；没记过返回 null。 */
export function readSessionManualModel(sessionId?: string | null): string | null {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return null;
  return readSessionManualModelMap()[sid] ?? null;
}

/**
 * 记下某个会话最近一次手选的模型。**只由用户表意触发**：在下拉里点模型，或在
 * 打开 auto 清掉 override 之前把旧值存档（否则那一笔就被 auto 开关吃掉了）。
 */
export function rememberSessionManualModel(
  sessionId?: string | null,
  modelRef?: string | null,
): void {
  const sid = sessionId?.trim() ?? '';
  const ref = modelRef?.trim() ?? '';
  if (!sid || !ref) return;
  const map = readSessionManualModelMap();
  if (map[sid] === ref) return;
  logModeStore(`remember ${sid} manual model → ${ref}`);
  map[sid] = ref;
  writeSessionManualModelMap(map);
}

/**
 * 读「用户最近一次手选的模型」（跨对话的 app 级存档）；没记过返回 null。
 *
 * 只服务 2026-10-26 之二第 ④ 条：数字员工没设置模型时新对话是 auto，用户关掉 auto
 * 要回显"我最近一次手选的模型"。它与 `readSessionManualModel(HOME_CONTEXT_KEY)` 的
 * 分工见常量注释。
 */
export function readRecentManualModel(): string | null {
  try {
    const raw = window.localStorage.getItem(RECENT_MANUAL_MODEL_KEY);
    const ref = raw?.trim() ?? '';
    return ref || null;
  } catch {
    return null;
  }
}

/**
 * 记下「用户最近一次手选的模型」。**只由用户在下拉里点模型触发**。
 *
 * ⚠️ 别在系统路径上调它：`restoreAutoModelMode` 拨开 auto 前对 override 的那次存档是
 * 系统锚定（用户那一下的意图是"这个对话改回 auto"），写进来会让用户下次关掉 auto 时
 * 回显一个他根本没选过的模型。详见常量注释。
 */
export function rememberRecentManualModel(modelRef?: string | null): void {
  const ref = modelRef?.trim() ?? '';
  if (!ref) return;
  try {
    if (window.localStorage.getItem(RECENT_MANUAL_MODEL_KEY) === ref) return;
    logModeStore(`remember recent manual model → ${ref}`);
    window.localStorage.setItem(RECENT_MANUAL_MODEL_KEY, ref);
  } catch {
    // 与其它存档同一降级口径：localStorage 不可用时退化成内存态。
  }
}

/**
 * 「新建对话」上下文的判定输入（2026-10-26 之二）。
 *
 * 三个调用点（CoworkPromptInput 的显示态、CoworkView 的建会话、cowork.ts 的提交侧）
 * 必须喂同一份值 —— 组装建议走 `agentModelSelection.buildHomeModelContext`，别各写一套。
 */
export type HomeModelContextOptions = {
  /** 当前 agent 是不是主 agent（main / isDefault）：主 agent 的新建对话一律 auto。 */
  isPrimaryAgent?: boolean;
  /** 当前 agent 配置的模型引用（`agents.model`）。 */
  agentModel?: string | null;
  /** 模型引用能不能解析成当前清单里的模型。 */
  isModelResolvable?: (ref: string) => boolean;
};

/**
 * 「新建对话」上下文（首页 / 侧边栏点数字员工）是不是手选（= auto 开关关着）。
 *
 * 判定顺序见文件头 2026-10-26 之二，四条口径逐条对应：
 * ① 这个上下文自己的记录优先（'manual' 与 'auto' **都采信** —— 后者是用户刚在这里
 *    拨的开关，不能像会话那套那样"让位给数据层"，否则开关会被员工模型顶回去）；
 * ② 没有记录时，**主 agent 一律 auto**（`isPrimaryAgent`）；
 * ③ 非主 agent 且它的 `agents.model` **非空、且能解析出来** → 手选（胶囊显示该模型、
 *    提交按手选透传）；
 * ④ 没有 model（空）/ 解析不出来（上游下架、清单还没拉回来）→ auto。
 *
 * ⚠️ 判据曾经是"`agents.model` 等于 auto 基线就算没设置过"，**2026-10-26 晚真机证伪**：
 * 服务端清单里恰好只有 `qwen3.6-flash` 一个模型带 `isDefaultText=1`（= auto 基线），
 * 而它同时又是给新员工**自动填**的默认模型，于是用户在数字员工设置页看到
 * 「默认模型 qwen3.6-flash」、进新对话却是 auto —— 界面自己跟自己打架。而且那条判据
 * 还依赖客户端的基线降级链（服务端没标记时会退到"清单第一条"），员工模型与它撞车或
 * 错开都不可预期。现在只认"字段有没有 + 能不能解析"，与员工设置页显示的值**恒等**。
 *
 * ⚠️ 这里**不需要**判"用户是不是显式设过"：`agents.model` 的语义已经改成"这个员工
 * 最后一次的档位"（**空 = auto**），由写回侧维护 —— 见文件头 2026-10-26 之四 与
 * `CoworkPromptInput` 的 `persistAgentModelChoice` / `clearAgentModelChoice`。
 */
export function resolveHomeContextManualMode(options: HomeModelContextOptions = {}): boolean {
  const stored = readSessionModelMode(HOME_CONTEXT_KEY);
  if (stored === 'manual') return true;
  if (stored === 'auto') return false;
  // ② 主 agent 的新建对话就是 auto —— 它的 model 是 auto 的意图分类基线，不是用户的选择。
  if (options.isPrimaryAgent) return false;
  const ref = options.agentModel?.trim() ?? '';
  // ④ 压根没有 model：没有可执行的模型，只能 auto。
  if (!ref) return false;
  // ④ 模型解析不出来（下架 / 清单为空）时按 auto，交给 auto 的自愈链去修基线。
  if (options.isModelResolvable && !options.isModelResolvable(ref)) return false;
  // ③ 员工的 model 就是这个新对话的模型（设置页显示什么，这里就显示什么、就跑什么）。
  return true;
}

/**
 * 用户在当前上下文是不是「手选模式」（= auto 开关关着）。
 *
 * @param sessionId            当前会话；空 = 新建任务/首页上下文。
 * @param sessionModelOverride 会话自身的模型 override（数据层事实）。
 * @param agentDefaultModel    当前 agent 的默认模型（会话分支判"override 是否偏离
 *                             agent 默认"用）。
 * @param isSameModelRef       比较两个模型引用是否同一个模型（调用方带模型列表时
 *                             能比字符串更宽容，缺省退化为字符串比较）。
 * @param homeContext          没有 sessionId 时喂给 `resolveHomeContextManualMode`
 *                             的那份输入（主 agent / 员工模型 / 可解析性…）。
 */
export function resolveManualModelMode(options: {
  sessionId?: string | null;
  sessionModelOverride?: string | null;
  agentDefaultModel?: string | null;
  isSameModelRef?: (a: string, b: string) => boolean;
  homeContext?: HomeModelContextOptions;
}): boolean {
  const sid = options.sessionId?.trim() ?? '';
  // 新建对话（首页大输入框，还没有会话）：四条口径见 resolveHomeContextManualMode
  // 与文件头 2026-10-26 之二。用户在**别处**（别的会话）手选过什么，仍然不漏进这里。
  if (!sid) return resolveHomeContextManualMode(options.homeContext ?? {});

  const stored = readSessionModelMode(sid);
  // 记录说手选 = 用户意图，直接采信。脏记录（被 pin 自动钉出来、override 却是空的）
  // 由调用方的 reconcileSessionModelMode 在重算之前清掉，所以走到这里还留着 manual
  // 的，就是真手选（或手选后 override 尚在）—— 这里不能自己再判一次 override，
  // 否则"手选后 patch 落库前的窗口"会被判成 auto。
  if (stored === 'manual') return true;
  // 记录说 auto 时**不能直接采信**：这张表里可能躺着把老会话整片刷成 auto 的
  // 脏记录（2026-09-29 用户机器取证：连续二十多条 auto，且 app 级键根本不存在）。
  // 「记录优先于数据层事实」这条老规矩碰上脏数据，就会把用户的手选静默吃掉 ——
  // 症状正是用户报的「之前选的是非 auto，重新打开变成 Auto」。往下走数据层判定。

  const override = options.sessionModelOverride?.trim() ?? '';
  if (!override) {
    // 没有 override：数据层就是 auto。老数据、IM 渠道是这条，新建会话
    // （09-29 起不再预填 override）也是这条；用户拨回 auto 后 override 已被
    // 清空同样落这里 —— 与记录里的 'auto' 一致，采信。
    //
    // ⚠️ 这里**绝不**回落到"曾经手选过"（2026-09-29 之四，见文件头）：override
    // 空 = 这个对话数据层没有任何模型证据，拿全局标记兜它就等于让"用户在别处手选
    // 过一次"传染给每一个打开的历史对话 —— 表现是它们的胶囊集体显示 agent 当前的
    // 默认模型（因为它没有自己的模型可显示），而且下面那条 pin 会把结论固化成
    // 洗不掉的 manual 记录。用户报障："我选了个 glm-5.1，结果之前的历史对话好几个
    // 都变成了 glm-5.1"。
    return false;
  }
  const agentDefault = options.agentDefaultModel?.trim() ?? '';
  if (!agentDefault) {
    // agent 默认模型还没加载出来：此时"override ≠ agent 默认"恒成立，拿它判手选
    // 会把 auto 会话误钉成手选。直接按 auto，等数据到位后 effect 会重算。
    return false;
  }
  const sameAsAgentDefault = options.isSameModelRef
    ? options.isSameModelRef(override, agentDefault)
    : override === agentDefault;
  // override 指向别的模型 = 用户真在这个对话里点选过（引擎侧 isSessionModelUserPicked
  // 同规则）。这是硬事实，**压过记录里的 auto**。
  //
  // ⚠️ 这里原先还顺手 `writeSessionModelMode(sid, 'manual')`（"把那条脏 auto 记录修正
  // 回 manual，让判定不必每次都依赖 override"），**2026-10-09 连同修正一起删掉**：那条
  // 修正分不清"历史脏记录"与"用户几百毫秒前刚拨的 auto、override 还没清干净"——后者是
  // 用户此刻的意图，被反写成 manual 之后就再没有重算的机会（manual 记录在链首直接被
  // 采信）。现场日志：用户 11:01:41.446 拨 auto（写入 'auto'），11:01:41.996 同一会话的
  // 记录已经变成 'manual'，此后几十次点击全部判手选。判定本来就能从 override 这个事实
  // 自己得出 manual，不需要写记录 —— 固化手选的收益抵不上吃掉用户意图的代价。
  if (!sameAsAgentDefault) return true;
  // override 恰好等于 agent 默认 = 数据层完全同形（历史遗留的预填态，或"手选时把 agent
  // 默认一起改写"留下的形状），"用户手选过"与"新建时预填"在这里分不出来。
  //
  // 但**用户在这个上下文明确表过态就听它**：记录同步写下、指的就是这个会话，比"用户曾经
  // 在别处手选过吗"这个全局、单调、不可逆的历史标记更接近事实。这一档原先不看记录、直接
  // 回落 hasEverPickedManually()，等于让全局标记冒充"这个会话的意图"——文件头 09-29 之四
  // 定的原则在这里漏了一处。2026-10-09 报障（切不到 auto）的另一半正是它：主进程把清空
  // override 读成了"设成 agent 默认"，override 于是恒等于 agent 默认，判定每次都回落到
  // appPicked=true → 判手选 → 界面跳回模型名。
  if (stored === 'auto') return false;
  return hasEverPickedManually();
}

/**
 * 清掉「override 为空的 manual 记录」这类脏记录 —— 判定链收紧后的收尾（2026-09-29 之四）。
 *
 * 记录说 manual 但数据层 override 是空的，只可能出在两种历史形状上：
 * ① 被 pinSessionModelModeIfAbsent 自动钉出来的（它当年把"全局曾经手选过"当成
 *    "这个会话是手选"，见文件头）—— 用户机器实测：18:27:03~18:29:10 每 2~5 秒
 *    一个会话被写成 manual，同一时刻用户操作日志 `[ModelModeSet]` 一条都没有；
 * ② 用户手选过、但 patch 落库失败且 override 被回滚成空的。
 * 两种形状在数据层不可区分，统一按 auto 处理：没有 override 就没有"这个对话用过
 * 哪个模型"的证据，显示 Auto 是诚实的（那一轮的模型本来就由 auto 路由决定），
 * 而 ① 是这次报障的主因 —— 不清掉的话判定链改得再对，界面上那几个历史对话
 * 还是显示 agent 当前的默认模型。
 *
 * 只写 'auto'（覆盖那条 manual），不动 override：override 由引擎/主进程管。
 */
export function reconcileSessionModelMode(
  sessionId?: string | null,
  sessionModelOverride?: string | null,
): void {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return;
  if (readSessionModelMode(sid) !== 'manual') return;
  if ((sessionModelOverride?.trim() ?? '')) return;
  // 2026-11-16：手选存档在场 = 不是脏数据。真实病灶形状是「首页手选模型 → 发消息」
  // 的 temp- 会话窗口：override 要等 startSession 之后的 patchSession 才写进真会话，
  // temp 名下永远只有 SESSION_MANUAL_MODEL_KEY 存档、没有 override —— 原判据把它当
  // 脏记录清成 auto，用户的手选意图在提交前就被抹掉（实测：选 xjyh-ds-flash 发
  // 「你好」，主进程按 auto 跑 agent 默认 deepseek，日志
  // `reconcile temp-…: manual → auto (no override on the session)`）。真脏记录
  // （09-28 那批 pin 出来的历史会话）没有手选存档，照样清。
  if (readSessionManualModel(sid)) return;
  logModeStore(`reconcile ${sid}: manual → auto (no override on the session)`);
  writeSessionModelMode(sid, 'auto');
}

/**
 * ⚠️ 已删除 `pinSessionModelModeIfAbsent`（2026-09-29 之四）。
 *
 * 它的职责是"老会话没有自己的记录时，把那一次判定就地固化下来"。问题出在**判据**
 * 上：调用方传的是"当前显示态 resolved"，而 resolved 在没有会话记录时会回落全局
 * 标记（"用户曾经在别处手选过"），于是**每打开一个历史对话都会被钉成 manual**，
 * 且记录一旦是 manual 就再也回不去（resolveManualModelMode 直接采信）。用户机器
 * 取证：18:27:03~18:29:10 每 2~5 秒写一条 manual、同一时刻用户操作日志一条没有。
 *
 * 它想挡的两件事，现在各有正解，不需要它：
 * - 「手选态别被别处拨开关影响」→ 用户真手选会写 override，数据层判定（override
 *   ≠ agent 默认）本身就是持久的，不依赖记录；
 * - 「手选会话显示自己的模型名」→ 显示层直接读会话自己的 override（见
 *   agentModelSelection.resolveEffectiveModel 的 sessionOverrideModel），
 *   不需要先钉一个 manual 才能显示。
 * 死代码留着就会被人再拿去用，所以连函数一起删。历史脏记录由
 * reconcileSessionModelMode 负责清。
 */

/**
 * 写模式偏好：有会话写该会话的记录，没有会话（新建任务/首页）写 HOME_CONTEXT_KEY
 * 的记录。
 *
 * app 级键只在手选时置位（拨回 auto 不动它）：它**不再**代表「下一个新建对话继承
 * 什么模式」（那是 09-29 之前的语义，也是"新建对话都是非 auto"的病根），也不再被
 * 清除 —— 现在只服务老会话预填态的兜底判定，见文件头。
 */
export function applyModelModePreference(sessionId: string | undefined | null, manual: boolean): void {
  const mode: ModelModePreference = manual ? 'manual' : 'auto';
  // 用户意图的落笔点：一条 log 看清"谁、在哪个上下文、写了什么"。
  logModeStore(`apply sessionId=${sessionId || '(home)'} → ${mode}`);
  // 只在手选时碰 app 级键：它记的是"用户曾经手选过"这个**全局事实**，只置位、不清除。
  // 拨回 auto 是**当前这个上下文**的意图，由下面的会话记录承担 —— 若在这里把它抹掉，
  // 那批「没有会话记录 + override == agent 默认」的老会话会跟着整片翻成 auto（0928
  // 病灶的另一半），而拨开关的人本意只是这一个对话改回 auto（见 markUserPickedModelOnce）。
  if (manual) markUserPickedModelOnce();
  const sid = sessionId?.trim() ?? '';
  // 没有 sessionId = 首页/新建对话上下文：记在 HOME_CONTEXT_KEY 上。只写这里而不是
  // 只写 app 级，是为了让这次手选只对**这一个**新建上下文有效，不漏给每一个新对话。
  writeSessionModelMode(sid || HOME_CONTEXT_KEY, mode);
}

/**
 * 「已有会话，但会话数据还没挂到本地」时的过渡猜法。
 *
 * 此时 override 读不到，`resolveManualModelMode` 会判成 auto —— 一个手选过的老会话
 * 打开瞬间就会先显示 Auto 再跳回模型名。
 *
 * **先查会话自己的记录**：记录存在 localStorage 里、同步可读，根本不需要等会话
 * 数据；有记录就以它为准（这也是唯一权威）。2026-09-29 用户实测的「打开对话变
 * Auto、发完消息也变 Auto」就是这里漏了这一步：老实现直接拿 app 级预设猜，而那枚
 * 键在用户机器上根本不存在（取证见 hasEverPickedManually），于是**只要赶上"会话
 * 数据还没到位"的窗口就一律显示 Auto**，而新建会话、切换会话、发完首条消息都恰好
 * 落在这个窗口里。
 *
 * 没有记录才退回历史标记 —— 那时确实只剩"用户曾经手选过吗"这个模糊信号。
 *
 * ⚠️ 只在 sessionId **非空**时用它（某个会话正在加载）。新建对话上下文直接按
 * HOME_CONTEXT_KEY 判 —— 拿历史标记去兜新建对话，正是「上次手选过就漏给每一个
 * 新对话」的老毛病。
 */
export function resolveManualModelModeBeforeSessionLoad(sessionId?: string | null): boolean {
  const stored = readSessionModelMode(sessionId);
  if (stored) return stored === 'manual';
  // 没有记录就是 auto —— **不回落到"曾经手选过"**（2026-09-29 之四）。那枚全局标记
  // 在这个窗口里的唯一效果，是让每一个刚打开的历史对话先显示模型名（= agent 当前
  // 默认模型）再等数据到位后跳回 Auto，而且下面那条 pin 会把这个错误结论就地固化。
  return false;
}

/**
 * 提交时带给主进程的 `manualModelSelection`（手选态下主进程不做 auto failover /
 * 复杂度路由换模型）。会话有记录按记录；没有记录时看数据层事实：
 * - `sessionModelOverride` 是**空串** = 数据层就是 auto（新建会话即此态，09-29 起
 *   不再预填 override）→ false。这里**绝不能**拿 app 级预设兜底，否则"上次在别处
 *   手选过"会让每个新对话的首条消息都被当成手选，复杂度路由整个失效。
 * - `sessionModelOverride` 是 **undefined** = 调用方压根拿不到这个会话（不认识这个
 *   id），override 未知 → 保持旧行为回落 app 级预设，别把一个看不清的手选会话误降。
 * - override 非空（老会话的预填态）→ 也回落 app 级预设，与旧行为一致。
 *
 * 没有 sessionId（新建对话上下文）时按 `resolveHomeContextManualMode` 判 —— 必须
 * 与显示态同源，否则会出现"胶囊显示模型名、提交却告诉主进程这是 auto"（模型被
 * 复杂度路由换掉），或反过来的"显示 auto、提交却是手选"。`homeContext` 就是喂给
 * 那条判定的那份输入，建议走 `agentModelSelection.buildHomeModelContext` 组装（三个
 * 调用点同一份值）。
 */
export function isManualModelSelectionForSession(
  sessionId?: string | null,
  sessionModelOverride?: string | null,
  homeContext?: HomeModelContextOptions,
): boolean {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return resolveHomeContextManualMode(homeContext ?? {});
  const stored = readSessionModelMode(sid);
  if (stored === 'manual') return true;
  // stored === 'auto' 同样不直接采信（可能是脏记录，理由见 resolveManualModelMode），
  // 与显示态保持同一口径：能显示模型名，透传就得告诉主进程这是手选。
  if (sessionModelOverride !== undefined && !(sessionModelOverride?.trim() ?? '')) return false;
  // override 为空已经在上一条返回；走到这里的 override 要么非空要么未知，与显示态
  // `resolveManualModelMode` 末尾那条回落同一个口径（只有这条保留全局标记）。
  return hasEverPickedManually();
}