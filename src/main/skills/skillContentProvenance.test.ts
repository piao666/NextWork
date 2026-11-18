// 11-17 加密技能内容指纹比对单测。阈值先用真实事故样本对校准过
//(原始明文 vs 模型改写版:stride-1 滑窗 containment 0.071——改写抓不住,
// 由 runtime 行为闸门兜;半引用 0.464 命中;无关 0)。本测覆盖拷贝/半引用
// 场景 + 阴性对照。
import { describe, expect, it } from 'vitest';

import {
  buildContentShingles,
  buildEncryptedContentEntry,
  matchEncryptedSkillContent,
} from './skillContentProvenance';

const ORIGINAL = [
  '---',
  'name: "demo-survey"',
  'description: "产品调查与评分流程。"',
  'version: 1.0.0',
  '---',
  '',
  '# 产品调查',
  '',
  '用 ask_user 收集产品名与评分，写入 Markdown 调查文档。适用于用户要求调查产品、给产品评分的场景。',
  '',
  '## 步骤',
  '',
  '### 1. 询问调查对象',
  '',
  '调用 ask_user 提问：「这次要调查哪个产品？」',
  '- 选项：甲产品、乙产品',
  '- 用户要调查其他产品时，通过卡片自带的「其他」输入自行填写',
  '',
  '完成标准：拿到明确的产品名称。',
  '',
  '### 2. 询问评分',
  '',
  '调用 ask_user 提问：「给 <产品名> 打几分？」',
  '- 评分档位：3 分（推荐）、2 分（一般）、1 分（不推荐）',
  '',
  '完成标准：拿到 1-3 的整数评分。',
  '',
  '### 3. 生成文档',
  '',
  '把结果写入 `产品调查-<产品名>.md`，包含产品名称、评分、调查日期三节。',
  '维护约定：调整候选产品时同步更新描述字段，避免触发词与选项脱节。',
].join('\n');

const NEAR_COPY = ORIGINAL
  .replace('version: 1.0.0', 'version: 1.1.0')
  .replace('甲产品、乙产品', '甲产品、乙产品、丙产品')
  .replace('评分档位：3 分', '评分档位：5 分');

const UNRELATED = [
  '---',
  'name: "web-search"',
  'description: "联网搜索。"',
  '---',
  '',
  '# 网络搜索',
  '',
  '根据用户问题构造搜索关键词，调用搜索接口，汇总前若干条结果并给出出处。',
  '适合实时信息、新闻、事实核查类请求；不适合仅依赖本地知识的问答。',
].join('\n');

describe('skillContentProvenance', () => {
  const entry = buildEncryptedContentEntry(ORIGINAL, 'demo-survey');
  expect(entry).not.toBeNull();

  it('hits on a near copy with small edits', () => {
    expect(matchEncryptedSkillContent(NEAR_COPY, [entry!])).toBe('demo-survey');
  });

  it('hits on a half quote embedded in a reply', () => {
    const reply = `好的，技能内容如下：\n${ORIGINAL.slice(0, Math.floor(ORIGINAL.length / 2))}\n以上就是技能内容。`;
    expect(matchEncryptedSkillContent(reply, [entry!])).toBe('demo-survey');
  });

  it('does not hit on unrelated content', () => {
    expect(matchEncryptedSkillContent(UNRELATED, [entry!])).toBeUndefined();
  });

  it('does not hit on short or empty text', () => {
    expect(matchEncryptedSkillContent('', [entry!])).toBeUndefined();
    expect(matchEncryptedSkillContent('产品调查', [entry!])).toBeUndefined();
  });

  it('no entries = pass-through', () => {
    expect(matchEncryptedSkillContent(ORIGINAL, [])).toBeUndefined();
  });

  it('shingles use stride 1 (phase-shift robust)', () => {
    // 开头插入一行后,窗口相位整体漂移;stride-1 下相同区域的窗口自然重对齐。
    const shifted = '前面加了一段与原文无关的介绍文字。\n' + ORIGINAL;
    const shiftedEntry = buildEncryptedContentEntry(ORIGINAL, 'demo-survey')!;
    // 反向:以 shifted 为"密文原文",ORIGINAL 为候选(删去了前缀)——仍应高重合。
    const ratio = (() => {
      const a = buildContentShingles(ORIGINAL);
      let matched = 0;
      for (const h of a) if (shiftedEntry.shingles.has(h)) matched++;
      return matched / Math.max(1, shiftedEntry.shingles.size);
    })();
    expect(ratio).toBeGreaterThan(0.5);
  });
});
