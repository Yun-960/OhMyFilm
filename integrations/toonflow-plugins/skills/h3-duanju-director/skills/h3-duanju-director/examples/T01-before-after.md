# 黄金样例：同一段 T01 的改前 / 改后

> 取用户第04集 T01（0–7s，会客区发语音）。改前是现有流程的真实产出，改后是本技能标准载荷。
> 改后实测：`FAIL 0 / WARN 0`（h3_lint.py，`--duration 7 --aspect 16:9`）。

---

## 一、改前（现有流程原稿，节选）

```
summary: 何秀兰窝在会客区沙发里，举手机贴嘴发语音，越说越得意。
retention_analysis: 保留 <Picture 1> 的脸型、卷发与金饰；把站位迁移到 <Picture 2> 会客区沙发；不迁移纯灰背景；<Picture 3> 只迁移机型与保护壳。
detailed_description: [Shot 1] 中景，35mm，机位平视、斜侧四十五度、A 侧，固定机位；<Picture 1> 窝在 <Picture 2> 的沙发里……
【负面约束】不出现分格画面、九宫格、漫画框线；不出现字幕、水印；屏幕不显示任何可读文字。
```

机检实测（整集 9 段）：**FAIL 27 / WARN 65**，其中每段必中四条：

| 码 | 原因 | 影响 |
|---|---|---|
| H1 FAIL | `summary:` 与内容同一行，字段名不在独立行，六字段识别失败 | 9 段全部"字段集不完整" |
| H8 FAIL | 多出【负面约束】第 7 段 | 破坏官方六字段；"九宫格/分镜"会被当画面词画出来 |
| H13 FAIL | 正文出现"机位""没有""无人""传来" | 词根被直接渲染 |
| H25 WARN | 单镜 7–11 词 | 一镜到底 7s，画面死 |

其余系统性问题：正文全中文（H4）、台词填充 117–143%（H20）、无定格句（H27）、无氛围层（H35）、未声明画幅（H14）、S1 跨段重编（H8/声槽）。

---

## 二、改后（标准载荷，全文）

```
subject_definitions
<Subject 1> is He Xiulan in Picture 1: a fifty-six-year-old East Asian woman, small dark-chestnut curls with grey at the roots, a round full face with deep nasolabial folds and a double chin, a dark-red short-sleeve shirt with a large floral print, a small gold butterfly brooch at the collar, a small sequinned faux-leather shoulder bag, and a thick gold bangle on her right wrist.
<Subject 2> is the reception lounge in Picture 2, used as the space reference: one pale grey sofa facing the viewer, one low table in front of it, one floor lamp at the left wall, and one tall window along the right side.
<Subject 3> is the phone in Picture 3: one black slab touchscreen phone with a dark grey protective case.

summary
reference generation — He Xiulan sinks into the lounge sofa and sends a voice message, talking with her chin up while a group member answers from the phone speaker.

retention_analysis
<Subject 1> (image): fully_preserved — face, curls, shirt print, brooch and gold jewellery retained.
<Subject 2> (image): fully_preserved — sofa, low table, lamp and window retained; the room stays empty of people.
<Subject 3> (image): attribute_transfer — body shape, colour and case only.

detailed_description
Grounded corporate realism, fine film grain, cool grey daylight.
One overcast window light comes from the right rear at 5600 K, hard-edged, laying a pale rim along the sofa back and one long soft shadow across the floor.
Thin dust hangs in the window beam above the low table, visible as a faint column.
A blurred partition edge sits in the near foreground at the lower left, the room behind it falling soft.
The lounge holds one pale grey sofa facing the viewer, one low table at its front and one floor lamp at the left wall; these pieces stay in place for every shot.

[Shot 1] Medium shot, 45-degree side angle, static; <Subject 1> sits deep in the pale grey sofa of <Subject 2>, leaning left, one leg drawn up on the cushion edge, her right hand holding the phone against her chin, her chin lifting; the window light cuts across her right cheek, her left cheek flat in shadow; the sofa and the low table stay unchanged; and the woman with a loud, rising, small-town voice (S1) says at a quick pace: <d>[Chinese] 我在大老板公司！</d>

[Shot 2] At 00:02.700, close-up, slightly high angle, static; <Subject 1> lowers <Subject 3> into her lap, the phone resting flat on her thigh, her right thumb pressing the screen, shoulders sinking back, her jaw shifting once; the window light holds a thin edge along her jaw; the floor lamp stays in place; and a thin, crackling, hurried male voice from the phone speaker (S2) says in an off-screen voiceover: <d>[Chinese] 收到，就去。</d> while her lips remain completely closed.

[Shot 3] At 00:04.200, medium close-up, slightly low angle, the camera sliding forward 10 cm over one second on a rail; <Subject 1> lifts her chin, one eyebrow rising, her mouth corners pulling back, her eyes on <Subject 3>; the window light leaves a pale edge on her right cheekbone; the sofa and the low table stay unchanged; and the woman with a loud, rising, small-town voice (S1) says at a quick pace: <d>[Chinese] 侄子说了算！</d>

[Shot 4] At 00:05.900, close-up, slightly high angle, static; <Subject 1> keeps her chin up, her lower lip pressed flat, her eyelids narrowing to two slits, one slow breath lifting her shoulder edge, the phone still resting on her thigh; the window light stays a pale edge on her right cheekbone, her left cheek flat in shadow; the sofa and the floor lamp stay unchanged, and the movement stops and the picture holds still for the last second.

overall_soundscape
The lounge air carries a low ventilation hum through the whole segment; fabric creaks once as the sofa cushion takes her weight at 1.4 seconds; one thumbnail tap lands on the phone glass at 2.9 seconds; a keyboard clatters somewhere behind the partition; after the last phrase the room settles back into the ventilation hum.

non_diegetic_music
N/A
```

