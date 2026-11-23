/**
 * 「内部图片占位」英文行的展示侧剥离。
 *
 * 背景:网关为展示而附加的媒体块是**引用型**的(`url`/`openUrl`/`artifactId`,
 * 没有内联 `data`,图在磁盘上走 HTTP)。引擎回放历史时曾把它们当成损坏图片,
 * 逐块替换成内部标记:
 *
 *     [session:history] omitted image payload: missing data or mimeType
 *
 * 这段文本会被写进 assistant 正文落库;模型下一轮在自己的历史里读到它,又会
 * 照着这行格式再抄一遍,于是「每次交付几张图就多几行英文」(客户机诊断包
 * 65654105,2026-11-21 12:51 那轮实测 2 行)。
 *
 * 引擎侧已修(引用块不再被判坏图 + 回放时剥掉存量),这里是展示兜底:
 * **存量消息已经落库**,不回写、不动 DB,只在渲染前把这一行删掉。
 *
 * 口径:
 *  1. 只认**整行**且必须是内部标记的形状(`[任意标签] omitted [empty] image payload...`)。
 *     正文里出现同样的字眼概率为零,但即便出现,单独成行才算——不做子串替换。
 *  2. 删空了退回原文 —— 宁可留一行英文,不能把整条回复吃没。
 *  3. 幂等;不含 `omitted` 的文本零成本返回。
 */

const INTERNAL_MEDIA_OMISSION_LINE_RE =
  /^[ \t]*\[[^\]\n]+\][ \t]+omitted[ \t]+(?:empty[ \t]+)?image payload\b[^\n]*$/iu;

export function isInternalMediaOmissionLine(line: string): boolean {
  return INTERNAL_MEDIA_OMISSION_LINE_RE.test(line);
}

export function stripInternalMediaOmissionLines(text: string): string {
  if (!text || !text.includes('omitted')) return text;

  let removed = 0;
  const kept = text.split('\n').filter((line) => {
    if (!isInternalMediaOmissionLine(line)) return true;
    removed += 1;
    return false;
  });
  if (removed === 0) return text;

  const next = kept.join('\n').replace(/\n{3,}/gu, '\n\n').trimEnd();
  return next || text;
}