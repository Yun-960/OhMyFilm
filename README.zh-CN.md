# OhMyFilm 电影工作室

OhMyFilm 是一个本地优先的 AI 电影桌面工作室，同时面向创作者协同制作与**全自动 Agent 代理视频生成**。在一个可便携迁移的项目里，完整覆盖从故事创意、剧本分镜、3D 白模预演、参考图画布、多模型音视频生成，到本地高精度 FFmpeg 剪辑与成片 MP4 导出的全流程。

[English](README.md) · [日本語](README.ja.md) · [电影工作台指南](docs/film-workspace.md) · [外部 Agent 与 MCP 指南](docs/external-agents.md) · [文档索引](docs/README.md)

## 全自动 Agent 代理视频生成

OhMyFilm 为 AI Agent 开放了完整的原生生产接口，无需脆弱的桌面键鼠模拟或识图点击，即可由内置对话面板（`$ohmyfilm-production`）或外部 Agent（**Claude Code**、**Codex**、**Antigravity**、**DeepSeek Harness** 及任意 MCP 客户端）通过本地 **Model Context Protocol (MCP)** 服务（`ohmyfilm-studio`）端到端自主完成成片制作：

1. **自主编剧与分镜拆解** — 根据创意自动起草剧本、拆解场次、镜头、时长、提示词与时间轴字幕，并支持带并发版本保护的单镜头增量更新（`draft_film_storyboard`、`save_film_storyboard`、`update_film_shot`）。
2. **3D 白模预演与空间质检** — 调用内置 3D 模型库与年代场景模板搭建共享布景，控制可动人物替身姿态、视线朝向与走位关键帧（`pose`、`lookAt`、`objectTracks`），通过 BVH 三角网格碰撞、遮挡、视线与水密拓扑检查（`inspect_stage_spatial`、`inspect_stage_model_topology`）把关空间一致性，并直接渲染机位参考图或白模预演视频。
3. **可视化参考画布与断点续跑生成** — 在画布上编排角色设定、场景参考与依赖链批量出图/出视频/出音频任务；自动记录生成历史，并在中断后按回执恢复付费视频任务，避免重复扣费（`list_canvas_jobs`、`resume_canvas_job`）。
4. **高精度本地剪辑、主体跟踪与动态重构图** — 支持精确源帧率/分数帧率（`23.976`、`24`、`29.97`、`59.94`）、全片可变帧率（VFR）识别与独立音画起始偏移保护的无损/逐帧剪辑拼接；支持采样级多音轨旁白/配乐混音与 L-cut/J-cut 跨镜对白桥接（`mix_film_audio`）；内置轻量级流式金字塔光流主体跟踪与多时间点锚点修正（`track_film_subject`，无需外部视觉模型）；支持关键帧动态跟随裁剪与最高 8× 跨画幅动态变焦重构图（`crop_film_video`、`reframe_film_video`，如 16:9 → 9:16 竖屏）。
5. **实时界面协同与无人值守安全护航** — 即使窗口最小化也可主动读写与操控全部六大面板（`get_editor_state`、`switch_panel`、`select_editor_items`、`focus_editor_item`、`capture_editor_panel`、`control_playback`），并通过内容寻址、大媒体零冗余去重的项目级命名检查点实现事务级可逆回滚（`create_project_checkpoint`、`preview_restore_checkpoint`、`restore_project_checkpoint`）。

## 六大协同工作室面板

