# 07 · 六段式编译：字段、镜行、台词、画外声

> 官方 `base-en` / `ref-en` 要求正文英文。本技能采用**双轨制**：中文只用于人看的导演稿，进载荷的只有英文。

---

## 一、双轨制（解决"看不懂英文稿"和"中文正文降遵循度"）

| 文件 | 语言 | 给谁 | 进载荷 |
|---|---|---|---|
| `T01_导演稿.zh.md` | 中文，逐镜说明 + 台词原文 | 编剧/客户/自审 | ❌ |
| `T01_载荷.txt` | 英文六段式，`<d>` 内中文台词 | H3 | ✅ |
| `T01_对照.md` | 中英逐句对照（可选） | 校对 | ❌ |

**生成顺序**：先写好中文导演稿（人确认剧情/表演/台词）→ 再编译英文载荷 → 机检。
**禁止**：把中文注释、`【负面约束】`、`备注` 塞进载荷。
**稿首索引行**：中文导演稿稿首可写一行 `参考图=C01、S01、P01，{画幅}`，供人核对本段挂载；此行只留导演稿，不进英文载荷。

---

## 二、六个字段（字段名独占一行）

```
subject_definitions
（内容另起行）

summary
（内容）

retention_analysis
（内容）

detailed_description
（内容）

overall_soundscape
（内容）

non_diegetic_music
（内容）
```

> **机检命门**：`split_sections()` 只认"字段名单独成行"。写成 `summary: 内容` 会被判"字段集不完整"（H1 FAIL）。这是上一版整集 9 段全 FAIL 的根因。

---

## 三、逐字段写法

### 3.1 `subject_definitions`

```
<Subject 1> is the woman in Picture 1: a fifty-six-year-old East Asian woman, small dark-chestnut curls with grey at the roots, a round full face with deep nasolabial folds and a double chin, a dark-red short-sleeve shirt with a large floral print, a small gold butterfly brooch at the collar, a small sequinned faux-leather shoulder bag, and a thick gold bangle on her right wrist.
<Subject 2> is the reception lounge in Picture 2, used as the space reference: one pale grey sofa facing the viewer, one low table in front of it, one floor lamp at the left wall, and one tall window along the right side.
<Subject 3> is the phone in Picture 3: one black slab touchscreen phone with a dark grey protective case.
```

- 每个 `<Subject N>` 必须**在正文被引用**，否则白占 9 图额度（H5 WARN）。
- 定义写**可见外观**：发/脸/服装/体态/饰品/随身物。不写性格、身世、声纹、心理。
- 场景定义写"作为空间参考 + 3–5 件单数家具"，不写材质清单（写了尺度膨胀）。
- 道具定义写"小写名词 + 颜色 + 材质 + 状态"。

### 3.2 `summary`

```
reference generation — the woman sinks into the lounge sofa and sends a voice message, talking with her chin up while a group member answers from the phone speaker.
```

- 段首任务前缀：`reference generation`（Ref2VA）/ `keyframe completion`（首尾帧）/ `video continuation`（续写）。
- 后接 1–2 句"本段发生了什么"，不引入新标签。

### 3.3 `retention_analysis`

```
<Subject 1> (image): fully_preserved — face, curls, shirt print, brooch and gold jewellery retained.
<Subject 2> (image): fully_preserved — sofa, low table, lamp and window retained; the room stays empty of people.
<Subject 3> (image): attribute_transfer — body shape, colour and case only.
```

- 合法值（不许自造）：画面 `fully_preserved / partially_preserved / attribute_transfer / weak_reference`；音频 `fully_copy / partially_copy / reference / weak_reference`。
- **段内有开门/关门/换衣**：场景必须 `partially_preserved`，否则会分裂成"双扇门"。
- 这里不写 `(Sx)`。

### 3.4 `detailed_description`（主体）

**结构（Ref2VA）**：风格句 → 光位句 → 空气句 → 前景句 → 空间锚点句 → `[Shot 1]` …

