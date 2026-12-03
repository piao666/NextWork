import { describe, expect, it } from 'vitest';

// 测试按仓库约定放在 tests/openclaw-extensions/<id>/ 下：扩展源码目录启动时会整目录
// 拷进运行时，测试文件不该出现在产品里（同 ask-user-question / lobster-media-generation）。
import {
  buildDingtalkAttendanceBlockReason,
  evaluateDwsAttendanceCommand,
  extractDwsAttendanceSegments,
} from '../../../openclaw-extensions/nextwork-dingtalk-guard/attendanceGuard';

const SELF = { userId: '231407425124159419', userName: '张尊桥' };
const OTHER = '060600286821508330';

const block = (command: string, self: Parameters<typeof evaluateDwsAttendanceCommand>[1] = SELF) => {
  const decision = evaluateDwsAttendanceCommand(command, self);
  expect(decision.action).toBe('block');
  return decision as Extract<ReturnType<typeof evaluateDwsAttendanceCommand>, { action: 'block' }>;
};
const allow = (command: string, self: Parameters<typeof evaluateDwsAttendanceCommand>[1] = SELF) => {
  const decision = evaluateDwsAttendanceCommand(command, self);
  expect(decision.action).toBe('allow');
  return decision as Extract<ReturnType<typeof evaluateDwsAttendanceCommand>, { action: 'allow' }>;
};

describe('dingtalkAttendanceGuard · 本案现场（cd08febe，线上 1.2.0）', () => {
  it('传他人 userId 查考勤详情 → 拦（接口会静默回退成本人数据）', () => {
    const d = block('dws attendance record get --user 060600286821508330 --date 2026-12-01 -y');
    expect(d.reason).toBe('other-user');
    expect(d.targetUserId).toBe(OTHER);
  });

  it('第三轮真实形态：cd … && for d in 七天; do dws attendance record get --user 他人 --date $d; done → 拦', () => {
    const command = 'cd "/Users/x/Library/Application Support/NextWork/dws-tools" && for d in 2026-11-23 2026-11-24 2026-11-25'
      + ' 2026-11-26 2026-11-27 2026-11-28 2026-11-29; do echo "### $d";'
      + ' ./node_modules/.bin/dws attendance record get --user 060600286821508330 --date $d -y 2>&1; done';
    block(command);
  });

  it('周/月统计对他人 userId → 拦（这两个接口本来就会报无权限，拦下不丢功能）', () => {
    block('cd /x && echo "### 周统计"; ./node_modules/.bin/dws attendance summary --user 060600286821508330 --date 2026-12-02 --stats-type week -y');
  });

  it('同一条命令里查本人和他人混着 → 仍拦（任一处是他人即拦）', () => {
    block('dws attendance record get --user 231407425124159419 --date 2026-12-01; dws attendance record get --user 060600286821508330 --date 2026-12-01');
  });
});

describe('dingtalkAttendanceGuard · 查本人不受影响', () => {
  it('显式传本人 userId → 放行', () => {
    expect(allow('dws attendance record get --user 231407425124159419 --date 2026-12-01 -y').reason).toBe('self');
  });

  it('自动解析本人的快捷命令 → 放行', () => {
    expect(allow('dws attendance +my-attendance -y').reason).toBe('no-target');
    expect(allow('dws attendance +this-month -y').reason).toBe('no-target');
  });

  it('for 循环逐日查本人 → 放行', () => {
    allow('for d in 2026-11-23 2026-11-24; do dws attendance record get --user 231407425124159419 --date $d -y; done');
  });

  it('看帮助（帮助里的示例带占位 USER_ID）→ 放行', () => {
    allow('dws attendance record get --help');
    allow('dws attendance +get-checkin-record --help');
  });

  it('--dry-run / --mock 不发真实请求 → 放行', () => {
    allow('dws attendance record get --user 060600286821508330 --date 2026-12-01 --dry-run');
  });
});

describe('dingtalkAttendanceGuard · 与考勤无关的命令不误伤', () => {
  it('搜通讯录拿别人 userId → 放行（通讯录搜索是正常功能，只拦考勤那一步）', () => {
    allow('dws contact +search-user --keyword 吴慧丽 -y');
  });

  it('非考勤族 dws 命令', () => {
    allow('dws calendar +agenda -y');
    allow('dws auth status');
    allow('dws todo list -y');
  });

  it('dws 只是路径 / 文本的一部分，不是调用', () => {
    allow('ls ~/dws attendance-notes.txt');
    allow('cat /x/dws-tools/README.md');
    allow('echo "dws attendance record get --user 060600286821508330"');
    allow('grep -n "dws attendance" notes.md');
  });

  it('heredoc 正文里出现考勤命令 → 不算调用', () => {
    allow("python3 - <<'EOF'\n# dws attendance record get --user 060600286821508330\nprint(1)\nEOF");
  });

  it('空 / 非字符串', () => {
    allow('');
    expect(evaluateDwsAttendanceCommand(undefined as unknown as string, SELF).action).toBe('allow');
  });
});

