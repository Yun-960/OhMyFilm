import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { indexPluginPackage } from "../src/daemon/plugin-index.js";
import { LOCAL_TOONFLOW_PUBLISHER } from "../src/shared/film.js";
import type { PluginCategory } from "../src/shared/plugin-manifest.js";

type Workflow = [
  category: PluginCategory,
  support: "native" | "partial" | "settings",
  description: string,
  steps: string,
  limit?: string,
];

const workflows: Record<string, Workflow> = {
  batchGenerateNode: ["workflow", "native", "在资产画布批量运行所选生成节点。", "Open the Asset Canvas. Select independent configured image, video, or audio generation nodes and open Generation Queue. Review the inputs before starting and inspect results per node."],
  modelscopeBalance: ["integration", "partial", "在魔搭官方控制台核对账户余额，使用 OhMyFilm 管理项目生成用量。", "Send the person to the ModelScope account console for their balance. Use Settings → Usage for OhMyFilm job usage. Keep the two figures separate.", "OhMyFilm does not query the Magic Beans balance or read the browser's account session."],
  tmpfilesCurlPublisher: ["integration", "partial", "整理需要交付的项目素材，供明确选择的发布流程使用。", "Locate the project files to deliver. Use the local asset export workflow to prepare copies. Ask for a destination and explicit approval before sending files to an external provider.", "Automatic public temporary hosting is not included."],
  workbuddyConnect: ["integration", "settings", "通过已配置的外部 Agent 或 MCP 连接协作。", "Open Settings → Connections for an explicitly authorized MCP server, or use the project's External Agent integration. Choose a configured connection before starting.", "The Toonflow WorkBuddy QR sign-in and browser session reuse are not implemented."],
  volcengineMediaErase: ["video", "partial", "在本地遮挡指定视频区域，保留原始片段。", "Use mask_film_video_regions on a project media file with the person's rectangles and time windows. Save a separate derivative and inspect the result.", "Local masking does not perform the provider's object removal or inpainting."],
  "html-preview": ["workflow", "native", "在代码工作区安全预览项目 HTML 和 HTM 文件。", "Open the project Code workspace, select the HTML or HTM file, and choose Preview. Use a self-contained HTML document for the most reliable result."],
  shotCostLedger: ["workflow", "native", "估算镜头或试生成的预算，比较候选方案的成本。", "Use estimate_shot_budget with the planned shot durations, attempts and rate. Use compare_shot_trials to compare estimates, and check actual model consumption in Settings → Usage. Keep quotes and actual charges distinct."],
  videoSequenceRunner: ["video", "native", "按选定顺序串行运行画布中的视频生成任务。", "For an approved sequential run, call `generate_canvas_media` with one saved video node at a time in the requested order. Use `list_canvas_jobs` to find jobs and `get_canvas_job` to check a known job's status and errors. When asked to continue a video marked `resumeAvailable`, pass its saved job ID to `resume_canvas_job`. To arrange a manual run, select video nodes in Asset Canvas and use the video-only sequential mode in Generation Queue."],
  freeChatConnect: ["integration", "settings", "使用已授权的 OpenAI 兼容语言模型连接。", "Use Settings → Models to configure and test a compatible provider that the person is authorized to access. Select that model in the composer.", "No free quota, browser-session reuse, or provider account rotation is supplied."],
  shotReview: ["video", "native", "按抽帧、时长和审片记录检查视频候选。", "Use review_film_video on the selected project video. Use compare_film_dialogue only with supplied script and transcript. Record timecodes for fixes and keep provider generation a separate decision."],
  director3dNode: ["3d", "native", "在 3D 白模预演中搭建布景、制作运镜并生成预演片。", "Open Film → 3D Previs. Add people, props and set pieces, set the active shot and camera keyframes, and play the camera track. Export a previs frame or clip to the active shot for review."],
  mediaHistoryNode: ["workflow", "native", "在画布查看项目内的提交记录，筛选状态并导出 CSV。", "Use `list_canvas_jobs` to find submitted Canvas jobs by status, board, or node. Use `get_canvas_job` with the saved job ID to read its latest status, error, or result. If asked to continue a video marked `resumeAvailable`, call `resume_canvas_job` and follow it with `get_canvas_job`. Use `cancel_canvas_job` when asked to stop a Canvas job. For a CSV or provider search, open Asset Canvas → Submission History. Use Settings → Usage for charges and `get_film` for Film shot results."],
  jinmingAudioNode: ["audio", "settings", "通过已配置的语音或音效模型制作镜头音轨。", "Open Film → shot → Audio. Select a configured voice or audio provider. Enter dialogue or cues and generate a candidate. Keep voice, pacing and tone notes with the shot.", "The JinMing local service requires its own connection and is not bundled."],
  jinmingImageNode: ["art", "settings", "通过已配置的图像模型生成项目角色、布景和参考图。", "Open Film → shot → Image or an Image generation node in Asset Canvas. Select a configured image model and add reference assets for character and set continuity.", "The JinMing local image server is not bundled."],
  jinmingVideoNode: ["video", "settings", "使用分镜、首尾帧、镜头候选和已配置的视频模型完成导演链。", "Use Film to plan scenes and shots. Choose approved reference images, configure the video model and shot duration, then generate and select a take.", "This workflow uses OhMyFilm's provider pipeline; JinMing's local host is not bundled."],
  apipathPublicMedia: ["integration", "partial", "准备媒体交付包，并检查远程服务需要的文件和地址。", "Identify the asset for delivery, its owner, and the provider's documented media URL requirements. Prepare a local copy. Use the person's approved upload service only when the intended destination and upload were explicitly requested.", "APIPATH hosting and automatic upload are not included."],
  wlqshipin: ["video", "settings", "提取上一镜尾帧，并交给所选模型用于下一镜生成。", "Extract the final usable frame of the prior take using the Film frame-analysis tools. Select it as a reference for the next shot in Film. For start/end control, choose a model and mode that explicitly support both endpoints."],
  "本地comfyui视频生成": ["video", "partial", "在 ComfyUI 运行自己的工作流，再将生成结果接回电影项目。", "Run the approved workflow in the person's existing ComfyUI instance. Import its generated image or video into the Film shot or Asset Canvas. Record the workflow and model settings with the candidate.", "Arbitrary ComfyUI graphs are not run inside the studio."],
  faceShieldNode: ["video", "partial", "为画布中的素材安排人物遮挡，并保留处理后的项目视频。", "Identify relevant time windows and rectangles for each person. Use mask_film_video_regions to make a new project clip and add it to the canvas for review.", "Automatic face detection and tracking are not available in this adapter."],
  faceShield: ["video", "partial", "按时间段和矩形区域遮挡视频中的人物。", "Use mask_film_video_regions with the project clip, time windows, and rectangles. Review before exporting.", "The adapter requires the person to specify regions and timings."],
  extscriptEpisodes: ["story", "partial", "在代码工作区按集浏览剧本，并按需导出每集文本。", "Open a TXT, Markdown or Fountain screenplay with numbered episode headings in the Code workspace. Use Script episodes to preview each episode, or use split_film_episodes to save selected episode text in the project.", "The workflow uses the project source editor and does not load the upstream standalone rich editor or its format."],
  videoUpscale: ["video", "partial", "在本地调整视频分辨率，保留原始素材。", "Use resize_film_video on the project video and specify the target dimensions. Inspect for stretching, artifacts or lost detail before choosing the derivative.", "FFmpeg resize does not recover detail with an AI super-resolution model."],
  shanmaoMergeExport: ["video", "native", "选定有序镜头并合并导出成片。", "Use Film's ordered shots and selected takes for Export. For standalone project clips outside the sequence, use join_film_clips with an explicit ordered list."],
  shanmaoBatchGenerate: ["workflow", "native", "在画布内对成组的生成节点运行批量任务。", "Create or select independent media generation nodes in Asset Canvas. Review provider, source and prompt for each node, then open Generation Queue. Use Sequential when provider capacity is limited."],
  characterStylingNode: ["art", "settings", "保留角色参考图，通过图像编辑生成不同服装和造型。", "Choose an approved character reference in the image editor. Describe only the intended wardrobe, styling or makeup change, keep identity and framing fixed in the prompt, then compare generated candidates."],
  stickyNote: ["workflow", "native", "在资产画布用文字备注整理拍摄与分镜任务。", "Add a text node to the asset canvas. Give it a short task or shot label and position it near the associated items. Use separate notes for decisions and pending changes."],
  textSplit: ["story", "native", "保留剧本文本顺序，按段落或分集整理到项目。", "Read the project document and split on the intended episode headings or paragraph boundaries. Preserve paragraph ordering and dialogue. Use split_film_episodes for recognized screenplay/episode headings."],
  batchConnect: ["workflow", "partial", "在资产画布把多个选中的节点一次连接到目标参考输入。", "Select the source nodes and the destination in Asset Canvas. Right-click the destination and choose Connect selected references here. Undo reverts the batch as one change.", "The native action attaches compatible sources to one destination. Arbitrary grid pairing is not included."],
  batchDownload: ["workflow", "partial", "整理需要交付的项目生成素材并导出。", "Select the project media for delivery and use Film export or asset file export where available. Keep original files and note their order.", "Bulk fetch from arbitrary external URLs is not included."],
  batchRun: ["workflow", "native", "在画布批量运行独立生成任务，并保留逐项结果。", "Select multiple independent media generator nodes and use Asset Canvas Generation Queue. Choose sequential or bounded parallel processing. Review completed and failed items per node."],
  composeCinematicPrompt: ["design", "native", "把剧情意图拆成主体动作、机位、光线、运镜和构图。", "Use the film-video-direction Skill. Build a focused prompt with the subject, decisive action, camera, framing, light, duration, and continuity constraints. Adapt language and supported controls to the selected model."],
  deleteTool: ["workflow", "partial", "通过项目文件管理清理明确选定的文件。", "Use the Code workspace file explorer to locate the project's exact path. Confirm the intended file in the existing Delete action. Review references before removing any asset.", "The original tool's enhanced batch or cross-directory deletion is not included."],
  depthCaptureNode: ["3d", "partial", "在白模舞台用视频参考复现主要动作和机位变化。", "Review keyframes from the reference video. Stage the characters and props in Film → 3D Previs and keyframe the relevant movement and camera. Compare playback to the reference.", "Automatic depth estimation and motion-capture inference are not included."],
  novelToTxt: ["story", "partial", "将小说文件转换为项目中的 TXT 或 Markdown。", "Use convert_film_source_text with a project-relative DOCX, EPUB, KEPUB, UTF-8 TXT, Markdown, HTML, XHTML or FB2 file. Save a new TXT or Markdown copy and inspect it before developing a script.", "PDF, OCR, DRM and MOBI are outside the native converter."],
  webEpisodeEditorProNode: ["video", "partial", "在电影工作区选片、裁剪、处理音频和字幕并导出。", "Use Film to order scenes and shots, select takes, trim clips, and review subtitles and sound. Export the sequence using the native Film export workflow.", "This uses the native Film editor; the upstream multitrack editor is not loaded."],
  videoComposer: ["video", "native", "按指定顺序拼接本地视频，并把成片保存在项目内。", "Use join_film_clips with the ordered project-relative clip paths and a new output name. Review the cut and the output audio."],
};

