# 插件配置、权限与数据

安装命令见[项目首页](../README.md#安装)。以下配置写入目标 DSH profile 的 `cordis.patch.yml`。

## 数据与配置

团队数据默认在 `DSH_HOME/mek-bot`，与上游的 `DSH_HOME/bot` 分开；聊天历史仍由 DSH Session 服务保存，卸载不会删除这些数据。可在当前用户的 `cordis.patch.yml` 中设置：

```yaml
- id: mek-bot
  config:
    mainName: 小音
    mainRole: 主助手
```

插件不改 DSH 源码、全局搜索、预设或原生聊天设置。团队工具只对团队拥有的会话生效。Bot 的 CSS、弹窗、DOM 读取与坐标限定在自己的面板内，不替换浏览器全局对象，不重复加载其他 DSH 插件。群聊记录从持久化 Session 日志分页读取，不依赖给模型看的有限上下文日志。

打开面板时，Bot 读取团队名单、模型目录和当前选中的会话历史。恢复成员的模型时，支持会话级模型接口的 DSH 仅记录对应会话的模型选择。

## 会话与跨会话权限

Bot 详情中的“当前会话权限”读取 DSH 实际权限；点击“在 DSH 中设置”打开该 Bot 当前会话，在原生输入区的权限菜单中选择模式。DSH 启用实验自动审查插件时，这里包含自动审查及其原生风险确认；返回 Bot 后状态同步。“Bot 跨会话权限”另行折叠显示，修改会应用到当前单聊、继承该权限的群聊和后续新会话，仍不把 `auto` 保存为 Bot 默认值。当前版本不支持直接在 Bot 面板内嵌 DSH 权限下拉框，因此采用明确的原生会话跳转；浏览详情不会自动切换宿主主会话。

## Bot 浏览器

浏览器功能随包提供可选 Playwright 依赖；启用前需本机 Chromium/Chrome。Linux 示例（按实际安装路径调整）：

```yaml
- id: mek-bot
  config:
    browserPlugin: refs
    browserHeadless: true
    browserExecutablePath: /usr/bin/google-chrome
```

服务重启会关闭进程内浏览器。登录资料保留在各 Bot 独立目录；等待交接的任务会明确转为阻塞并回报负责人，需确认后重开，不会自动重复网页操作。

## 启用官方时间线

Bot 的会话任务使用 MEK 派工和验收记录。要打开旧任务树、报告，或进入 DSH 原生时间线，在同一 Web profile 安装与宿主对应的官方 Timeline。DSH `0.2.3-alpha.4` 使用以下命令。

```sh
dsh plugin --profile web add -w @deepseek-ai/dsh-timeline@0.2.3-alpha.4
```

升级旧版本时，从该 profile 的 `cordis.patch.yml` 删除旧的 `mek-timeline` 条目。若存在 `timeline-experimental` 的停用设置，将其开启。使用了旧组件自定义配置时，把相应设置移到官方组件的 `config`。Web profile 默认位于 `<DSH_HOME>/profiles/web`。可用 `dsh --profile web --dump-config` 检查合成后的配置。

重启后，在项目看板的「会话任务树与报告」点开旧树（单独安装 Bot 时从「任务 → 历史任务树」进入），查看原步骤和报告，也可点「在 DSH 中打开时间线」进入该树所属会话段的官方面板。原 DSH Session 提供任务记录，无需导入。
