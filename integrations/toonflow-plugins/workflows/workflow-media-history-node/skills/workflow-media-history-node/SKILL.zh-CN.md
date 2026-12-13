# 提交记录

在画布查看项目内的提交记录，筛选状态并导出 CSV。

## 使用方法

用 `list_canvas_jobs` 按状态、画布或节点查询画布任务。使用保存的任务 ID 调用 `get_canvas_job` 查看单条任务的状态、失败原因或结果。用户要求续查且视频任务标有 `resumeAvailable` 时，调用 `resume_canvas_job`，再用 `get_canvas_job` 跟踪。用户要求停止画布任务时，调用 `cancel_canvas_job`。需要按服务商搜索或导出 CSV 时，打开「资产画布 → 提交历史」。用「设置 → 用量」核对费用，用 `get_film` 查看电影镜头结果。