---

## 三、机检结果（改后）

```
[ OK ] H1   六段式字段齐全、顺序正确
[ OK ] H2   [Shot 1] 无时间戳
[ OK ] H3   段时长 7.0s 合规
[ OK ] H37  镜内台词预算合规（3 个台词镜）
[ OK ] H4   正文无中文残留
[ OK ] H5   标签定义 3 个，正文引用 3 个
[ OK ] H6   保留度标记合法
[ OK ] H7   (Sx) 编号顺序正确：[1, 2]
[ OK ] H9   画外声 1 处均带闭口证据
[ OK ] H13  镜行正文词根干净
[ OK ] H16  无禁用运镜
[ OK ] H17  运镜与景别匹配
[ OK ] H18  运镜有变化
[ OK ] H19  位移与变焦未叠加
[ OK ] H20  台词 3句/16字 ≈4.8s，填充 69%，26句/分钟
[ OK ] H21  台词镜全部换嘴切镜（回合制）
[ OK ] H22  道具均有支撑
[ OK ] H23  镜行长度合规（≤75 词）
[ OK ] H24  关键镜行均有维持句
[ OK ] H25  单镜词数 65–73，合计 280 词
[ OK ] H26  开口者 1 人，无同性别冲突
[ OK ] H27  末镜有定格句
[ OK ] H28  空间描述无复数扩建词
[ OK ] H29  无穿过门洞的消除式动作
[ OK ] H30  同框人数与标签引用合规
[ OK ] H31  门窗开闭状态与画外声源动作隔离合规
[ OK ] H32  段内角色位置依托物前后一致
[ OK ] H33  无高危卡死/冻帧物理动作
[ OK ] H35  氛围层齐（光位=有 / 空气=有 / 前景=有）
[ OK ] H14  画幅 16:9（外部声明，prompt 内不写比例）

—— FAIL 0 ｜ WARN 0 ——
```

---

## 四、改了什么（10 条）

1. **字段独占行**：`summary:` 等改为字段名一行、内容另起一行 → H1 从 FAIL 转 OK。
2. **删掉【负面约束】**：分格/九宫格等词不再出现；"不拍文字"改为"屏幕只有冷光"（正向占位）。
3. **正文改英文**：台词仍为中文，包在 `<d>[Chinese]`。
4. **一镜到底 → 四镜**：2.7 / 1.5 / 1.7 / 1.1s，镜数=句数+1（留白段规则）。
5. **台词按 3.3 字/秒重排**：原 33 字塞 7s（143%）→ 拆成 3 句 16 字；余 17 字移到 T02 画外。**每句再按镜内预算卡一遍**（H37）：8 字/2.7s、4 字/1.5s、5 字/1.7s，全部 ≤100%。
6. **加一条画外群友回复**：把"收到/就去"提前到 T01，既补密度又提前埋"有人在响应"。
7. **补氛围三件套**：光位（右后方 5600K）+ 空气（灰尘光柱）+ 前景（虚化隔断）。
8. **补锚点句 + 每镜维持句 + 末镜定格**：`stay unchanged` / `stays in place` / `holds still for the last second`。
9. **词数 35–70**：删掉"微微/反光/亮起"等软词根，改可见事实（`two slits`、`a pale edge`）。
10. **声槽与口型**：S1 固定为大姑、S2 为画外男声；画外用官方公式 + `her lips remain completely closed`。

---

## 五、给下一段的接口（段末状态卡）

```
位置：大姑仍坐沙发深处，身体左倾，右腿搭在扶手上
道具：手机在右手、落在右腿大腿上；包在左肩、包盖扣住
门窗：会客区无门；大厅自动门保持关闭
表情余势：下巴抬着、下唇压平、眼睑收窄
光影：右后方窗光 5600K，右颊亮边、左颊暗部
声音余势：通风低鸣未断，键盘声在隔断后
```
