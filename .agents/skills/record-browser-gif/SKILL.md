---
name: record-browser-gif
description: 将 dsh-mek-bot 的单次浏览器演示视频或连续截图编码成 GIF。用于明确需要动图的任务。
---

# 录制浏览器演示 GIF

按 [UI 测试方案](../../../docs/dev/mek-ui-testing.md)在隔离 DSH 中演示。默认使用本地模拟模型和虚构数据。用户要求真实服务时，核对授权和环境，标明实际使用的服务。不要拍到认证 URL、凭据或私人数据。

1. 在忽略目录 `.playwright-mcp/` 下为本次录制建独立目录。记录源码版本、实际加载的客户端和模型来源。
2. 使用同一次运行、同一会话和固定视口。等待可观察的页面状态，录制操作前后及关键过渡。用 Playwright 时使 `recordVideo.size` 与视口一致，关闭 context 后保存视频。无法录像时按顺序保存同尺寸 PNG，例如 `00.png`、`01.png`。
3. 用 Python 3、ffmpeg 和 ffprobe 编码。从仓库根目录执行，以下两种输入任选其一。替换为本次目录和实际时长。

```sh
encoder=.agents/skills/record-browser-gif/scripts/encode_gif.py
run=.playwright-mcp/demo
python3 "$encoder" "$run/demo.webm" "$run/demo.gif" --start 2 --end 12 --speed 2 --final-hold 3
python3 "$encoder" "$run/frames" "$run/demo.gif" --durations 1.5,1.5,3.5 --fps 10 --max-width 1200
```

4. 核对编码摘要并回看成品，检查可读性、顺序、收尾和隐私。说明裁剪范围与倍速或截图间隔，返回本地路径。结束后停止本次测试服务。
5. 仅在用户要求发布时核对目标 PR 和演示提交，上传附件后复核链接。媒体留在代码分支之外。

维护编码器时运行 `python3 -m unittest discover -s .agents/skills/record-browser-gif/scripts -p 'test_*.py'`。来源见 [NOTICE](../../../NOTICE)。
