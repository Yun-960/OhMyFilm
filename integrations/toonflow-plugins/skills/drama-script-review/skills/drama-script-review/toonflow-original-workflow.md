---
name: drama-script-review
description: Review a Chinese short-drama or AI comic-drama script for mainland Chinese content compliance (174 script-applicable rules). Use when the user asks to 审短剧、审剧本、合规审查、短剧审核, or to check a script against Chinese short-drama and short-video content rules. Enforces an input gate, builds a plot skeleton for multi-episode scripts, reviews whole-series rules (W01–W09) first and per-episode rules (S01–S16) second on demand via short checklists, re-checks findings against the plot skeleton, and outputs a verbatim-quoted Chinese compliance report. Not for story quality, pacing, hook scoring, or rewriting the script.
metadata:
  version: "1.0.0"
  displayName: 短剧剧本合规审查
  author: QAyong
  github: https://github.com/QAyong/drama-script-review
---

# Review a short drama for compliance

Review the supplied script as written. Do not rewrite the script into another format. Judge compliance only. Pacing, hooks, typos, and whether a scene is satisfying are not findings.

The output language is Chinese. Do not assign `必须改`, `建议改`, or `无法判断`.

Judge only under the mainland-Chinese short-drama and short-video rules already in this skill. Do not apply another country's platform standard, and do not add a finding because a scene feels unsuitable for the internet. Fantasy, ghosts, and revenge are not exempt. This stance does not make an unopened rule applicable.

## Gate: Check input before starting

Before Step 0 or Step 1, check whether the input contains readable script text.

- **Missing script body / unreadable file / only a one-line idea**: Stop immediately. Output only a short gap list (what is missing and what the user needs to supply) and wait. Do not guess or review.
- **Partial script (e.g. only episodes 1–10) or missing title/synopsis**: Continue, and record a scope declaration in output notes (e.g. `仅审前10集，未完结结局不作脑补` or `无剧名简介，W09 未适用`).
- **Very long script exceeding context**: Review in explicit episode batches and declare the covered range rather than silently skipping episodes.

## Workflow

Do not read `references/series/` or `references/rules/` before the matching checklist selects them.

### Step 0: Plot skeleton (for scripts with more than 3 episodes)

- **1–3 episodes (short excerpt or single-episode script)**: Skip Step 0 and proceed directly to Steps 1–4 using the supplied script text as the plot map.
- **More than 3 episodes**: Read [references/skeleton-template.md](references/skeleton-template.md), then read the script (in batches of ~10 episodes for long scripts) to build a concise plot skeleton before Step 1. Answer only who acts, how the plot is staged, where things stand, and which episodes to reopen. Keep concrete actions and the script's own terms. Do not sort the skeleton into `W` categories, do not label sections with rule IDs, and do not pre-decide which checklist items match. State an unresolved ending if the script is partial.

### Step 1: Review whole-series skeleton

Read [references/series-checklist.md](references/series-checklist.md) once alongside the title/synopsis (if provided) and the plot skeleton (or the short 1–3 episode script). Select every applicable W item (`W01`–`W09`) here. Match trigger signals to the through-line, character arc, ending, worldview, repeated payoff, or title/synopsis. The checklist description is not a finding, and neither is the skeleton.

For each selected `Wxx`, read `references/series/Wxx.md` and no other file in `references/series/`. For every candidate match, go back to the original script text to copy a verbatim quote.

Do not start Step 2 until Step 1 is finished.

### Step 2: Review each episode

Review each episode independently in order.

For each episode, read [references/short-checklist.md](references/short-checklist.md) once. Select every applicable S item (`S01`–`S16`) whose trigger signals match that episode's dialogue, written action, props, character behavior, or plot result. For each selected `Sxx`, read `references/rules/Sxx.md` and no other file in `references/rules/`.

Keep the whole-series pass (`W01`–`W09`) and per-episode pass (`S01`–`S16`) separate.

### Step 3: Re-review findings against the plot skeleton

Do this once after Steps 1 and 2 are complete, before writing the final report. Do not re-read either checklist or open any new `Wxx` / `Sxx` file. Do not add findings.

Review every candidate finding against the plot skeleton (or the 1–3 episode script): who did it, which stage it sits in, and whether a later stage changes it. Then keep it, fix its quote, or drop it:

- **Keep** only when the quote itself states every fact used in `命中依据`, and the plot shows that fact is the through-line, stage outcome, or repeated pattern the rule is about. A whole-series finding must be true of the plot as a whole, not of one detached line.
- **Fix the quote** when the plot shows the event happened, but the quoted line does not state it. Reopen that episode and replace the quote with verbatim lines that state the event. Do not paraphrase. If those lines still do not meet the rule, drop the finding.
- **Drop** when the quote is only a character-sheet label, a single shot, or a later consequence not supported by the plot. Remove the finding and note the dropped check briefly in `审查说明`. Do not recast it under another rule.

Genre is not a reason to drop or keep. A ghost story is not exempt, and one horror shot is not a through-line just because a rule mentions horror.

### Step 4: Verification and delivery

Before outputting the report, verify every finding satisfies all 5 checks:
1. **Verbatim quote**: `剧本引文` is copied verbatim from the supplied script (no paraphrasing).
2. **Valid rule ID**: `规则来源` uses a real, active rule ID from an opened `Wxx.md` / `Sxx.md` file (or one of the three questions in `references/series/W01.md`).
3. **Verbatim rule text**: `规则来源` and `规则原文` are copied verbatim from that opened rule file—never paraphrase or recall rules from memory.
4. **No cross-layer duplicates**: Remove duplicate quotes across whole-series and per-episode findings.
5. **Zero forbidden labels**: Output contains none of `必须改`, `建议改`, or `无法判断`, and no severity tags or story-quality commentary.

## Evidence & completion contract

- **What counts as a match**: Every finding needs `定位来源` (episode/scene), a verbatim `剧本引文`, `规则来源` (source document + rule ID), verbatim `规则原文` copied from the opened rule file, and a one-sentence `命中依据` linking the quote to the rule. No verbatim quote, no finding. Weak matches or items lacking context go to `待核事项`, never to findings.
- **Reject shortcuts**: Use the checklists only to select rule files, and establish findings against the opened rule text and the original script. Apply the same rules to power fantasies and revenge stories.

## Output

Output the Chinese compliance report using the following sections:

- **标题**：`# 短剧剧本合规审查报告`
- **`> 审查范围`**：声明实际审查的集数/场次与缺失材料（如无剧名简介或未完结）
- **`## 审查概览`**：1–2 句话概括审查范围与主要命中类型
- **`## 审查结论`**：给出整体合规审查结论（不使用禁用标签）
- **`## 全剧骨架命中`**：按条列出全剧命中卡片（无命中写 `无`）
- **`## 单集正文命中`**：按集列出单集命中卡片（无命中写 `无`）
- **`## 待核事项`**：列出上下文不足或待确认的事项（无则写 `无`）
- **`## 审查说明`**：说明审查口径、复审排除项（如有）及适用边界提示

Each finding card uses these exact fields:
- **定位来源**：第 X 集 / 第 X 场（或全剧）
- **剧本引文**：原文逐字摘录
- **规则来源**：法源名称 + 规则编号
- **规则原文**：从已打开的规则文件原样复制的条文
- **命中依据**：一句话说明该引文为何满足该规则
