# Parquet Viewer for OpenIDEA

一个纯 Web 的 OpenIDEA 插件：双击项目里的 `*.parquet` 文件，直接在 IDE 中预览数据和元数据。不需要 Rust / WASM / 网络，也不需要任何权限声明。

插件 ID：`piercetsu.parquet-view`。发布后可在 OpenIDEA 的 **Settings → Plugins → Available** 中搜索 “Parquet Viewer” 安装。

## 功能

- **Data**：表格预览，支持翻页（50 / 100 / 500 行一页）、长文本折叠、整行 JSON 查看。
- **Schema**：列名、物理类型 / 逻辑类型、可空性、压缩编解码器、值数、压缩大小、空值数、min/max 统计。
- **Metadata**：文件大小、行数、Row Group、创建者、Parquet 版本、codec、footer 长度，以及 `pandas` / `ARROW:schema` 等 key-value 元数据。
- **Parquet Viewer 工具窗口**：也可以点 **Open .parquet file…** 用 IDE 文件对话框打开任意 parquet 文件。

支持 pyarrow / Ray Data 写出的常见文件（SNAPPY / GZIP / ZSTD / LZ4 / Brotli 等 codec，依赖打包好的 hyparquet-compressors）。

## 使用

本地开发时可以把仓库软链接进任意项目的插件目录（发布版直接从插件市场安装）：

```
my-project/.openidea/plugins/parquet-view
  -> /path/to/openidea-parquet-view
```

用 OpenIDEA 0.1.52+ 打开该项目（需要插件 API 1.16+；已在 0.1.55 的 API / 文档层面校验）：

1.  Settings → Plugins，找到 **Parquet Viewer**，如果提示需要授权，点 Allow。
2.  在 Project 树里双击任意 `*.parquet` 文件，即在此查看器中打开。
3.  工具窗口里的 **Parquet Viewer**（右侧栏）可以从文件对话框打开其他文件。
4.  想看原始二进制时，用编辑器的 **Open as Text**。

> 修改 `plugin.toml` 或 web 文件后，运行 **Reload Plugins** 动作即可生效。

## 目录结构

```
plugin.toml          # 清单：custom editor + tool window，无 wasm、无 capabilities
web/index.html      # iframe 页面
web/app.js          # 由 esbuild 生成并随插件一起发布（约 183 KB）
web/style.css       # 使用 OpenIDEA 主题的 CSS 变量
web-src/app.js      # 源码：读取字节 + hyparquet 解析 + UI
web-src/style.css
build.sh            # 重新生成 web/app.js 与 web/style.css
package.json        # 构建期依赖（运行插件时不需要 npm）
```

## 改源码后重新构建

```bash
./build.sh            # 在仓库根目录执行；首次会 npm install，然后 esbuild 打包
```

然后 IDE 中 **Reload Plugins**。

## 第三方许可

`web/app.js` 打包了：

- [hyparquet](https://github.com/hyparam/hyparquet) 1.33.2 — MIT
- [hyparquet-compressors](https://github.com/hyparam/hyparquet-compressors) 1.1.3 — MIT（含 hysnappy / fzstd 等）
- esbuild（仅构建期）— MIT

详见 npm 包各自的 LICENSE。
