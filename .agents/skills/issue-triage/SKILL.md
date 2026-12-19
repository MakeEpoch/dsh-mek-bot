---
name: issue-triage
description: 整理 MakeEpoch/dsh-mek-bot 的 GitHub Issue，核对相关 PR、标签和处理证据。
---

# Issue 分诊

在仓库根目录运行只读快照。先核对 `digest.md` 的仓库和相关条目，再查原文、评论与修复证据。

```sh
out=$(mktemp -d)
node .agents/skills/issue-triage/scripts/snapshot.mjs --out "$out"
```

- 默认目标为 `MakeEpoch/dsh-mek-bot`。快照最多取 500 个开放 Issue 和 200 个开放 PR。本地 `origin/main` 的提交引用仅作线索。合入、发版和用户已安装分别核对。
- 按[当前插件行为](../../../README.md)区分缺陷和需求。按仓库已有标签选一个类型（`bug`、`enhancement`、`documentation`）和一个优先级（P0 崩溃或丢数据、P1 日常受阻、P2 普通、P3 小众）。有明确归属时再选 `area/*`。调整优先级时同时指定 `--add-label` 和 `--remove-label`，避免叠加。
- 修复或重复项附关联提交、PR 或原 Issue。上游问题附来源。缺信息时列出具体缺项，超过 14 天先核对追问日期及后续回复。已有负责人、`maintainer` 或进行中 PR 的条目保留归属。
- 默认交付编号、建议动作和依据。仅在用户授权范围内更改标签、发评论或关闭，写入时明确指定目标仓库，用原帖语言并回读变更。中文评论可从 UTF-8 文件传入。分诊不包含合并 PR。
