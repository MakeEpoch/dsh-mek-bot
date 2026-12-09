# 插件发版前检查

1. 在仓库根目录运行 `npm run build`、`npm test`、`node scripts/build-client.mjs --check` 和 `npm run lint`。
2. 从干净的候选 Git 签出运行 `npm ci` 和 `npm run build`，再执行 `npm pack --ignore-scripts`。核对包内声明了 `dsh.bundle.patch`，并包含 `cordis.patch.yml`、`mek.js`、`client.js` 和 `office.js`。
3. 对应源码提交运行 `npm run release:tag -- /绝对路径/dsh-mek-bot-<版本>.tgz <源码提交>`。脚本核对压缩包，创建指向核对过的源码提交的本地标签。
4. 在隔离 Web profile 安装候选包，验证看板和从前一版升级后的记录。给带有旧任务树的 profile 启用同版本官方 Timeline，核对旧树、报告及原生入口。
5. 用本地模拟模型在浏览器验证原生入口、单聊回复、群聊、派工与结果回流。按[界面验收方案](mek-ui-testing.md)补充受影响功能和宽窄布局的检查。
6. 记录源码提交、标签提交、DSH 版本、安装来源、产物哈希、结果和未测范围。
7. 推送源码分支和标签后，在隔离 profile 实际安装 `github:MakeEpoch/dsh-mek-bot#mek-v<版本>`，核对实际客户端和版本。将该地址放到 GitHub Release 更新日志末尾，并附同版本 `.tgz` 安装包。
