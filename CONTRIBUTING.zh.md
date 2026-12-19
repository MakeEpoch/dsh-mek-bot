# 参与 dsh-mek-bot 开发

[English](CONTRIBUTING.md) | 中文

[插件](README.md) 通过公开接口使用 DSH Session，保持宿主安装目录不变。原生界面和运行时职责见[集成说明](docs/makeepoch-integration.md)。

## 协作方式

- 从 MakeEpoch/dsh-mek-bot 的 `main` 建分支，PR 也提交到 `main`。保留已推送的历史。关联相关 Issue，说明用户能感知的变化，[CHANGELOG.md](CHANGELOG.md) 由维护者在发版时整理。
- 已认领的 Issue 先与负责人协调。产品方向、架构、已定设计的变更和发版由维护者决定。处理 Issue 时参考[分诊指南](.agents/skills/issue-triage/SKILL.md)。
- 提交标题用英文祈使句，只署实际贡献者。使用原创素材。引入许可兼容的第三方代码时，在 [NOTICE](NOTICE) 中注明来源和许可。
- 行为变化时更新受影响的指南。安装和入门写在 [README](README.md)，宿主契约写在[集成说明](docs/makeepoch-integration.md)，上游采纳情况写在[合并记录](docs/fork-vs-upstream.md)。

## 验证

在仓库根目录使用 Node.js 24。首次准备运行 `npm ci` 和 `npm run harness`。运行时的对等依赖由 DSH 提供。

- 纯文档改动核对链接、命令和代码依据。随包发布的文档用 `npm pack --ignore-scripts` 核对归档内容。
- 客户端改 `src/client/`，运行 `npm run build`，连同生成的 `client.js` 一起提交。冲突在源码中解决后重新生成。遵循[样式检查](test/style-debt.test.js)，既有例外只减不增。
- 插件代码运行 `npm test`、`node scripts/build-client.mjs --check` 和 `npm run lint`。宿主或入口变化时，另用 DSH CLI 和 pnpm 执行 `npm run check -- --only smoke`。
- 界面改动按 [UI 测试方案](docs/dev/mek-ui-testing.md) 用真实浏览器验证受影响流程。合并上游还要在隔离 DSH 中联测。发版走[发布检查](docs/dev/release-checklist.md)。

测试使用模拟模型和独立 profile，结束后停止测试服务。记录实际版本、环境、结果和未测范围。

## 报告问题

附插件和 DSH 版本、安装方式、系统、复现步骤、预期和实际报错。日志和截图中移除凭据、私人对话和个人数据。安全问题通过仓库 Security 页面私下报告。提问和建议请到 [Discussions](https://github.com/MakeEpoch/dsh-mek-bot/discussions)。

贡献内容按 [Apache 2.0](LICENSE) 授权。
