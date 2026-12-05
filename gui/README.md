# @vincentbanana/banana-gui

Banana 的图形界面：本地服务 + SolidJS Web UI。内置终端、浏览器、文件预览、消息队列，以及 Agent 浏览器 / 桌面控制。

- GitHub：<https://github.com/Vincentwen12/BananaGUI>
- 问题反馈：<https://github.com/Vincentwen12/BananaGUI/issues>
- CLI 包：[`@vincentbanana/bananacli`](https://www.npmjs.com/package/@vincentbanana/bananacli)

## 安装与启动

```bash
npm install -g @vincentbanana/banana-gui

banana-gui              # 浏览器版：启动本地服务并打开浏览器
banana-gui-desktop      # 桌面版：独立窗口，内置原生网页视图
```

| 方式 | 命令 | 说明 |
|---|---|---|
| 浏览器版 | `banana-gui` | 最轻，任何 Node 20+ 系统可用 |
| 桌面版 | `banana-gui-desktop` | Electron 窗口，网页视频、登录、完整 JS 可用 |

常用参数：

```bash
banana-gui --port 8080
banana-gui --no-open
banana-gui --cwd D:/project
```

配置与 CLI 共用 `~/.banana/config.json`，也可以直接在设置里填 API Key。

## 功能

### 对话与模型

- 多 provider：OpenAI / Anthropic / DeepSeek / Moonshot / Qwen / Gemini / OpenRouter / Ollama
- 动态读取官方模型列表，按 provider 分组；未配 Key 的 provider 不显示
- 模型 chip 点击弹出列表，两侧箭头快速切换
- Plan / Build 双模式，计划卡审批
- 思考过程折叠、工具调用状态与输出、失败自动展开
- 流式输出自动贴底；用户上滚后停止跟随，可一键回到最新
- **运行条**：实时显示当前动作、工具参数、最近文件/命令改动和计划进度
- 当前工具调用自动展开，历史调用折叠，失败自动展开
- 报错写入会话，刷新后仍可看到；停止生成时保留已输出的内容

### 队列与附件

- **服务端消息队列**：生成中继续输入会排队，顺序执行，刷新页面不丢
- 单条移除、清空队列、停止时清空
- 图片拖入或粘贴
- 文本 / 代码文件导入，随消息发送给模型
- 图片 / 音频 / 视频附件预览

### 内置终端

- shell 列表按系统适配：Windows 为 CMD / PowerShell 5 / PowerShell 7 / WSL / Git Bash；macOS / Linux 为 zsh / bash / fish / sh / pwsh
- 行编辑：退格（中文按两格擦除）、粘贴、Ctrl+C
- PowerShell 兼容提示符与当前目录，命令执行后自动回到提示符
- 使用 xterm FitAddon 精确计算行列，拖动面板或切换窗口后自动重排

### 内置浏览器

- 地址栏、前进 / 后退 / 刷新
- 轻量模式：去脚本和广告 iframe，网页浏览更流畅
- 兼容模式：本地代理，绕过禁止嵌入
- B 站 / YouTube 视频自动转官方嵌入播放器
- 桌面版使用原生 `<webview>`，完整网页、视频、登录

### 文件与面板

- 目录树 + 分栏预览
- 文本自动换行，图片 / 音频 / 视频直接播放
- 右栏页签：终端、浏览器、文件、任务、验证、信息、控制
- 「控制」页记录最近工具操作、状态和耗时

### Agent 控制

**浏览器自动化**

- 导航、读取页面、点击、输入、滚动、截图
- 下载、上传、执行 JS（危险操作，逐次确认）
- 自动发现系统已安装的 Chromium 浏览器，不下载内置 Chromium
- 独立 profile，默认最小化，可手动显示

**应用控制**

- 切换页签、切换模型、新建会话
- 加入队列、代发消息（需确认）

**桌面控制**

- Windows 默认在独立隐藏桌面运行：应用窗口和截图都不会出现在用户当前桌面，可在「设置 → 权限 → 桌面隔离」关闭
- Linux 可开启桌面隔离，使用 Xvfb 虚拟显示；需要 `xvfb`、`openbox`、`wmctrl`、`xdotool`、ImageMagick
- macOS 没有系统级隐藏桌面，桌面操作仍在当前桌面执行；需要完全隔离请使用虚拟机或独立用户会话
- 窗口枚举 / 聚焦 / 关闭；自身窗口标记为 `self=true` 并拒绝操作
- 鼠标点击、滚轮
- 键盘输入、组合键（`ctrl+c`、`alt+f4`、`enter` 等统一写法）
- Windows 支持中文输入与对话框控件，并在独立桌面执行；macOS 使用辅助功能 API；Linux 使用 `wmctrl` / `xdotool`
- 启动应用、读取可访问性控件
- 剪贴板读写（默认禁止）
- 截图配额：最近 20 张 / 100 MB，自动清理

## 安全默认值

| 操作 | 默认 |
|---|---|
| 浏览器 / 应用控制 | 允许 |
| 桌面操作 | 逐次确认 |
| 剪贴板 | 禁止 |
| 下载 / 上传 / 执行 JS / 代发消息 | 逐次确认 |
| 浏览器登录 / 支付 / 删除 / 提交表单 | 强制确认 |

- 服务只监听 `127.0.0.1`，接口需要 URL token
- 自动化浏览器使用独立 profile，不复用日常 Cookie
- 桌面工具拒绝操作 BananaGUI 自身窗口
- 停止按钮会中止回合、关闭自动化浏览器
- 桌面自动化无法操作 UAC / 管理员窗口

平台适配：

- Windows：开箱可用，自绘标题栏与窗口按钮
- macOS：原生交通灯、隐藏式标题栏、标准编辑菜单（⌘C / ⌘V / ⌘Z）；桌面控制需要辅助功能授权，暂不支持隐藏桌面
- Linux：自绘窗口按钮，字体回退到 Noto / DejaVu；桌面控制可选 Xvfb 独立显示；控件树不可用时改用截图 + 坐标

## 搜索

优先使用 provider 官方搜索：

- OpenAI Responses `web_search`
- Anthropic web search
- Gemini Google Search grounding
- Qwen `enable_search`
- DeepSeek `/v1/tools/search`
- Kimi `/v1/tools/search`
- OpenRouter web plugin
- Ollama cloud web search

失败时降级 Brave → Tavily → 免费源。

## 依赖

- `@vincentbanana/bananacli`：agent 内核
- `ws`：WebSocket
- `playwright-core`：复用系统浏览器做自动化，不下载 Chromium
- Electron 为可选依赖，仅桌面版需要

## 开发

```bash
git clone https://github.com/Vincentwen12/BananaGUI.git
cd BananaGUI
npm install
npm run build
npm run gui:sync
npm test
```

源码与文档：<https://github.com/Vincentwen12/BananaGUI>