const chineseWorkflows: Record<string, [steps: string, limit?: string]> = {
  batchGenerateNode: ["在资产画布选中已配置的图像、视频或音频生成节点，打开「生成队列」。确认输入、模型和运行顺序后开始，结束后查看每个节点的结果。"],
  modelscopeBalance: ["在魔搭账户控制台查询魔粒余额，在 OhMyFilm 的「设置 → 用量」查看工作室消耗。两处记录分别核对。", "魔粒余额由魔搭控制台提供。"],
  tmpfilesCurlPublisher: ["确认要交付的项目文件，通过素材导出准备副本。先确定发布平台和目标地址，再按该平台的流程上传。", "本地工作流可准备交付文件，公网临时托管需另行选择服务。"],
  workbuddyConnect: ["在「设置 → 连接」选择已授权的 MCP 服务，或在项目中使用已经配置的外部智能体。启动工作前确认使用哪个连接。", "此入口通过 MCP 或外部智能体协作，WorkBuddy 扫码登录需在原服务完成。"],
  volcengineMediaErase: ["选中项目中的视频，确定每个需要遮挡的时间范围和矩形区域。生成副本并逐段复看。", "本地工具提供矩形遮挡。物体擦除或补全画面需使用对应服务。"],
  "html-preview": ["在代码工作区打开项目中的 HTML 或 HTM 文件，再选择「预览」。可检查页面排版和项目内关联的样式与图片。"],
  shotCostLedger: ["录入镜头时长、尝试次数和计费单价，按镜头估算预算，再对照「设置 → 用量」核对实际消耗。"],
  videoSequenceRunner: ["在用户确认的顺序内，每次用 `generate_canvas_media` 运行一个已保存的视频节点。用 `list_canvas_jobs` 查找任务，用 `get_canvas_job` 核对单条任务的状态和失败原因。用户要求续查且任务标有 `resumeAvailable` 时，使用保存的任务 ID 调用 `resume_canvas_job`。需要手动排队时，在资产画布选中视频节点，打开「生成队列」，选择「仅视频」和「串行」。"],
  freeChatConnect: ["在「设置 → 服务商」添加已获授权的 OpenAI 兼容服务，保存并启用模型，再从对话模型选单选择它。", "模型的使用额度与权限由所配置的服务商决定。"],
  shotReview: ["选定项目视频，核对抽帧、时长与声音。提供剧本和转录文本后可比较对白，并记录需要返工的时间码。"],
  director3dNode: ["在电影项目进入「3D 白模预演」。布置人物与道具，选择当前镜头并添加摄像机关键帧。播放查看运镜，再把预演图或片段保存到该镜头。"],
  mediaHistoryNode: ["用 `list_canvas_jobs` 按状态、画布或节点查询画布任务。使用保存的任务 ID 调用 `get_canvas_job` 查看单条任务的状态、失败原因或结果。用户要求续查且视频任务标有 `resumeAvailable` 时，调用 `resume_canvas_job`，再用 `get_canvas_job` 跟踪。用户要求停止画布任务时，调用 `cancel_canvas_job`。需要按服务商搜索或导出 CSV 时，打开「资产画布 → 提交历史」。用「设置 → 用量」核对费用，用 `get_film` 查看电影镜头结果。"],
  jinmingAudioNode: ["打开镜头的音频生成入口，选择已配置的语音或音效模型，填写对白或声音提示词，再生成并比较候选音轨。", "JinMing 本地服务需单独配置。"],
  jinmingImageNode: ["打开镜头的图像生成入口，或在画布创建图像生成节点。选择已配置的图像模型，添加参考图后生成角色、布景或分镜候选。", "JinMing 本地图像服务需单独配置。"],
  jinmingVideoNode: ["在电影工作区规划场次和镜头，选择批准的参考帧，设置视频模型与时长，再生成并挑选镜头候选。", "此流程使用 OhMyFilm 已配置的生成服务。JinMing 本地服务需单独配置。"],
  apipathPublicMedia: ["找出需要发布的素材，核对服务要求的格式、大小和地址。保留本地交付副本，确认上传目标后使用已授权的发布服务。", "此入口用于整理交付素材，APIPATH 托管需在对应服务完成。"],
  wlqshipin: ["从上一镜提取最后一张可用画面，并将它选为下一镜的参考图。需要指定首帧和尾帧时，选择支持首尾帧的模型与生成模式。"],
  "本地comfyui视频生成": ["在自己的 ComfyUI 实例运行工作流，把生成的图像或视频导入电影镜头或资产画布，并记录模型与工作流设置。", "ComfyUI 工作流在 ComfyUI 中执行，OhMyFilm 接收生成结果。"],
  faceShieldNode: ["标记人物出现的时间范围和矩形区域，生成遮挡后的项目视频，再放回资产画布或镜头中复看。", "遮挡随手动标记的范围生效。自动追踪需使用相应工具。"],
  faceShield: ["在项目视频中标记需要遮挡的人脸范围，为每个范围指定起止时间和矩形区域。先复看处理后的副本，再决定是否用于成片。", "此工作流使用手动区域和时间段。"],
  extscriptEpisodes: ["在代码工作区打开带分集标题的 TXT、Markdown 或 Fountain 文件，从「剧本分集」逐集检查。需要拆成独立文件时，在项目内导出所选分集。", "分集保存在项目可编辑的文本中。"],
  videoUpscale: ["指定项目视频和目标宽高，生成调整分辨率的副本。复查画面比例、黑边和清晰度后再用作候选。", "本地缩放使用 FFmpeg。AI 细节重建需使用超分模型。"],
  shanmaoMergeExport: ["按剧本顺序编排镜头并选好候选，使用电影工作区的「导出」。仅拼接本地文件时，先列出准确的片段顺序。"],
  shanmaoBatchGenerate: ["在画布创建或选中多个生成节点，核对每个节点的模型、参考素材和提示词，再通过「生成队列」运行。并发有限时选择串行。"],
  characterStylingNode: ["在图像编辑里选用已确认的角色参考图，描述要更换的服装、妆造或配件，保留角色身份和构图，再并排对比候选。"],
  stickyNote: ["在资产画布添加文本节点，用短句记录镜头待办、导演决定或交接事项，把便签放到相关镜头旁。"],
  textSplit: ["在项目内读取剧本，按分集标题或段落切分，保持原顺序和对白完整。带编号分集标题的文件可以从「剧本分集」浏览。"],
  batchConnect: ["同时选中参考来源节点和目标节点，右键目标，选择「将选中的节点连接为参考」。可以一次撤销本批连接。", "此操作将多个兼容来源连到一个目标。多行多列之间的连线可逐组完成。"],
  batchDownload: ["选定要交付的项目素材，选择素材导出或电影导出，保留文件名称与镜头次序。", "导出使用项目中的素材。网络文件需先通过授权渠道取得。"],
  batchRun: ["选中多个生成节点，打开资产画布的「生成队列」。选择串行或限量并行方式，查看逐项完成、失败和重试状态。"],
  composeCinematicPrompt: ["先明确叙事目标，再写出主体动作、机位、焦段或景别、光线、时长和连续性要求。根据所选模型和参考素材调整提示词。"],
  deleteTool: ["在代码工作区文件管理器定位到确切的项目文件，检查引用后通过「删除」确认操作。", "清理动作在当前项目文件管理器完成。"],
  depthCaptureNode: ["从参考视频挑选关键姿态和机位，在电影项目的 3D 白模预演里放置人物、道具和摄像机，手动排走位与运镜并对照片段。", "此工作流用于手动预演。自动深度估计与动作捕捉需配合对应模型。"],
  novelToTxt: ["选择项目内的 DOCX、EPUB、KEPUB、UTF-8 TXT、Markdown、HTML、XHTML 或 FB2 文件，提取正文并保存为新的 TXT 或 Markdown。改编前核对章节和排版。", "受保护的电子书、MOBI、PDF 和扫描图片需先转换成可读文本。"],
  webEpisodeEditorProNode: ["在电影工作区排列场次和镜头，挑选素材、裁剪片段并检查字幕和音轨，最后导出序列。", "此工作流使用 OhMyFilm 的镜头序列编辑器。"],
  videoComposer: ["按明确的播放次序列出项目内的片段，设置新的输出文件名，拼接后检查各处切点和音频。"],
};

