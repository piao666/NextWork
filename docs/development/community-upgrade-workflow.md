# 社区版本同步与升级维护流程

本文档用于规范 NextWork 定制版本同步官方社区代码的操作。目标是把“官方同步”和“业务定制开发”拆开处理，降低冲突排查成本，并保证每次升级都能追溯到明确的官方快照。

## 分支与 Tag 约定

- `community`：官方社区代码镜像分支，默认对齐官方最新 GitHub Release 对应的 tag，不提交 NextWork 定制代码。
- `community-YYYY-MM-DD`：官方快照 tag，记录本次同步所基于的官方 Release 代码点。日期使用官方 Release 版本日期，不使用本地操作日期。
- `refactor/flatten-project-root`：当前定制项目结构基线，用作社区升级分支的起点。
- `upgrade/community_YYYY-MM-DD`：社区同步临时分支，只用于合并官方快照、解决冲突和验证。
- `vX.Y.Z-test` 或 `test`：提测分支，承接通过验证后的社区同步结果和业务定制开发。

## 完整操作顺序

### 1. 确认官方 Release

```bash
git fetch upstream main --tags --filter=blob:none
git tag --list '2026.*' --sort=-v:refname | head
git show -s --format='%H %ci %s' 2026.M.D^{}
```

作用：

- 从官方仓库获取最新 main 和 tag。
- 以 GitHub Releases 页面标记的最新 Release 为准，而不是直接使用 `upstream/main`。
- 如果 `upstream/main` 比最新 Release 多提交，但 GitHub Releases 尚未发布新版本，默认不要同步这些未发布提交。

示例：

```bash
git show -s --format='%H %ci %s' 2026.7.29^{}
```

如果输出提交与 GitHub Release 页面中的 tag commit 一致，就可以继续。

### 2. 更新官方镜像分支

```bash
git switch community
git reset --hard 2026.M.D
git push --force-with-lease origin community
```

作用：

- `git switch community`：切到官方镜像分支。
- `git reset --hard 2026.M.D`：让 `community` 完全对齐官方指定 Release tag。
- `git push --force-with-lease origin community`：把官方镜像推到公司仓库，使用 `--force-with-lease` 避免误覆盖同事刚推的内容。

执行后建议确认：

```bash
git rev-parse HEAD
git rev-parse 2026.M.D^{}
git diff --stat HEAD 2026.M.D^{}
```

如果两个提交哈希一致，且 `git diff --stat` 没有输出，就表示 `community` 已精确对齐官方 Release。

### 3. 创建官方快照 Tag

```bash
git tag -a community-YYYY-MM-DD 2026.M.D^{} -m "snapshot upstream 2026.M.D"
git push origin community-YYYY-MM-DD
```

作用：

- 固定本次同步使用的官方代码点。
- 后续排查、回滚、重试合并时，所有人都能基于同一个快照操作。
- 使用公司仓库自己的 `community-YYYY-MM-DD` tag 记录官方快照，避免团队成员直接依赖官方 tag 命名和远端状态。

命名示例：

```bash
git tag -a community-2026-07-29 2026.7.29^{} -m "snapshot upstream 2026.7.29"
git push origin community-2026-07-29
```

### 4. 从定制基线创建升级分支

```bash
git switch refactor/flatten-project-root
git pull
git switch -c upgrade/community_YYYY-MM-DD
```

作用：

- 从稳定的定制结构基线开始做社区同步。
- 不直接在仍有新代码进入的提测分支上合官方，避免“官方同步冲突”和“业务开发冲突”混在一起。

### 5. 合入官方快照

```bash
git merge community-YYYY-MM-DD --allow-unrelated-histories
```

作用：

- 把官方快照合进升级分支。
- 固定使用 `--allow-unrelated-histories`，避免同事每次判断两边 Git 历史是否连续。
- 该参数只是在历史不连续时允许 Git 进入正常合并和冲突处理流程，不会自动覆盖代码，也不会跳过冲突。

### 6. 解决冲突

查看冲突文件：

```bash
git diff --name-only --diff-filter=U
git status --short
```

推荐处理原则：

