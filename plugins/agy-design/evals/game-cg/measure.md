# Measure a playback

Use this optional local diagnostic when reviewing an HTML game or motion board.
Start with the probe's own run-specific `report.json` and at least two saved
`playbackChecks` frames for one board. Inspect the images at original size.
Use an approved local directory outside the repository for the plan.

```sh
node evals/game-cg/measure.mjs "$REPORT" --template "$BOARD" light > "$PLAN"
# Set region and threshold in the plan before measuring.
node evals/game-cg/measure.mjs "$REPORT" "$PLAN"
```

Keep the run ID, input digest, step numbers and image digests. Step 1 is the
first playback step **for that board**. Remove irrelevant samples, retaining at
least two in capture order. The template fingerprints the files it finds.
It cannot authenticate images replaced before that point. Check the original
build and the probe's own findings separately.

- **light** requires Chromium. Use a fixed camera and exposure. Set
  `"region": [x,y,width,height]` in captured pixels, origin top left, and
  `"threshold": 230` or another threshold chosen for the reference. Compare
  the same region before, during and after occlusion. The tool counts fully
  opaque pixels where every RGB channel reaches the threshold. A saturated
  colored light can be missed. Use another region as a control. This does
  not measure radiance or certify the material.
- **support** uses one planted point and one landmark on its supporting
  surface per frame. Use `support` in place of `light` above. Supply observed
  `"contact": [x,y]` and `"reference": [x,y]` on each sample. Time must
  advance. Keep the same physical point during a stance and split at pivot
  changes. Compare projected displacement relative to the landmark, not
  absolute foot position. Camera rotation, perspective or a rotating surface
  require world-space evidence instead.

A result describes observations only. Failed playback steps remain visible.
Compare the actual images, keep the failure in the public report and replay the
same scenario after editing. A zero drift for manually supplied points does
not establish a valid gait, a real contact, or a successful repair.

## 中文

对同一次 `design_probe` 的 HTML 画板回放做局部测量。使用具体运行目录的
`report.json`，至少保留同一画板的两步。用上面的命令在仓库外生成模板，
查看原图后填写坐标，按原顺序保留相关帧。模板只校验生成之后的文件变化。

- `light` 用 Chromium 解码截图。固定相机和曝光，填写截图像素区域
  `[x,y,宽,高]` 与阈值，对照遮挡前、中、后的亮点和背景。计数只覆盖三个
  通道都达到阈值的不透明像素，不能据此断定光路正确。
- `support` 对每帧标记同一支撑点与地面参照点，检查相对位移和最差时刻。
  换支点时分段测量，透视或相机转动需要世界坐标另验。

结果仅供诊断，不修改原报告、通过状态或用户偏好。