```
Grounded corporate realism, fine film grain, cool grey daylight.
One overcast window light comes from the right rear at 5600 K, hard-edged, laying a pale rim along the sofa back and one long soft shadow across the floor.
Thin dust hangs in the window beam above the low table, visible as a faint column.
A blurred partition edge sits in the near foreground at the lower left, the room behind it falling soft.
The lounge holds one pale grey sofa facing the viewer, one low table at its front and one floor lamp at the left wall; these pieces stay in place for every shot.

[Shot 1] Medium shot, 45-degree side angle, static; <Subject 1> sits deep in the pale grey sofa of <Subject 2>, leaning left, one leg drawn up on the cushion edge, her right hand holding the phone against her chin, her chin lifting; the window light cuts across her right cheek, her left cheek flat in shadow; the sofa and the low table stay unchanged; and the woman with a clear, brisk voice (S1) says at a quick pace: <d>[Chinese] （台词原文逐字填入）</d>
```

**镜行头八档（四轴整行取齐，不逐轴拼）**

| 档 | 景别 | 机位 | 运镜 | H3 写法 |
|---|---|---|---|---|
| 定场 | 全景/中全景 | 侧45°×平视/微俯 | 缓横移 | `Wide shot, 45-degree side angle, the camera sliding sideways 10 cm over three seconds on a rail` |
| 常规对话 | 中景/中近 | 侧45°×平视 | 固定 | `Medium shot, 45-degree side angle, static` |
| 过肩 | 中近 | 过肩×平视 | 固定 | `Medium shot from behind her left shoulder, 45-degree side angle, static` |
| 情绪逼近 | 近景 | 带角度×微仰 | 缓推 | `Medium close-up, slightly low angle, the camera sliding forward 10 cm over two seconds on a rail` |
| 情绪爆点 | 特写 | 微俯/微仰 | 固定 | `Close-up, slightly high angle, static` |
| 权力顶点 | 中景/全景 | 大角度 | 升降 | 降级为 `slightly low angle` / `slightly high angle` |
| 动作主体 | 全景/中景 | 低机位 | 跟拍 | `Medium shot, side angle, hand-held, the camera jolts once` |
| 细节插入 | 特写/微距 | 俯拍/平视 | 固定 | `Insert close-up, top-down angle, static` |

**纪律**：

- 焦段/景深是设计意图，**不进载荷**（`85mm`、`F1.4` 会被当工程词）。
- 推拉必须"距离 + 时长 + 轨道"；禁升格/急推/滑动变焦/摇臂。
- 切镜只用官方短语：`the camera cuts to` / `the shot cuts to` / `the shot transitions to` / `the shot changes to` / `the shot switches to`。
- 时间戳：首镜无；后续 `[Shot N] At 00:04.300,` 严格递增且 < 段时长。
- 第 1 镜必须有具名主体；禁"X 与 Y 同框"并列句。

**每镜三件套**：一个主角动作（≤70 词）+ 一处光/空气短语 + 一句正向维持句。
**末镜**必加：`the movement stops and the picture holds still for the last second.`

### 3.5 台词（写在镜末）

```
and the woman with a loud, rising, small-town voice (S1) says at a quick pace: <d>[Chinese] 我侄子说了算！</d>
```

- 语气**写在 `<d>` 外面**（英文）。`<d>` 内只有语言标签 + 台词原文。
- 首次开口给足：pitch / timbre / rate / accent。
- 一镜一句；两句必被挤到下一镜。
- 台词跨切点：切点加 `<scenetrans>` + `her voice runs straight through the cut without a break.`
- 段尾被截断：`</d><cutoff>`，紧贴，不补省略号。

**装配顺序：先定时长，再定字，不是写完再往里塞**

1. 画时间轴：`Shot 1` 0 → 切点 A，`Shot 2` 切点 A → 切点 B，`Shot 3` 切点 B → 段长。
2. **末镜先扣定格秒**（`for the last second` = 1s，`half second` = 0.5s），扣完剩下才是台词预算。
3. 每个台词镜：字数 ÷ 3.3 ≤ 该镜预算。超了只有三条路——切点提前、减字、整段加长。
4. **段级填充率是结果，不是依据**。段平均 78%、末镜塞到 208%，成片照样把后半句裁掉。

