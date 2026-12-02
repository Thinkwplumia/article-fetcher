# 集微文章抓取及标题内容汇总工具（桌面版）

一个可在 **Mac / Windows** 上运行的桌面应用（基于 Electron）。输入集微网（laoyaoba.com）文章链接，自动抓取**标题、正文、图片**，按固定格式排版，**一键复制**后粘贴至集微网 MIS 后台富文本编辑器即可保留排版。

> 参考原网页工具 `cvwwn75hjf.coze.site`（集微文章抓取及标题内容汇总工具）实现，并在此基础上增强。

## 功能特性

- **转载来源标识**：文章页面若标注了「来源：XXX」（如高校、机构投稿/转载文），来源标识「（XXX）」会**紧接该篇正文最后一段末尾**（不另起一行）；「作者：」标注不视为转载。若该篇以图片结尾，标识单独成段。
- **批量抓取**：一次输入多篇文章链接（并发 3 路），逐条实时显示进度（等待 / 抓取中 / 完成 / 失败）。
- **智能链接识别**：输入框可直接粘贴**混合文本**（标题 + 链接），自动只提取链接部分、忽略标题文字。例如：
  ```
  Science刊发！西电集成电路学部郝跃院士团队突破铁电存储器耐久极限
  www.laoyaoba.com/n/1107079
  ```
  将只识别 `www.laoyaoba.com/n/1107079`。
- **链接自动归一化**：以下格式等价，均支持（识别后统一显示为 `/n/{id}`）：
  - `www.laoyaoba.com/n/1107079`
  - `https://www.laoyaoba.com/html/share/news/1107079?source=app_android_v2&news_id=1107079&sign=xxxx`
  - `m.laoyaoba.com/n/1107079`（任意子域、可省略协议头）
- **支持 MIS 预览链接**：MIS 后台「未发布文章」的预览分享链接必须携带 `sign` 参数，本工具会保留原始 query 参数进行抓取（`/n/{id}` 显示与实际抓取地址分离）。
- **排版输出与原工具一致**：
  - 纯文本：`1. 标题` 汇总列表 + 逐篇「编号标题 + 正文段落 + `[img]图片地址[/img]`」
  - 富文本 HTML：`<p>1. 标题</p>` 汇总 + 逐篇 `<p><b>N. 标题</b></p>` + `<p>段落</p>` + `<p><img src="..." /></p>`
- **一键复制**：同时写入剪贴板的 `text/html` 与 `text/plain`，粘贴进 MIS 后台编辑器即呈现「编号加粗标题 + 正文 + 图片」排版（即 `laoyaoba.com/n/1107087` 那样的发布效果）。
- **结果预览**：抓取结果卡片内可查看每篇标题汇总与正文图片缩略预览。
- **容错**：企业内网 HTTPS 检查（自签名证书）自动降级重试；失败链接统一红条汇总提示。

## 运行环境

- Node.js ≥ 18（建议 20+），npm ≥ 9
- Mac（Intel / Apple Silicon）或 Windows 10/11

## 快速开始

### 方式一：双击运行打包好的程序（推荐）

`dist/` 目录下已提供免安装的打包产物，**无需安装 Node.js**，解压即用：

| 平台 | 文件 | 使用方法 |
| --- | --- | --- |
| Mac (Apple Silicon) | `dist/集微文章抓取工具-Mac-arm64.zip` | 解压后双击 `集微文章抓取工具.app`（建议拖入「应用程序」文件夹） |
| Windows x64 | `dist/集微文章抓取工具-1.0.0-win.zip` | 解压后双击 `集微文章抓取工具.exe` |

> Mac 首次打开若提示「无法验证开发者」：在 `集微文章抓取工具.app` 上**右键 → 打开 → 打开**，只需一次；或在「系统设置 → 隐私与安全性」中点击「仍要打开」。
> 本应用未做公证签名，属正常现象。

> ⚠️ 请勿在浏览器中直接打开 `renderer/index.html`——浏览器没有抓取能力（会显示醒目黄色提示条）。必须使用 .app / .exe 或 `npm start` 运行。

### 方式二：源码运行

```bash
# 1. 进入项目目录
cd ijiwei-article-fetcher

# 2. 安装依赖（首次约 1-3 分钟；如 Electron 下载慢可用下方镜像）
npm install

# 3. 启动应用
npm start
```

国内网络若 Electron 二进制下载缓慢，先设置镜像再安装：

```bash
# macOS / Linux
export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"

# Windows (PowerShell)
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"

npm install
```

## 打包为独立应用（可选）

打包成可直接双击的 `.app` / `.exe`（需先完成 `npm install`）：

```bash
npm i -D electron-builder     # 一次性安装打包器

npm run dist:mac              # 生成 dist/集微文章抓取工具-x.x.x.dmg
npm run dist:win              # 生成 dist/集微文章抓取工具 Setup x.x.x.exe
```

## 使用流程

1. 启动应用，把文章链接（或含标题的混合文本）粘贴进输入框；
2. 确认下方「已识别 N 条文章链接」列表无误（分享链接已自动归一化为 `/n/{id}`）；
3. 点击「开始抓取」，等待逐条完成；
4. 点击「一键复制全部」；
5. 到集微网 MIS 后台正文编辑器中直接 `Cmd/Ctrl + V` 粘贴，排版（编号加粗标题、段落、图片）即自动保留。

## 项目结构

```
ijiwei-article-fetcher/
├── package.json          # 依赖与启动/打包脚本
├── main.js               # Electron 主进程：窗口、IPC、剪贴板
├── preload.js            # 安全桥接（contextBridge）
├── scraper.js            # 链接识别 / 归一化 / 抓取 / 解析核心
├── format.js             # 纯文本与富文本 HTML 排版构建
└── renderer/
    └── index.html        # 界面（离线可用，无外部依赖）
```

## 抓取机制说明（为什么能抓到正文）

- `laoyaoba.com/n/{id}` 页面是前端渲染空壳（无 SSR 正文），直接抓取拿不到内容；
- 工具统一转为分享页 `https://www.laoyaoba.com/html/share/news/{id}` 抓取，该页含完整 HTML：
  - 标题：`<p class="title">`（退回 `og:title`）
  - 正文：`<div id="zw">` 内的 `<p>` 段落（文本段 + `<img>` 正文图，自动过滤头像/图标/隐藏图）
- 图片地址归一化为 `https://s.laoyaoba.com/...`（与原工具输出一致，保留 `?insert-from=article` 等参数）。

## 常见问题

- **提示「文章不存在或未发布：MIS 预览链接需包含完整 sign 参数」**
  该文章未正式发布。请在 MIS 后台重新复制完整的预览分享链接（含 `sign=...`）。
- **粘贴到 MIS 后图片不显示**
  图片为集微 CDN 外链，个别编辑器需二次确认上传；可先在预览区核对图片是否抓全。
- **公司内网抓取报证书错误**
  工具已内置自动降级重试；如仍失败请联系 IT 放行 `www.laoyaoba.com` 与 `s.laoyaoba.com`。
