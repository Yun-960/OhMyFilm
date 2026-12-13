# 视频串行队列

按选定顺序串行运行画布中的视频生成任务。

## 使用方法

在用户确认的顺序内，每次用 `generate_canvas_media` 运行一个已保存的视频节点。用 `list_canvas_jobs` 查找任务，用 `get_canvas_job` 核对单条任务的状态和失败原因。用户要求续查且任务标有 `resumeAvailable` 时，使用保存的任务 ID 调用 `resume_canvas_job`。需要手动排队时，在资产画布选中视频节点，打开「生成队列」，选择「仅视频」和「串行」。
