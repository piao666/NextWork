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
 * 2026-10-13：按钮的**文案**可由调用方替换（`retryLabel`），动作也随之换 —— 定时
 * 任务会话里换成重跑 job（投递钉钉 + 记一条运行历史），因为「重试」= 重发上一条
 * 用户消息，没有 job 上下文。这是文案层的最小开口，不是把「按错误类型换动作」那套
 * 加回来。
 * ⚠️ 2026-10-19 用户把定时任务那条的**文案**统一回了「重试」（值恰好等于默认），
 * 所以这个口子眼下只体现在结构上 —— 动作分支仍在 CoworkSessionDetail 的
 * errorBarCronJobId，将来要再区分文案不必重开。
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
   * 主按钮文案，默认「重试」。
   *
   * 2026-10-13 用户现场开的第二个例外（第一个见上面那段「输出长度上限」）：
   * 定时任务会话里的失败，按钮不是把上一条用户消息重发一次，而是**重跑那个任务**
   *（ScheduledTaskIpc.RunManually → cronJobService.runJob）。重发走的是普通对话轮，
   * 没有 job 上下文，引擎不会按 `delivery.mode = announce` 投递钉钉，任务记录也不会
   * 多一条 —— 用户点完的原话是「对话页面确实重试了，但消息没有推送到钉钉机器人」。
   * 文案由调用方给（`coworkErrorRerunScheduledTask`），组件不判会话类型。
   *
   * ⚠️ 2026-10-19 用户把定时任务那条的文案统一回了「重试」，于是它和默认值一字不差。
   * 传参照旧保留：这个 prop 表达的是「文案与动作解耦」，**不是**「这个场景必须换个
   * 说法」—— 动作差异本身（重跑 job）仍在 CoworkSessionDetail 的 errorBarCronJobId。
   */
  retryLabel?: string;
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

const CoworkModelErrorNotice: React.FC<CoworkModelErrorNoticeProps> = ({
  title: rawTitle,
  detailLine: rawDetailLine,
  detailText: rawDetailText,
  onRetry,
  retryDisabled = false,
  retryLabel,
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
        {onRetry ? (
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
                「切换模型」的那版已取消；2026-10-10 给输出长度上限开了唯一的例外
                （换成「继续 / 新建对话」，见上面那个分支）；2026-10-13 再开一个：
                定时任务会话换动作 —— 重跑那个任务（retryLabel，见该 prop 的注释），
                因为重发普通对话轮不会投递钉钉、也不会留下任务记录。那条的**文案**在
                2026-10-19 按用户要求统一成了「重试」，与默认一致。 */}
            {retryLabel ?? i18nService.t('retry')}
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
