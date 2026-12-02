# eln_open_graphpad-prism

把 GraphPad Prism 工程文件作为独立附件处理：上传 `.prism` 后，直接从文件生成预览图；多图工程显示多个 Graph sheet tab；点“本地编辑”用本机 Prism 打开缓存副本，保存后自动更新附件并刷新预览。

附件独立存在，不依赖富文本编辑器或任何插件；不复制图表、不读剪贴板、不截屏。

## 平台与依赖

| | macOS | Windows |
| --- | --- | --- |
| 预览引擎 | Prism 自带 QuickLook 扩展 | Prism OLE 嵌入对象 → EMF → PNG |
| 本地编辑 | `open -a "GraphPad Prism"` | `Prism.Command` 自动化打开缓存副本 |
| 运行依赖 | Node.js 18+、Python 3、Swift | Node.js 18+、Python 3、PowerShell 5.1+ |
| Prism | GraphPad Prism 11 | GraphPad Prism 11（默认安装路径） |

## 启动

macOS：

```bash
bash start.sh
```

Windows：

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

打开 <http://127.0.0.1:8899/>。默认端口：附件服务 `8899`，Bridge `52300`；可用 `PRISM_PORT` / `PRISM_BRIDGE_PORT` 覆盖。

首次启动会生成 `.prism-bridge-token`。macOS 首次还会编译 `tools/prismthumb`。

## 使用流程

1. 拖入或选择 `.prism` / `.pzfx` 文件。
2. 上传请求内一次性渲染**全部 Graph sheet**，每个图保存为独立 PNG，并记录在资产预览元数据里。`.pzfx` 会先用本机 Prism 10/11 另存为临时 `.prism`，再走同一套 Graph 枚举与渲染；原 `.pzfx` 仍保留给“本地编辑”。
3. 页面切 tab 只读取已保存的 PNG，不再调用 Prism；某张图缺失时提示重新上传，不现场启动 Prism。
4. 点铅笔图标，才用本机 Prism 打开 Bridge 缓存副本。
5. 在 Prism 中保存后，页面检测到缓存文件变化，自动回传新文件、版本 +1，并重新生成全部 Graph PNG、刷新预览。
6. 右上角四个图标：本地编辑、刷新预览（只重新读取 PNG）、下载附件、清除附件。

> 打开 Prism 后有 10 秒宽限期，期间 Prism 自身的自动改写不会触发回传；宽限期后的保存才会更新附件。

## Windows 预览说明

Windows 没有为 `.prism` 注册缩略图处理器，因此不走 Shell 缩略图。现在的路线是：

1. `OleCreateFromFile` 创建 Prism 的 OLE 嵌入对象；
2. 从 `IDataObject` 取 `CF_ENHMETAFILE`；
3. `PlayEnhMetaFile` 画到 24bpp DIB；
4. WPF `PngBitmapEncoder` 输出 PNG。

这条路线能正确还原 Prism 图表，但每个 Graph 都要由 Prism 渲染一次。上传时一次性批量生成全部 PNG：首次（Prism 冷启动、需要先预热一个文档）约 **15–20 秒**，之后同一个 Prism 进程内单图约 **5–10 秒**；所以两图工程上传通常约 20–30 秒。这是上传时的开销，切 tab 和刷新预览不再触发 Prism。技术路线对比见 `docs/windows-render-route.md`。

预热用的 Prism 文档会在渲染后保持 **隐藏**，不弹窗、不抢焦点；点“本地编辑”时 `tools/prismopen.ps1` 会枚举 Prism 的隐藏窗口，把同一个缓存文档恢复到前台，不会重复启动 Prism。

### `.pzfx` 旧格式

`.pzfx` 不是 zip：数据/Info 是明文 XML，但 results、graphs、layouts 是 GraphPad 私有压缩二进制（`PCFFGRA4`），开源库只能读数据表，不能枚举或渲染 Graph。因此 `.pzfx` 上传时走一次转换：

1. `tools/pzfx2prism.ps1` 用本机 Prism 10/11 打开 `.pzfx`，另存为 `storage/renders/<asset>.pzfx.prism`；
2. 转换结果按原文件 sha1 缓存，同一版本不重复转换；
3. 之后复用 `.prism` 的 Graph 枚举和 OLE 渲染，一次性生成全部 PNG；
4. 原 `.pzfx` 仍作为附件保存，“本地编辑”打开原 `.pzfx`，保存回传后 sha1 变化会触发重新转换和全部 PNG 刷新。

这条路线要求 **Prism 10/11 完整版**。Prism Viewer 模式不能保存 `.prism`，Prism 7/8/9 不能写新格式；缺这些条件时上传会返回 `previewError`，不会伪造预览图。若 Prism 不在默认安装路径，用环境变量 `PRISM_EXE` 指定 `prism.exe`。

Windows 的“本地编辑”不再直接 `spawn prism.exe <file>`——Prism 11 的 Welcome / 许可证提醒会吞掉文件参数，`Start-Process` 也可能留下空白进程。改为 `tools/prismopen.ps1` 调 `Prism.Command` 自动化接口，文档一定能加载，且不会弹脚本对话框。

## 实现

- `.prism` 是 zip：`document.json` 的 `sheets.graphs` 是 Graph sheet 列表，`uiSettings.currentSheets.graph` 决定当前图。
- `tools/prismgraph.py` 枚举 Graph sheet；渲染指定图时复制临时工程、只改 `currentSheets.graph`，原文件不动；Windows 分支调用 `tools/prismrender.ps1`，macOS 分支调用 `tools/prismthumb`。
- `server.mjs` 负责上传、资产版本、逐图预览与静态页面。
- `prism-bridge.mjs` 只负责缓存文件、打开 Prism、监听保存，不读剪贴板。
- `tools/prismopen.ps1`（Windows）用 `Prism.Command` 打开文档，并保持 COM 对象存活到文档窗口关闭。

## 目录

```text
attachment.html          页面
server.mjs               附件与预览服务
prism-bridge.mjs         本机 Prism 中继
start.sh                 macOS 一键启动
start.ps1                Windows 一键启动
tools/prismthumb.swift   macOS QuickLook 缩略图工具
tools/prismrender.ps1   Windows OLE/EMF 渲染器
tools/pzfx2prism.ps1    Windows .pzfx → .prism 转换器
tools/prismopen.ps1      Windows Prism 文档打开器
tools/prismgraph.py      Graph sheet 枚举与逐图渲染
storage/                 运行时资产、预览与日志（git 忽略）
```

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/prism?action=config` | 下发 Bridge 地址与 token |
| POST | `/api/prism?action=prismasset` | 上传工程，返回资产与预览 |
| GET | `/api/prism?action=prismassetinfo&id=...` | 读取资产 |
| GET | `/api/prism?action=prismassetpreviewgen&id=...` | 重新生成全部 Graph PNG（维护用） |
| GET | `/api/prism?action=prismassetgraphpreview&id=...&graph=...` | 补生成单张图（维护用） |
| POST | `/api/prism?action=prismassetupdate` | 保存后回传新文件 |

## 边界

- tab 只覆盖 Graph sheet，Data Table / Layout 不做 tab。
- 编辑的是 Bridge 缓存副本；服务端附件会更新，但不会写回用户磁盘上的原文件。
- Windows 每个未缓存 Graph sheet 首次生成约 15–25 秒，之后走缓存；页面会显示“正在生成”。
- `storage/`、`.prism-bridge-token`、编译产物不进入版本库。