interface DownloadRow {
  Page: number;
  Position: number;
  Name: string;
  Id: string;
  Type: string;
  Version: string;
  File: string | null;
  Verified: boolean;
  Sha256?: string;
  EmbeddedVersion?: string;
}

const source = path.resolve(".runtime", "toonflow-market-downloads");
const destination = path.resolve(".runtime", "toonflow-plugins");
const verifiedDirectory = await realpath(path.join(source, "verified"));
const { Rows } = JSON.parse(await readFile(path.join(verifiedDirectory, "verification.json"), "utf8")) as { Rows: DownloadRow[] };
const receipts = [];

for (const row of Rows) {
  if (row.Type === "技能" || !row.Verified || !row.File) continue;
  if (!Object.hasOwn(workflows, row.Id)) throw new Error(`No native workflow mapping for ${row.Id}`);
  const [category, support, description, steps, limit] = workflows[row.Id]!;
  if (!Object.hasOwn(chineseWorkflows, row.Id)) throw new Error(`No Chinese workflow description for ${row.Id}`);
  const [chineseSteps, chineseLimit] = chineseWorkflows[row.Id]!;
  const packagePath = await realpath(path.resolve(source, row.File));
  const relative = path.relative(verifiedDirectory, packagePath);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === "..") throw new Error("Unexpected Toonflow package path");
  const sha256 = createHash("sha256").update(await readFile(packagePath)).digest("hex");
  if (sha256 !== row.Sha256) throw new Error(`Package checksum changed: ${row.Name}`);
  const slug = row.Id === "本地comfyui视频生成" ? "comfyui" : row.Id.replace(/([a-z\d])([A-Z])/g, "$1-$2").toLowerCase();
  const name = `workflow-${slug}`;
  const id = `${LOCAL_TOONFLOW_PUBLISHER}/${name}`;
  const version = (row.EmbeddedVersion || row.Version).replace(/^v/, "");
  const root = path.join(destination, "workflows", name);
  const definition = path.join(root, "skills", name);
  const manifestDirectory = path.join(root, ".ohmygame-plugin");
  const localesDirectory = path.join(root, "locales");
  await mkdir(definition, { recursive: true });
  await mkdir(manifestDirectory, { recursive: true });
  await mkdir(localesDirectory, { recursive: true });
  await writeFile(path.join(definition, "SKILL.md"), [
    "---",
    `name: ${name}`,
    `description: ${JSON.stringify(steps)}`,
    "---",
    "",
    `# ${row.Name}`,
    "",
    steps,
    ...(limit ? ["", limit] : []),
    "",
    "Use OhMyFilm project files, native tools and providers that the person has configured. Preserve the source media. Ask before sending files outside the project or starting a billable generation the person did not request.",
    "",
  ].join("\n"));
  await writeFile(path.join(definition, "SKILL.zh-CN.md"), [
    `# ${row.Name}`,
    "",
    description,
    "",
    "## 使用方法",
    "",
    chineseSteps,
    ...(chineseLimit ? ["", chineseLimit] : []),
    "",
  ].join("\n"));
  const supportLabel = { native: "原生工作流", partial: "部分能力", settings: "需要配置" }[support];
  const englishSupport = { native: "Native workflow", partial: "Partial support", settings: "Configuration required" }[support];
  const englishExample = `Apply the ${row.Name} workflow to this film project.`;
  await writeFile(path.join(localesDirectory, "en.json"), JSON.stringify({
    description: steps,
    details: `Toonflow · ${englishSupport}\n\n${steps}${limit ? `\n\n${limit}` : ""}`,
    example: englishExample,
  }, null, 2) + "\n");
  await writeFile(path.join(localesDirectory, "zh-CN.json"), JSON.stringify({
    description,
    details: `Toonflow ${row.Type} · ${supportLabel}\n\n${chineseSteps}${chineseLimit ? `\n\n${chineseLimit}` : ""}`,
    example: `在当前电影项目使用「${row.Name}」工作流。`,
    [`skill.${name}.description`]: description,
  }, null, 2) + "\n");
  const manifest = {
    id, version, engines: { "ohmygame-api": "^2.5.0" }, displayName: row.Name, description: "%description%",
    longDescription: "%details%",
    appliesTo: ["film"],
    activation: "project",
    categories: [category],
    keywords: ["Toonflow"],
    examples: ["%example%"],
    links: { homepage: "https://api.toonflow.net/console/plugIn" },
    contributes: { skills: "./skills/" },
  };
  await writeFile(path.join(manifestDirectory, "plugin.json"), JSON.stringify(manifest, null, 2) + "\n");
  const checked = await indexPluginPackage(root);
  if (!checked.ok) throw new Error(`${id}: ${JSON.stringify(checked.issues)}`);
  receipts.push({ Page: row.Page, Position: row.Position, Name: row.Name, Type: row.Type, Id: id, SourceId: row.Id, Support: support, Description: description, Limit: limit, Sha256: sha256 });
}

await writeFile(path.join(destination, "workflows-receipts.json"), JSON.stringify(receipts, null, 2) + "\n");
console.log(`Prepared ${receipts.length} Toonflow workflows for OhMyFilm.`);