实测反例：7s 段，末镜 `00:04.400` 起只有 2.6s，扣定格 1s 剩 1.6s，塞 11 字（需 3.33s）= 208%，必裁。改成 8s 段、切点 `00:02.800 / 00:04.000`、末镜 4s 含 0.5s 定格，同样 11 字降到 95%（偏赶但可用）；句子压到 10 字就是 87%，舒服。机检由 **H37** 管这件事。

**按帧换算（24fps，一帧 41.7ms）**

1 字 ≈ 0.303s ≈ **7.27 帧**。直接查：

| 字数 | 需要帧 | 需要时长 |
|---|---|---|
| 4 | 30 | 1.25s |
| 6 | 44 | 1.83s |
| 8 | 59 | 2.46s |
| 10 | 73 | 3.04s |
| 11 | 80 | 3.33s |
| 14 | 102 | 4.25s |

`镜内可用帧 = 镜帧数 − 定格帧`，定格 1s 就是 24 帧、0.5s 是 12 帧。比如末镜 4.0s（96 帧）含 0.5s 定格 → 可用 84 帧 → 最多 11 字。

30fps 就把上表乘 1.25（1 字 9.09 帧）；25fps 乘 1.04。机检带 `--fps` 会自动按你的帧率算，并给出每镜切点等于第几帧（H38）。

### 3.6 画外声（官方公式，缺一项口型就压不住）

```
and a thin, crackling, hurried male voice from the phone speaker (S2) says in an off-screen voiceover: <d>[Chinese] 收到，这就去。</d> while her lips remain completely closed.
```

- 三要素：固定短语 + `(Sx)` + 闭口证据。
- 画外角色**不要**写 `<Subject N>` 标签（会被画进画面）。

### 3.7 `overall_soundscape`

```
The lounge air carries a low ventilation hum through the whole segment; fabric creaks once as the sofa cushion takes her weight at 1.4 seconds; one thumbnail tap lands on the phone at 2.9 seconds; a keyboard clatters somewhere behind the partition.
```

- 只写环境音、物理音、非语言人声（脚步/布料/呼吸/群杂）。
- **不含台词、不含 BGM**。

### 3.8 `non_diegetic_music`

- 只写 BGM：乐器/速度/进入退出。
- 没有就写 `N/A`（不要留空、不要写"无"）。

---

## 四、禁令的三种去处（替代第 7 字段）

| 原始禁令 | 错误做法 | 正确做法 |
|---|---|---|
| 不出现分格/九宫格 | 写进正文或独立段 | 删；画面本身就是单帧连续镜头 |
| 不出现字幕/水印 | 写 `no subtitle` | 删；平台不加字幕即成立 |
| 不出现多余手指 | 写 `no extra fingers` | 避开手部特写/递接，改放置式动作 |
| 屏幕不要出现文字 | 写 `no text on screen` | 写"屏幕只有均匀冷光"，并改画外声 |
| 不要笑 | 写 `don't smile` | `her mouth stays flat` |
| 不要越轴 | 写 `don't cross the line` | `The camera stays on the same side of them throughout; she is on the left, he is on the right.` |

> 平台真支持 `negative_prompt` 的，另存 `negatives.json` 旁挂，**不进六字段**。

---

## 五、常见错法对照

| 错 | 机检 | 正 |
|---|---|---|
| `summary: xxx` 同行 | H1 FAIL | 字段名独占行 |
| `【负面约束】` 独立段 | H1 FAIL + H8 FAIL | 删/正向化 |
| 中文正文 | H4 WARN | 英文正文 |
| `机位平视` 写在正文 | H13 FAIL（硬词根） | 移到分号前 |
| `没有/无人/传来` | H13 FAIL | 写存在的物、声源动作 |
| 一镜 95 词 | H23 WARN | 砍到 ≤70 |
| 单镜 9 词 | H25 WARN | 补人物+位置+动作 |
| 缺定格句 | H27 WARN | 末镜补固定句 |
| 缺氛围 | H35 WARN | 补光位/空气/前景 |
| 未声明画幅 | H14 WARN | 载荷写 `aspect_ratio` |
