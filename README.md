# eln_open_graphpad-prism

把 GraphPad Prism 工程文件作为独立附件处理：上传 `.prism` 后，直接从文件生成预览图；多图工程显示多个 sheet tab；点“本地编辑”用 Prism 打开，保存后自动更新附件并刷新预览。

附件独立存在，不依赖富文本编辑器或任何插件；不复制图表、不读剪贴板、不截屏。

## 环境

- macOS
- GraphPad Prism 11（自带 QuickLook 预览扩展 `PrismQuickLookPreview.appex`）
- Node.js 18+
- Python 3
- Swift（`swiftc`，首次启动时编译缩略图工具）

## 启动

```bash
bash start.sh
```

打开 <http://127.0.0.1:8899/>。

首次启动会：

1. 生成 `.prism-bridge-token`；
2. 编译 `tools/prismthumb`；
3. 启动 Bridge（默认 `52100`）与附件服务（默认 `8899`）。

端口可改：

```bash
PRISM_PORT=8899 PRISM_BRIDGE_PORT=52100 bash start.sh
```

## 使用流程

1. 拖入或点击选择 `.prism` / `.pzfx` 文件。
2. 服务端立即用 QuickLook 从文件生成当前图预览。
3. 多图工程的 Graph sheet 会显示为 tab；点未缓存的 tab 按需生成，之后直接走缓存。
4. 点铅笔图标，用本机 Prism 打开缓存副本。
5. 在 Prism 中保存后，页面检测到文件变化，自动回传新文件、版本 +1 并刷新预览。
6. 右上角四个图标：本地编辑、刷新预览、下载附件、清除附件。

> 打开 Prism 后有 10 秒宽限期，期间 Prism 自身的自动改写不会触发回传；宽限期后的真实保存才会更新附件。

## 实现

- `.prism` 是 zip，`document.json` 的 `sheets.graphs` 是 Graph sheet 列表，`uiSettings.currentSheets.graph` 决定当前图。
- `tools/prismthumb.swift` 用 macOS `QuickLookThumbnailing` 调用 Prism 的 QuickLook 扩展，输出 PNG。
- `tools/prismgraph.py` 枚举 Graph sheet；渲染指定图时复制临时工程、只改 `currentSheets.graph`，原文件不动。
- `server.mjs` 负责上传、资产版本、逐图预览与静态页面。
- `prism-bridge.mjs` 只负责缓存文件、打开 Prism、监听保存，不读剪贴板。

## 目录

```text
attachment.html          页面
server.mjs               附件与预览服务
prism-bridge.mjs         本机 Prism 中继
start.sh                 一键启动
tools/prismthumb.swift   QuickLook 缩略图工具
tools/prismgraph.py      Graph sheet 枚举与逐图渲染
fixtures/ec50-shift.prism 示例工程
storage/                 运行时资产与预览（git 忽略）
```

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/prism?action=config` | 下发 Bridge 地址与 token |
| POST | `/api/prism?action=prismasset` | 上传工程，返回资产与预览 |
| GET | `/api/prism?action=prismassetinfo&id=...` | 读取资产 |
| GET | `/api/prism?action=prismassetpreviewgen&id=...` | 重新生成当前图预览 |
| GET | `/api/prism?action=prismassetgraphpreview&id=...&graph=...` | 生成指定 Graph sheet 预览 |
| POST | `/api/prism?action=prismassetupdate` | 保存后回传新文件 |

## 边界

- QuickLook 方案仅支持 macOS。
- tab 只覆盖 Graph sheet，Data Table / Layout 不做 tab。
- 编辑的是 Bridge 缓存副本；服务端附件会更新，但不会写回用户磁盘上的原文件。
- 首次生成某个 tab 约 2–5 秒，之后走缓存。
- `storage/`、`.prism-bridge-token`、编译产物 `tools/prismthumb` 不进入版本库。
- 
