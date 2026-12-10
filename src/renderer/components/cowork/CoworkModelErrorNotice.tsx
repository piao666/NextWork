import { ChevronDownIcon, ChevronUpIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { sanitizeCoworkErrorBrandText } from '../../../shared/cowork/errorDetail';
import { i18nService } from '../../services/i18n';
import { MessageCopyButton } from './MessageActionButton';

/**
 * 输入框上方的错误条：公共组件。
 *
 * 模型报错、任务超时这类「这一轮挂了」的错误都由它呈现，状态完全由调用方喂
 * 进来（title / detailLine / detailText / onRetry），组件自己不读会话数据 ——
 * 这样以后接别的错误来源（goal 超时、引擎断连）只要多写一个派生函数即可。
 *
 * 版式：标题一行；「技术详情」入口跟在一行技术摘要（副标题）右边同一行 ——
 * 没有副标题时它才落到标题那一行。
 *
 * 只有一种形态：**永远带「重试」**（2026-12-08 用户拍板，见下方 onRetry 的注释）。
 * 早先的「不带重试（纯告知，如模型切换失败）」已取消 —— 那个形态正是按钮能被悄悄
 * 摘掉的口子。
 *
 * 曾经还有第三种：输出长度上限（stopReason=length）把按钮换成「继续 / 新建对话」
 *（2026-10-10 白天）。当天即被用户收回 —— 它的两种形态都改走输入框槽位的提问卡片
 *（复用 CoworkQuestionWizard，题意拼装见 outputLimitPrompt.ts），理由是「我们不属于
 * 报错，是上下文交互提醒」。所以这里只剩「重试」，别再把它加回来。
 *
 * 2026-10-19 再补一句：那张卡片上的 `replyTruncated`（「这次回复还没写完」）连卡片也不出
 * 了，改由 CoworkSessionDetail **自动重发上一条用户消息**（就是这里那个「重试」的动作），
 * 跑满三次还撞才由这儿接手（用户原话：「为什么要展示这块的选择？默认走重试，不要走新建
 * 对话」「我们三次重试要能直接类似人家手动重试的效果」）。组件本身一行没变。
 *
 * 2026-10-12 再收一种：上下文溢出、引擎自动整理没腾出空间（`contextOverflow`）——
 * 它挂在这里时唯一的按钮是「重试」，而这条错误原样重发必然再撞同一堵墙。处置仍是
 * **挪出错误条**（进上面那张提问卡片），不是在这里换一个按钮。
 *
 * 2026-10-13：定时任务会话里的失败，按钮的**动作**换成重跑那个 job（投递钉钉 + 记一条
 * 运行历史），因为「重试」= 重发上一条用户消息，没有 job 上下文。动作差异在调用方
 * （CoworkSessionDetail 的 errorBarCronJobId），组件只认 onRetry 这一个回调。
 *
 * ⚠️ 2026-10-21 用户拍板：**文案不许按场景分叉** —— 按钮永远只写「重试」，余额不足这类
 * 原样重发必然再撞的错误也一样。所以 2026-10-13 那个 `retryLabel` prop（定时任务轮曾用它
 * 显示「重新运行该任务」）连同 `coworkErrorRerunScheduledTask` 文案一并删掉。要再区分
 * 文案前先回去看这条决定。
 *
 * ⚠️ 2026-12-08 用户拍板：**「warning 组件必须要有重试按钮」**。此前组件有两种形态
 *（带重试 / 不带重试），而「不带」正是按钮反复消失的口子：12-08 09:10 的提交
 * e673f024d 借它把模型响应超时 / 网络中断这两类的按钮摘掉，线上 1.2.3 里超时后
 * 输入框上方只剩一句「稍后再试，或更换其他模型」和一块空白，用户问「我的 warning
 * 组件原来自带的重试按钮没了？」。所以 `onRetry` 从此**必填**、按钮**无条件渲染**：
 * 哪种报错不该重试，由调用方决定按钮点下去做什么，而不是把按钮拿掉。
 */
interface CoworkModelErrorNoticeProps {
  /** 友好主文案（复用 cowork 错误分类的 i18n 文案）。 */
  title: string;
  /** 一行技术摘要；为空时只显示标题。 */
  detailLine?: string | null;
  /** 技术详情全文（多行）；为空时不显示「技术详情」入口。 */
  detailText?: string | null;
  /**
   * 按钮的点击入口。**必填**（2026-12-08 用户拍板「warning 组件必须要有重试按钮」）：
   * 按钮永远显示，不传在类型检查这一关就过不去。默认动作是把上一条用户消息重发一次；
   * 不适合原样重发的报错（定时任务归属的数字员工已被删除等）由调用方传一个做了
   * 对应处置的回调，见 CoworkSessionDetail 里 onRetry 的注释。
   */
  onRetry: () => void;
}

/**
 * 错误条按钮的公共档位：高度 / 圆角 / 字号 / 内边距。
 *
 * 宽度自适应（padding 0 12px），minWidth 52 只是原设计这一档的视觉下限 ——
 * 文案将来变长也不会被挤出去。底色在任何状态下都不变（设计稿要求）。
 * 2026-10-27 起这一档没有禁用态（见下面按钮上的注释）。
 */
const ERROR_NOTICE_BUTTON_BASE_STYLE: React.CSSProperties = {
  minWidth: 52,
  height: 28,
  padding: '0 12px',
  borderRadius: 30,
  fontFamily: '"PingFang SC"',
  fontSize: 14,
  fontWeight: 'normal',
  lineHeight: '24px',
};

/** 主按钮（重试 / 继续）：红底白字。 */
const ERROR_NOTICE_PRIMARY_BUTTON_STYLE: React.CSSProperties = {
  ...ERROR_NOTICE_BUTTON_BASE_STYLE,
  background: '#8F5858',
};

const CoworkModelErrorNotice: React.FC<CoworkModelErrorNoticeProps> = ({
  title: rawTitle,
  detailLine: rawDetailLine,
  detailText: rawDetailText,
  onRetry,
}) => {
  // 最后一道闸：报错文案里不允许出现内部引擎名/旧品牌名（OpenClaw、LobsterAI，
  // 大小写都不算）。派生链路各自清洗过一轮，这里兜的是以后新接的错误来源 ——
  // 组件是错误条唯一的渲染出口，在这里拦最省事。
  const title = sanitizeCoworkErrorBrandText(rawTitle);
  const detailLine = rawDetailLine ? sanitizeCoworkErrorBrandText(rawDetailLine) : rawDetailLine;
  const detailText = rawDetailText ? sanitizeCoworkErrorBrandText(rawDetailText) : rawDetailText;
  const [detailExpanded, setDetailExpanded] = useState(false);
  // 换了一条错误就把展开态收回去，免得新错误的详情顶着上一条的展开状态。
  useEffect(() => {
    setDetailExpanded(false);
  }, [detailText]);

  // 复制成功的浮层提示，1.2s 自己消失。用 absolute 挂在按钮容器上而不是 fixed：
  // 祖先只要带 transform，fixed 就会改以该祖先为参照系、位置飘掉。
  const [copyTipVisible, setCopyTipVisible] = useState(false);
  const copyTipTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copyTipTimerRef.current !== null) window.clearTimeout(copyTipTimerRef.current);
  }, []);

  const handleCopyResult = useCallback((result: 'success' | 'failed') => {
    if (result !== 'success') return;
    setCopyTipVisible(true);
    if (copyTipTimerRef.current !== null) window.clearTimeout(copyTipTimerRef.current);
    copyTipTimerRef.current = window.setTimeout(() => setCopyTipVisible(false), 1200);
  }, []);

  const detailToggle = detailText ? (
    <button
      type="button"
      onClick={() => setDetailExpanded(value => !value)}
      aria-expanded={detailExpanded}
      className="flex shrink-0 items-center gap-1.5"
      style={{
        // 与左侧文字的距离
        marginLeft: 24,
        fontFamily: '"PingFang SC"',
        fontSize: 14,
        fontWeight: 'normal',
        lineHeight: '22px',
        color: '#8F5858',
      }}
    >
      <span>{i18nService.t('coworkErrorTechnicalDetails')}</span>
      {detailExpanded
        ? <ChevronUpIcon className="h-3 w-3 shrink-0" style={{ color: '#8F5858' }} />
        : <ChevronDownIcon className="h-3 w-3 shrink-0" style={{ color: '#8F5858' }} />
      }
    </button>
  ) : null;

  return (
    <div
      className="-mb-4"
      style={{
        border: '1px solid #F4E3E3',
        borderRadius: '16px 16px 0px 0px',
        background: '#FFF6F6',
        padding: detailExpanded ? '16px 24px 19px' : '16px 24px 28px',
      }}
    >
      <div className="flex items-start gap-2">
        <span className="flex h-6 w-4 shrink-0 items-center">
          <i
            className="iconfont icon-ico_warning leading-none"
            style={{ fontSize: 16, color: '#F00E0E' }}
            aria-hidden="true"
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center">
            <div
              className="min-w-0"
              style={{
                fontFamily: '"PingFang SC"',
                fontSize: 15,
                fontWeight: 500,
                lineHeight: '24px',
                color: '#181818',
              }}
            >
              {title}
            </div>
            {!detailLine && detailToggle}
          </div>
          {detailLine && (
            <div className="flex items-center" style={{ marginTop: 4 }}>
              <div
                className="min-w-0 truncate"
                style={{
                  fontFamily: '"PingFang SC"',
                  fontSize: 15,
                  fontWeight: 'normal',
                  lineHeight: '24px',
                  color: '#868686',
                }}
                title={detailLine}
              >
                {detailLine}
              </div>
              {detailToggle}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onRetry}
          // 底色在 hover 下不变（设计稿要求恒定 #8F5858）。2026-10-27 用户拍板
          // 删掉整条禁用逻辑：限流（429）这类错误条上按钮曾被置灰，用户稍后
          // 想自己重试也点不动 —— 这个入口是这一轮唯一的人工出口，任何置灰都等于
          // 把它藏掉。按钮永远可点，载荷兜底见 CoworkSessionDetail 的
          // retryActiveErrorOnce。
          className="cowork-error-retry ml-auto flex shrink-0 items-center justify-center text-white transition-colors"
          style={ERROR_NOTICE_PRIMARY_BUTTON_STYLE}
        >
          {/* 错误条只有一个动作：把上一条用户消息重发一次。2026-10-08 用户拍板
              「永远都是重试」—— 此前欠费 / 认证 / 模型类换成「去充值」「重新登录」
              「切换模型」的那版已取消；2026-10-10 给输出长度上限开了唯一的例外
              （换成「继续 / 新建对话」），当天即收回；2026-10-13 再开一个：
              定时任务会话换**动作** —— 重跑那个任务（见 CoworkSessionDetail 的
              errorBarCronJobId），因为重发普通对话轮不会投递钉钉、也不会留下任务记录。
              ⚠️ 文案一律是这一句：2026-10-21 用户拍板**取消按场景换文案的口子**
              （余额不足这类也一样，文案就是「重试」），原来的 retryLabel prop 与
              `coworkErrorRerunScheduledTask` 文案已删 —— 别再把它装回来。 */}
          {i18nService.t('retry')}
        </button>
      </div>
      {detailText && (
        // 展开/收起沿用侧栏任务组的做法：grid-rows 0fr↔1fr 带过渡，内容不必卸载。
        // 里层是定位层：复制按钮必须待在滚动容器外面，否则详情一滚就跟着跑了。
        <div
          className={`grid transition-all duration-200 ease-out motion-reduce:transition-none ${
            detailExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          }`}
          style={{ marginTop: detailExpanded ? 12 : 0, marginLeft: 14 }}
        >
          <div
            className={`relative min-h-0 ${
              detailExpanded ? 'overflow-visible' : 'overflow-hidden pointer-events-none'
            }`}
            aria-hidden={!detailExpanded}
          >
            <div
              // 滚动条滑块单独定色，hover 也保持同色（否则会被全局 ::-webkit-scrollbar-thumb:hover 抢走）
              className="[&::-webkit-scrollbar-thumb]:bg-black/10 [&::-webkit-scrollbar-thumb:hover]:bg-black/10"
              style={{
                maxHeight: 88,
                padding: '8px 24px 4px 10px',
                borderRadius: 8,
                background: '#FCEDED',
                overflowY: 'auto',
              }}
            >
              <div
                style={{
                  // 给右上角的复制按钮让出位置，免得压住第一行
                  paddingRight: 24,
                  fontFamily: '"PingFang SC"',
                  fontSize: 14,
                  fontWeight: 'normal',
                  lineHeight: '22px',
                  color: '#585858',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {detailText}
              </div>
            </div>
            {/* 复用对话流里的复制按钮：同一套 hover 态与复制成功打勾反馈。定位留在容器上，详情滚动时不跟着跑。 */}
            <div className="absolute [&>button:hover]:bg-[#F7CFCF]" style={{ top: 8, right: 8 }}>
              <MessageCopyButton
                content={detailText}
                visible={detailExpanded}
                iconColorClassName="text-[#8F5858]"
                onCopy={handleCopyResult}
              />
              {copyTipVisible && detailExpanded && (
                <span
                  role="status"
                  className="absolute bottom-full right-0 z-50 mb-2 whitespace-nowrap rounded-xl border border-border bg-surface px-3 py-1.5 text-xs text-secondary shadow-xl dark:border-border dark:bg-surface"
                >
                  {i18nService.t('copySucceeded')}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CoworkModelErrorNotice;
