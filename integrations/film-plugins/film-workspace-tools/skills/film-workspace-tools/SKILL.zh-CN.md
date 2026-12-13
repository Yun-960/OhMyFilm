# 电影工作区工具

通过已连接的 MCP 在正确的项目中读取和更新电影分镜，检查模型或跟踪媒体任务。

1. 先确认当前电影项目，再按需查看电影数据、素材画布和可用模型。
2. 使用实际项目内路径、镜头 ID 和最新版本号进行请求范围内的修改。
3. MCP 返回长时工具调用的任务 ID 时，用 `get_job` 或 `wait_job` 查询该调用。
4. 用 `list_canvas_jobs` 查找画布任务，用 `get_canvas_job` 查看单条任务的最新状态和失败原因。用户要求续查且视频任务标有 `resumeAvailable` 时，用画布任务 ID 调用 `resume_canvas_job`，再查询同一条记录。用户要求停止画布任务时，用 `cancel_canvas_job`。
5. 电影镜头任务查看 `get_film` 的 `jobs`。用户要求续查可恢复的电影任务时，将电影任务 ID 和最新版本号传给 `resume_film_shot`。