describe('dingtalkAttendanceGuard · 参数写法变体', () => {
  it('--user=VALUE', () => {
    block('dws attendance record get --user=060600286821508330 --date 2026-12-01');
  });

  it('单横线 -user', () => {
    block('dws attendance record get -user 060600286821508330 --date 2026-12-01');
  });

  it('值带引号', () => {
    block('dws attendance record get --user "060600286821508330" --date 2026-12-01');
  });

  it('--userid / --user_id / --staff-id / --operator-staff-id', () => {
    block('dws attendance +check-record --userid 060600286821508330');
    block('dws attendance +check-record --user_id 060600286821508330');
    block('dws attendance +check-record --staff-id 060600286821508330');
    block('dws attendance +get-checkin-record --operator-corp-id c --operator-staff-id s --start a --end b --staff-ids 060600286821508330');
  });

  it('--staff-ids 多人逗号分隔，其中一个是别人 → 拦，且指出是谁', () => {
    const d = block('dws attendance +get-checkin-record --staff-ids 231407425124159419,060600286821508330 --start a --end b');
    expect(d.targetUserId).toBe(OTHER);
  });

  it('--staff-ids 全是本人 → 放行', () => {
    allow('dws attendance +get-checkin-record --staff-ids 231407425124159419 --start a --end b');
  });

  it('参数名只是前缀相同不算：--user-agent / --username 不是目标人参数', () => {
    allow('dws attendance record get --username x --date 2026-12-01');
  });

  it('全局 flag 插在服务名之前', () => {
    block('dws --profile corp:user attendance record get --user 060600286821508330 --date 2026-12-01');
  });

  it('可执行路径的写法：相对路径 / 绝对路径 / .exe / 套引号', () => {
    block('./node_modules/.bin/dws attendance record get --user 060600286821508330');
    block('"./node_modules/.bin/dws" attendance record get --user 060600286821508330');
    block('/usr/local/bin/dws attendance record get --user 060600286821508330');
    block('dws.exe attendance record get --user 060600286821508330');
  });

  it('路径先存进变量再调用（名字以 dws 结尾的变量引用）', () => {
    block('DWS="/x/dws-tools/node_modules/.bin/dws"; "$DWS" attendance record get --user 060600286821508330');
  });

  it('命令位前缀：do / then / env A=b / time', () => {
    block('if true; then dws attendance record get --user 060600286821508330; fi');
    block('env HOME=/x dws attendance record get --user 060600286821508330');
    block('time dws attendance record get --user 060600286821508330');
  });

  it('attendance 被重定向 / 管道包裹', () => {
    block('dws attendance record get --user 060600286821508330 -y 2>&1 | head -80');
    block('dws attendance record get --user 060600286821508330 -y > out.json');
  });

  it('子 shell / 命令替换里调用', () => {
    block('(cd /x && dws attendance record get --user 060600286821508330)');
    block('bash -c "dws attendance record get --user 060600286821508330"');
  });
});

describe('dingtalkAttendanceGuard · 无法确定目标时从严', () => {
  it('userId 是 shell 变量引用 → 拦（无法证明是本人）', () => {
    block('dws attendance record get --user $TARGET --date 2026-12-01');
    block('dws attendance record get --user ${UID_} --date 2026-12-01');
  });

  it('userId 是命令替换 → 拦', () => {
    block('dws attendance record get --user $(cat uid.txt) --date 2026-12-01');
  });

  it('身份未知（未登录 / 探测失败）：即使值看上去是本人也拦', () => {
    const d = block('dws attendance record get --user 231407425124159419 --date 2026-12-01', null);
    expect(d.reason).toBe('unknown-identity');
    // 注意别给辅助函数显式传 undefined：那会触发默认参数 = SELF，测的就不是「身份未知」了。
    expect(evaluateDwsAttendanceCommand('dws attendance record get --user 231407425124159419', undefined).action).toBe('block');
  });

  it('身份已知但缺 userId → 拦', () => {
    expect(block('dws attendance record get --user 231407425124159419', { userName: '张尊桥' }).reason).toBe('unknown-identity');
  });

  it('身份未知但不指定目标人（自动解析本人）→ 仍放行', () => {
    allow('dws attendance +my-attendance -y', null);
  });
});

describe('dingtalkAttendanceGuard · 拦截文案', () => {
  it('说清只能查本人、无权限查他人、给出去处，并禁止换姿势再试', () => {
    const decision = evaluateDwsAttendanceCommand('dws attendance record get --user 060600286821508330', SELF);
    if (decision.action !== 'block') throw new Error('expected block');
    const text = buildDingtalkAttendanceBlockReason(decision, SELF);
    expect(text).toContain('张尊桥');
    expect(text).toContain('没有权限查看他人考勤');
    expect(text).toContain('考勤管理员');
    expect(text).toContain('不是对方的考勤');
    expect(text).toContain('不要换参数、换命令或换工具再试');
  });

  it('身份未知时不编造姓名', () => {
    const decision = evaluateDwsAttendanceCommand('dws attendance record get --user 060600286821508330', null);
    if (decision.action !== 'block') throw new Error('expected block');
    const text = buildDingtalkAttendanceBlockReason(decision, null);
    expect(text).toContain('无法确认');
    expect(text).toContain('当前登录的钉钉账号');
    expect(text).not.toContain('张尊桥');
  });
});

describe('dingtalkAttendanceGuard · extractDwsAttendanceSegments', () => {
  it('只返回 attendance 之后的参数段', () => {
    expect(extractDwsAttendanceSegments('cd /x && dws attendance record get --user 1 --date 2')).toEqual(['record get --user 1 --date 2']);
  });

  it('多条考勤调用逐个取出', () => {
    expect(extractDwsAttendanceSegments('dws attendance summary --user 1; dws attendance record get --user 2')).toHaveLength(2);
  });

  it('非考勤族返回空', () => {
    expect(extractDwsAttendanceSegments('dws contact +search-user --keyword x')).toEqual([]);
  });
});
