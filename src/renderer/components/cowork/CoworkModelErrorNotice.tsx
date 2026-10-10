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
 * 两种形态：带重试（这一轮任务挂了，重发上一条用户消息）与不带重试（纯告知，
 * 如模型切换失败 —— 没有可重发的内容，见 onRetry 的注释）。
 */
interface CoworkModelErrorNoticeProps {
  /** 友好主文案（复用 cowork 错误分类的 i18n 文案）。 */
  title: string;
  /** 一行技术摘要；为空时只显示标题。 */
  detailLine?: string | null;
  /** 技术详情全文（多行）；为空时不显示「技术详情」入口。 */
  detailText?: string | null;
  /**
   * 主按钮的点击入口。**不传就整条不渲染按钮** —— 按钮的动作只有一个：把上一条
   * 用户消息重发一次。模型切换失败这类纯告知的提示没有可重发的内容，硬塞一个
   * 按钮就是误导。
   */
  onRetry?: () => void;
  /**
   * 主按钮置灰。只在「没有可重发的上一条消息」时为真。
   *
   * 刻意**不**看会话是不是正在跑：错误条能显示，就说明这一轮已经落了终态，
   * 此时那个「正在跑」只可能是没自愈的残留位（见 CoworkSessionDetail 的
   * 状态异常重置与 openclawRuntimeAdapter 的 handleChatError）。拿它置灰等于把
   * 唯一的出口藏掉，用户看到的就是「一直卡死」（2026-09-28 用户实证）。
   */
  retryDisabled?: boolean;
  /**
   * 「继续」按钮的点击入口。**传了就换成「继续 + 新建对话」两个按钮**，取代
   * 默认的「重试」—— 给的是模型单次回复撞到输出长度上限（stopReason=length）
   * 这一种场景：重试会把上一条用户消息原样重发（整轮工具调用全重跑），而用户
   * 想做的只是接着做。
   *
   * 这是「按钮恒为重试」（2026-10-08 拍板）的唯一定点例外，判定与理由见
   * coworkActiveError 的 outputLimitStopped。
   */
  onContinue?: () => void;
  /**
   * 「新建对话」按钮的点击入口。两种用法：
   *   - 配着 onContinue 一起传 → 次级描边按钮，排在「继续」左边（输出长度上限
   *     的「写不完」形态，两条路都留着）；
   *   - **单独传**（不传 onContinue）→ 变成唯一的主按钮（上下文窗口写满那种形态，
   *     「继续」点了只会原地撞墙，所以干脆不给）。
   * 不传就整个按钮不存在。
   */
  onNewChat?: () => void;
  /** 「继续」按钮置灰。同上：错误条能显示就说明这一轮已落终态，别拿会话忙闲置灰。 */
  continueDisabled?: boolean;
}

/**
 * 错误条按钮的公共档位：高度 / 圆角 / 字号 / 内边距。
 *
 * 宽度自适应（padding 0 12px），minWidth 52 只是原设计这一档的视觉下限 ——
 * 文案将来变长也不会被挤出去。底色在 hover / disabled 下都不变（设计稿要求），
 * 禁用只留一个鼠标指针提示。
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

/**
 * 次按钮（新建对话）：同色描边、透明底。
 *
 * 取错误条自己的主题红 #8F5858 描边而不是全局 token —— 它长在这条粉底
 * (#FFF6F6) 的错误条里，跟着这条的配色走才是一套；换成中性的 border token
 * 会在这块暖色里显得像外来的。
 */
const ERROR_NOTICE_SECONDARY_BUTTON_STYLE: React.CSSProperties = {
  ...ERROR_NOTICE_BUTTON_BASE_STYLE,
  border: '1px solid #E3C9C9',
  background: 'transparent',
  color: '#8F5858',
};

const CoworkModelErrorNotice: React.FC<CoworkModelErrorNoticeProps> = ({
  title: rawTitle,
  detailLine: rawDetailLine,
  detailText: rawDetailText,
  onRetry,
  retryDisabled = false,
  onContinue,
  onNewChat,
  continueDisabled = false,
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
        {onContinue ? (
          // 输出长度上限：只有这里不是「重试」，理由见 onContinue 的注释。
          // 主按钮靠右（次要动作用户扫一眼就走，主动作在手指顺路上）。
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {onNewChat && (
              <button
                type="button"
                onClick={onNewChat}
                className="flex shrink-0 items-center justify-center"
                style={ERROR_NOTICE_SECONDARY_BUTTON_STYLE}
              >
                {i18nService.t('coworkOutputLimitNewChat')}
              </button>
            )}
            <button
              type="button"
              onClick={onContinue}
              disabled={continueDisabled}
              className="flex shrink-0 items-center justify-center text-white disabled:cursor-not-allowed"
              style={ERROR_NOTICE_PRIMARY_BUTTON_STYLE}
            >
              {i18nService.t('coworkOutputLimitContinue')}
            </button>
          </div>
        ) : onNewChat ? (
          // 上下文窗口写满（coworkActiveError.outputLimitNoSpace）：这一轮引擎一个
          // 字都没吐出来，点「继续」发出去的还是那份顶穿窗口的上下文、输出额度照样
          // 被夹到 1 个 token，用户会原地撞墙。所以这里**不给「继续」**，只留唯一的
          // 出路，并把它升为主按钮。
          <button
            type="button"
            onClick={onNewChat}
            className="ml-auto flex shrink-0 items-center justify-center text-white"
            style={ERROR_NOTICE_PRIMARY_BUTTON_STYLE}
          >
            {i18nService.t('coworkOutputLimitNewChat')}
          </button>
        ) : onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            disabled={retryDisabled}
            // 底色在 hover / disabled 下都不变（设计稿要求恒定 #8F5858），禁用只留一个鼠标指针提示
            className="ml-auto flex shrink-0 items-center justify-center text-white disabled:cursor-not-allowed"
            style={ERROR_NOTICE_PRIMARY_BUTTON_STYLE}
          >
            {/* 错误条只有一个动作：把上一条用户消息重发一次。2026-10-08 用户拍板
                「永远都是重试」—— 此前欠费 / 认证 / 模型类换成「去充值」「重新登录」
                「切换模型」的那版已取消；2026-10-10 又给输出长度上限开了唯一的例外
                （换成「继续 / 新建对话」，见上面那个分支）。 */}
            {i18nService.t('retry')}
          </button>
        ) : null}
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
                height: 88,
                padding: '8px 24px 8px 10px',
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
            <div className="absolute" style={{ top: 8, right: 8 }}>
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
