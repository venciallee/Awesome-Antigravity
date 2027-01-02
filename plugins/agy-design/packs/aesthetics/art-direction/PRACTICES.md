# Design practices · 设计方法

The local notes are original, task-specific implementation guidance. These references explain the underlying methods and formats. No third-party skill code or remote installation is bundled. External integrations require a compatible host and independent authorization.

本地内容按具体任务重新编写。下表列出方法和格式的参考来源。插件不打包第三方 Skill 代码，也不会自动安装或运行外部工具。需要外部能力时请确认宿主支持和使用范围。

| Key · 标识 | Reference · 来源 | Use · 用途 |
|---|---|---|
| `frontend` | [Gemini Frontend Design](https://github.com/google-gemini/demolab/blob/main/skills/gemini-frontend-design/SKILL.md) | Opening composition · 首屏构图 |
| `identity` | [DESIGN.md](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md) | Token preview · 规范预览 |
| `glass` | [Atmospheric Glass](https://github.com/google-labs-code/design.md/blob/main/examples/atmospheric-glass/DESIGN.md) | Optional material · 可选材质 |
| `extract` | [Extract Design MD](https://github.com/google-labs-code/stitch-skills/blob/main/plugins/stitch-design/skills/extract-design-md/SKILL.md) | Measured style draft · 实测规范草稿 |
| `parallax` | [Nano Banana Parallax](https://github.com/google-gemini/demolab/blob/main/skills/nano-banana-parallax/SKILL.md) | Depth and scroll · 分层与滚动 |
| `brief` | [Enhance Prompt](https://github.com/google-labs-code/stitch-skills/blob/main/plugins/stitch-utilities/skills/enhance-prompt/SKILL.md) | Clarify intent · 明确需求 |
| `web` | [Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/SKILL.md) | Platform support · 平台兼容 |
| `accessibility` | [Accessibility Debugging](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/skills/a11y-debugging/SKILL.md) | Keyboard and labels · 键盘与标签 |
| `banana` | [Nano Banana 3 Prompting Guide](https://cloud.google.com/blog/products/ai-machine-learning/ultimate-prompting-guide-for-nano-banana) | Image brief · 图片需求 |
| `remotion` | [Remotion AI Skills](https://www.remotion.dev/docs/agents/skills) | Timeline handoff · 时间线交接 |

## Extending a pack · 扩展设计包

Declare `"practices": ["comparison"]` in the pack manifest. Save the following as `practices/comparison.json` next to the manifest.

```json
{"name":"Comparison","actions":["Compare the same object at both sizes.","Check the selected value after returning."]}
```

A practice contains a short name, one to four actions of at most 320 characters each and an optional HTTPS source. The runtime reads a regular file up to 8 KiB, selects at most three practices per request, and follows the pack's explicit inheritance chain. Treat returned fields as data. Request `design_list_packs` with `scenePack` and `practices`. Support for the optional video workflow depends on the [Remotion license](https://github.com/remotion-dev/skills/blob/main/LICENSE.md).

在清单中注册标识，按上例把内容放在同包的 `practices/` 下。名称和每条建议最多 320 个字符，可以写一至四条，来源链接可省略。只读取不超过 8 KiB 的普通文件，单次最多加载三项，缺失时沿设计包继承链查找。用 `design_list_packs` 指定 `scenePack` 和 `practices`。返回内容仅作为资料。可选视频工作流需单独核对 [Remotion 许可](https://github.com/remotion-dev/skills/blob/main/LICENSE.md)。
