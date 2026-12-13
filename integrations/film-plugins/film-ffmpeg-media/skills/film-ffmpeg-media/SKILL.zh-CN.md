# 本地媒体处理

通过 OhMyFilm 的本地媒体工具剪辑、裁剪、拼接视频，或抽帧并合成 GIF 和 MP4。

1. 用 `inspect_film_video` 检查生成视频的时长、尺寸和音轨。可传项目内路径或画布素材 ID。
2. 用 `trim_film_video` 截取时间段，用 `crop_film_video` 保留指定的像素区域。需要拼接、缩放或遮盖时，分别使用 `join_film_clips`、`resize_film_video` 或 `mask_film_video_regions`。抽帧和合成帧序列分别使用 `video_frame_strip` 与 `video_compose_frames`。
3. 核对输出顺序、实际时长和清晰度，按需添加到电影项目。