| 工具栏 | 核心能力 |
| --- | --- |
| **电影（Film）** | 剧本与分镜编辑、多候选素材选片、时间线裁切、全局音轨配置、高精度本地 MP4 导出与时间轴 SRT 字幕。 |
| **3D 白模预演（3D Previs）** | 内置 3D 模型库与精装场景模板、GLB 节点拆分、可动人物姿态与走位动画轨、摄影机关键帧、BVH 网格穿模/视线/拓扑质检与白模视频导出。 |
| **画布（Canvas）** | 无限节点画布，支持提示词、图片/视频/音频/3D 依赖链批量生成、Markdown 文档与结构化表格、自动排版、防丢稿并发保存与可恢复任务队列。 |
| **素材（Assets）** | 统一媒体库与缩略图/元数据查阅、深度引用审计（覆盖电影、画布及项目内 JSON/HTML/文本文件）、重复文件识别与安全可回收空间统计，以及自动更新引用的批量移动、删除与替换。 |
| **代码（Code）** | 项目文件树、语法高亮阅读与编辑、面向大型制作计划文件（最高 8 MiB）的分段按行读取与局部补丁、全文搜索以及只读 Git 变更对比。 |
| **浏览器（Browser）** | 嵌入式桌面浏览器，支持标签页与下载管理，以及面向 Agent 的自动化交互（点击、输入、拖拽、等待元素、工作区受限文件上传与页面截图）。 |

## 核心特点

- **本地优先、项目便携**：剧本、分镜、3D 舞台、画布节点与全部媒体素材均以普通文件存于单一项目目录中，无云端锁定，天然适配 Git 管理与整包归档迁移。
- **多 Agent 与多模型生态**：原生适配 **Claude Code**、**Codex**、**Antigravity** 及通用 MCP 客户端，支持灵活配置各类图片、视频、音频、3D 与文本模型供应商及插件扩展。
- **工业级数据安全**：内容寻址项目检查点按哈希去重存储大视频/图片，恢复流程内嵌自动安全备份与事务回滚，配合并发版本校验与中断生成任务续跑，支撑长时间无人值守制作。
- **中英双语界面**：完整支持简体中文与英文界面切换（**设置 → 语言**）。

## 从创意到成片

1. 新建**电影项目**，编写剧本，或在聊天中用 `$ohmyfilm-production` 将创意拆成场次和镜头。
2. 在**设置 → 供应商**中配置图片、视频和音频模型。利用画布与 3D 白模预演整理参考素材与机位调度，再逐镜头生成或导入候选素材。
3. 如需接入外部 Agent 全自动制作，打开**设置 → MCP 服务器**并复制 **Claude Code**、**Codex**、**Antigravity** 或其他 MCP 客户端的配置命令。
4. 选定候选素材，精细调整镜头剪点、混入旁白与配乐、添加字幕并导出 **1080p MP4**（或自定义帧率成片），成片自动保存到项目素材库。

## 从源码运行

需要 Node.js 22.19 及以上，以及 Bun 1.4.5 及以上。

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

Windows 安装项目依赖后，可双击 [OhMyFilm.cmd](OhMyFilm.cmd) 构建并启动桌面工作台。

运行 `bun run package:win` 构建 Windows x64 安装包，或运行 `bun run package:win:dir` 构建免安装版。

## 相关文档

- [电影工作台指南](docs/film-workspace.md) — 供应商配置、项目文件结构、分镜工作流与旧项目迁移。
- [接入外部 Agent 与 MCP](docs/external-agents.md) — Claude Code、Codex、Antigravity 接入步骤与完整 MCP 工具目录。
- [内置编程与制作 Agent](docs/coding-agents.md) — 在 OhMyFilm 内直接运行自主代理。
- [本地媒体与视频工具](docs/media-tools.md) — 裁切、动态跟随裁剪、变焦重构图、光流跟踪与多轨混音说明。
- [项目检查点与恢复机制](docs/checkpoints.md) — 内容寻址快照、差异预览与事务回滚保护。
- [完整文档索引](docs/README.md) — 模块映射、架构与开发者指南。

## 许可证与致谢

OhMyFilm 基于 [WhiteTowerAI 的 OhMyGame](https://github.com/WhiteTowerAI/ohmygame)。源代码采用 [Apache License 2.0](LICENSE)，随附的第三方组件保留各自的许可证。
