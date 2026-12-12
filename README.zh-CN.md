# OhMyFilm 电影工作室

OhMyFilm 是一个本地优先的 AI 电影工作室。在同一个项目里整理剧本和分镜、生成和审看镜头、剪辑并导出 MP4。

[English](README.md) · [日本語](README.ja.md) · [电影工作台指南](docs/film-workspace.md)

## 从创意到成片

1. 新建**电影项目**，编写剧本，或在聊天中用 `$ohmyfilm-production` 将创意拆成场次和镜头。
2. 在**设置 → 供应商**中配置图片、视频和音频模型。在画布上整理参考素材，再逐镜头生成或导入候选素材。
3. 选定候选素材，按时间线调整镜头顺序和裁切区间，平衡对白与音乐，添加字幕并预览。
4. 在电影面板导出 **1080p MP4**。导出文件保存在项目素材中。

## 从源码运行

需要 Node.js 22.19 及以上，以及 Bun 1.4.5 及以上。

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

Windows 安装项目依赖后，可双击 [OhMyFilm.cmd](OhMyFilm.cmd) 构建并启动桌面工作台。

运行 `bun run package:win` 构建 Windows x64 安装包，或运行 `bun run package:win:dir` 构建免安装版。供应商配置、项目文件和旧项目迁移说明见[电影工作台指南](docs/film-workspace.md)。

## 许可证与致谢

OhMyFilm 基于 [WhiteTowerAI 的 OhMyGame](https://github.com/WhiteTowerAI/ohmygame)。源代码采用 [Apache License 2.0](LICENSE)，随附的第三方组件保留各自的许可证。
