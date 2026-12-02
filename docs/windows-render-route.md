# Windows 预览技术路线

目标：上传 `.prism` 后直接从文件生成预览，不读剪贴板、不复制图表；多 Graph sheet 可切换。

## 结论

Windows 采用 **Prism OLE 嵌入对象 → `IDataObject` 取 `CF_ENHMETAFILE` → 24bpp DIB → PNG**。这是 Prism 在 Windows 上注册的正式 OLE 能力，不是截屏或剪贴板。

上传时一次性把全部 Graph sheet 渲染成 PNG 并保存在资产目录；之后页面切 tab、刷新预览只读 PNG，不再启动 Prism。只有“本地编辑”才打开 Prism。

## 调研过的路线

### 1. Shell 缩略图 / PreviewHandler

不可用。`.prism` 只注册了 `PersistentHandler`（GraphPad Prism Search Filter），没有 `ThumbnailProvider` 或 `PreviewHandler`。`IShellItemImageFactory` 拿不到图。

### 2. Prism 脚本批量导出（`prism.exe @script.pzc` + `ExportPNG`）

官方脚本支持 `Open` / `GoTo G` / `ExportPNG`，但在这台机器上：

- 隐藏桌面启动会被 Prism 的 Welcome / 许可证提醒挡住，脚本子进程不产出文件；
- `Prism.Command` 自动化可以 `Open` 文档，但 `ExportPNG` 在 `/Automation` 下没有写出 PNG，日志还出现 `To export, you must specify the name of the file!`；
- 无法作为稳定的预览引擎。

因此脚本导出只作为备选，不进入主链路。

### 3. 自己解析 `.prism` 并重绘

`.prism` 是 zip，能读到 `graphs/<gid>/sheet.json`、`data.bin`、`data/tables/*/data.csv`，但没有现成缩略图。要完整复现 Prism 的统计图样式、聚类树、配色、坐标轴、图层，成本远高于调用 Prism 自身渲染，且容易和真实 Prism 输出不一致。

### 4. OLE 嵌入对象（采用）

Prism 注册为 OLE LocalServer（CLSID `{10FF84F8-C7E4-43B3-8613-E9CB9C5C442B}`）：

1. `OleCreateFromFile` 创建嵌入对象（需要 `IStorage` + `IOleClientSite`）；
2. 对象暴露 `IDataObject`，`CF_ENHMETAFILE` 可取到图的 EMF；
3. 读取 EMF 的 `rclFrame`，`PlayEnhMetaFile` 到 24bpp DIB；
4. WPF `PngBitmapEncoder` 写 PNG。

这条路线还原的是 Prism 自己的矢量渲染结果，颜色和字体正确，也不经过剪贴板。

## 关键坑：OLE 冷启动

Prism 的 OLE 服务器在 **Welcome / 许可证提醒** 未处理时无法完成初始化，`OleCreateFromFile` 一直返回 `E_PENDING`，页面就会看到“正在生成”直到超时。

解决方式：渲染前先确保有一个真实的 Prism 文档在运行。

- 若已有 Prism 文档：直接 OLE 渲染，通常 5–10 秒；
- 若没有：用 `Prism.Command` 打开待渲染的临时 `.prism`，等文档窗口出现后隐藏窗口，再走 OLE；
- 冷启动首次约 15–22 秒，之后同一 Prism 进程内 5–10 秒；
- 隐藏的 Prism 文档保留给“本地编辑”复用，点编辑时再恢复到前台，不重复启动 Prism。

## 本地编辑

- 预览预热留下的隐藏 Prism 窗口会被枚举并恢复到前台，复用同一个缓存文档；
- 没有该文档时用 `Prism.Command` 打开缓存副本，绕开 Welcome 吞文件参数和 `Start-Process` 留下空白进程的问题；
- 页面监听缓存文件 mtime/size，Prism 保存后自动回传并刷新预览。

## `.pzfx` 的处理

`.pzfx` 不能直接套 `.prism` 的 zip 解析。实测把 `<Template>` 的 base64 解码再解压后，图形对象开头是 `PCFFGRA4`，是 GraphPad 私有序列化；图标题、轴标题、数据文本虽然可见，但没有可用的 Graph 列表和布局，无法用开源代码重绘。

因此 `.pzfx` 走“上传时转换”：

1. `pzfx2prism.ps1` 生成一个 Prism 脚本：`Open <pzfx>`、`Save <tmp.prism>`、`Quit`；
2. 用 Prism 10/11 隐藏启动脚本，把 `.pzfx` 另存为 `.prism`；
3. 转换结果放在 `storage/renders/<asset>.pzfx.prism`，旁边写 `.sha1`；同一 sha1 直接复用；
4. 后续 Graph 枚举与 OLE 渲染完全复用 `.prism` 链路；
5. 原 `.pzfx` 不替换、不改名，编辑仍打开原文件；保存回传后 sha1 变化，转换缓存失效，重新生成全部 PNG。

前提是 Prism 10/11 完整版。Viewer 模式不能保存 `.prism`；Prism 7/8/9 不认识新格式。转换失败时上传响应带 `previewError`，页面显示失败原因，不会回退到截屏或伪造 PNG。