- 品牌、环境变量、打包、公证、测试包隔离、更新逻辑、数据目录迁移：优先保留 NextWork 定制逻辑。
- 官方新增功能、新组件、新依赖、新测试：尽量吸收。
- `package.json`、`electron-builder.json`、`vite.config.ts`：手动合并，不能简单整文件选一边。
- `src/main/main.ts`、`CoworkSessionDetail.tsx` 等大文件：逐段合并，避免整文件 `ours/theirs`。
- `dist`、`dist-electron`、`release`、`node_modules`、运行时产物：不要提交。

常用命令：

```bash
git diff --ours -- <file>
git diff --theirs -- <file>
git checkout --ours <file>
git checkout --theirs <file>
git add <file>
```

全部解决后检查：

```bash
git diff --check
git status --short
git commit
```

### 7. 验证升级分支

建议至少执行：

```bash
mise exec node@24 -- npm install
mise exec node@24 -- npm run build
mise exec node@24 -- npm test
mise exec node@24 -- npm run electron:dev
```

如果测试存在历史失败，需要在合并说明里写清楚哪些是历史问题，哪些是本次同步引入的问题。

### 8. 合回提测分支

升级分支验证通过后，再合回当前提测分支：

```bash
git switch vX.Y.Z-test
git pull
git merge upgrade/community_YYYY-MM-DD
git push origin vX.Y.Z-test
```

如果提测分支期间有同事持续提交新功能，这一步可能出现二次冲突。二次冲突的范围通常会更清楚：它只代表“已完成的社区同步结果”和“提测分支新增定制代码”的冲突。

### 9. 清理临时分支

确认升级分支已经合回并推送后，可以删除临时分支：

```bash
git branch -d upgrade/community_YYYY-MM-DD
git push origin --delete upgrade/community_YYYY-MM-DD
```

如果临时分支没有推送到远端，则不需要执行远端删除命令。

## 什么时候更新本文档

- 第一次执行新流程前：先把操作步骤写入本文档，避免流程只存在个人记忆里。
- 每次社区同步完成后：补充本次实际使用的 `community-YYYY-MM-DD` tag、目标提测分支、验证结果和特殊冲突处理。
- 每次发版或提测基线确认后：补充 NextWork 版本和官方 Release 的对应关系。
- 当分支策略变化时：先更新本文档，再让团队按新流程执行。

## NextWork 与官方版本对应关系

| NextWork 版本/分支 | 官方基线 | 官方快照 Tag | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 0.2.9 / test-fixed | 2026.7.3 | community-2026-07-03 | 已上线 | 线上 0.2.9 基于官方 2026.7.3 同步结果，加 NextWork 定制修复 |
| 0.3.0-test / v0.3.0-test | 2026.7.3 | community-2026-07-03 | 提测中 | 基于 0.2.9 后续定制、目录打平、环境隔离和更新修复；未合入官方 2026.7.29 |
| 0.3.1-test / 待定 | 2026.7.29 | community-2026-07-29 | 计划中 | 建议承接本次 `upgrade/community_2026-07-29` 的社区同步结果 |

维护规则：

- `官方基线` 写 GitHub Releases 页面中的官方版本号，不写本地操作日期。
- `官方快照 Tag` 写公司仓库中实际创建并推送的 `community-YYYY-MM-DD` tag。
- 如果某个 NextWork 版本没有引入新的官方 Release，只是在已有官方基线上做定制开发，也要沿用原官方基线并在说明中写清楚。

## 本次官方升级变化记录

本节用于记录实际完成冲突解决后确认合入的官方功能变化、被定制逻辑覆盖的官方变化、暂缓合入的变化，以及对应的回归重点。

当前 `community-2026-07-29` 正在同步中，具体功能差异等冲突解决和验证完成后再补充，避免提前把官方 changelog 误写成最终合入结果。

## 同步记录

| 日期 | 官方快照 | 升级分支 | 目标分支 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 2026-08-03 | community-2026-07-29 | upgrade/community_2026-07-29 | v0.3.1-test / 待定 | 准备中 | 按官方最新 Release 2026.7.29 同步，不使用 upstream/main 未发布提交 |
