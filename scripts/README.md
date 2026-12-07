# 《沉没圣堂的守夜人》章节制片管线

在项目根目录运行。需要 Python 3.10+、ffprobe 和带 libx264、libass、sidechaincompress、loudnorm、xfade 的 ffmpeg。预览沿用第一章的 Songti SC（宋体）；渲染机需安装这款字体或配置可显示中文的宋体替代字体。示例使用制片机已有的 `assets_raw/anchors/` 素材，这些原图由项目单独保存。

## 三段式 CLI

```sh
manifest=scripts/chapter_manifest.example.json
python3 scripts/chapter_pipeline.py validate "$manifest"
python3 scripts/chapter_pipeline.py generate "$manifest" --dry-run
python3 scripts/chapter_pipeline.py generate "$manifest" --jobs 2
python3 scripts/chapter_pipeline.py mix "$manifest"
```

章节配置就绪后，`python3 scripts/chapter_pipeline.py run "$manifest" --jobs 2` 会依次校验、生成和混音。正式 generate / run 会提交计费任务。dry-run 全程离线，stdout 输出以镜头 ID 为键的请求体，stderr 输出时长报告。预览时图片 URL 显示本机 file URI，正式提交时同一位置填入 OSS 临时签名 HTTPS URL。

## 章节配置

复制 [chapter_manifest.example.json](chapter_manifest.example.json)，为新章节设置独立的 `chapter`、`work_dir` 和 `publish_dir`。路径按仓库根目录解析，也接受绝对路径。各镜头的 `anchors[].file` 相对于 `anchor_dir`。

| 字段 | 用途 |
| --- | --- |
| `chapter`、`shots` | 章节 ID 和镜头数组。章节、镜头、节点 ID 使用英文字母、数字、下划线或短横线。 |
| `anchor_dir`、`work_dir`、`publish_dir` | 默认分别为 `assets_raw/anchors`、`assets_raw/chapters/<chapter>`、`public/videos/<chapter>`。 |
| `bgm`、`ambience` | 可选音频路径。默认配乐为 `public/audio/sanctuary_score.mp3`。可提供圣堂雨声等环境录音，省略时合成低通棕噪底床。 |
| `voice_references` | 可选对象，以 `vigilant_b`、`high_priest` 为键，值为 H3 服务可读取的固定试音 HTTPS URL。对应角色出场时会增加 `reference_audio` 和音色指令。仅设置声线名时使用固定文字预设。 |
| `shots[].id`、`node` | 输出文件名的主体、对应的 storyGraph 节点键。二者在章节内各自唯一。 |
| `type`、`duration`、`prompt` | `cutscene` 或 `loop`、申报秒数（5–15 整秒）、分镜画面及场内声音描述。H3 请求使用 2K、16:9，附加 `non_diegetic_music: N/A` 和台词。 |
| `anchors` | 按引用顺序给出 1–9 张不同的 PNG/JPEG。role 为 `reference_image`。过场须包含 `character` 角色三视图、`scene` 四视角总卡、`prop` 单件道具图。循环按需选图。 |
| `dialogue` | 按时间排序的数组。每句含 `voice`、`text`、`start`、`end`（原片时间窗，单位秒）。窗口须在镜头内且互不重叠。无台词填 `[]`。 |

每句按「中文字数 ÷ 3.8 + 标点数 × 0.35 + 留白 1.0 秒」校验，报告列出需求、预算及按当前标点计算的建议字数上限。空白忽略，混排字母与数字按字符计。逐句窗口通过即保证全镜预算通过。

## 凭据与可选润色

生成阶段沿用原脚本的环境变量和项目根目录 `.env` 读取规则，环境变量优先。Metaso 需要 `METASO_API_KEY`，可设置 `METASO_BASE_URL` 和 `METASO_VIDEO_MODEL`。OSS 暂存锚点需要 `OSS_BUCKET`、`OSS_ENDPOINT`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`。临时凭据可加 `OSS_SECURITY_TOKEN`，也支持原脚本的 `OSS_CUSTOM_DOMAIN`、`OSS_STAGING_PREFIX`、`OSS_SIGNED_GET_TTL_SECONDS`。

```sh
python3 scripts/chapter_pipeline.py validate "$manifest" --polish-dialogue --output scripts/ch02.polished.json
```

润色读取进程环境中的 `DEEPSEEK_API_KEY`。可设置 `DEEPSEEK_BASE_URL`（兼容 chat/completions 的 HTTPS 前缀）和 `DEEPSEEK_MODEL`（默认 `deepseek-flash`）。仅发送超时台词，返回结果须重新通过本地时长校验。省略 `--output` 时写入同目录的 `*.polished.json`。无密钥时跳过润色，原本超时的台词仍会触发校验失败。后续阶段传入润色后的 JSON。

## 产物与恢复

- `work_dir/jobs/<id>.json` 保存任务 ID 和请求指纹。提交成功后即记录，同一配置重跑会继续轮询和下载。已就绪的原片和质检图可复用。改动镜头或锚点后，选择新的工作目录生成新版本。服务端明确返回终止失败时，可将对应任务记录移出 jobs 并重新提交该镜头。若提交连接中断且未拿到任务 ID，请先核对 Metaso 任务记录再重试。
- `work_dir/raw/<id>.mp4` 保留 2K 同期声原片，`qa/<id>.jpg` 为包含首尾及中间四帧的 3×2 质检图。已有本地 2K 原片也可按该命名放入 raw 后直接 mix。
- 后期在原始同期声的人声频段做静音检测，在每句预算窗口内找首末活跃点。环境音和音效也可能被检出；连续有声或未检出可靠区间时会提示核听。人声频段在对白活跃时驱动配乐闪避，保留原片场内声音，再叠加环境底床。
- `publish_dir/<id>.mp4` 为游戏版；`work_dir/preview/<id>.mp4` 为古铜金角色名、象牙白台词的硬字幕验收版。无台词循环两版相同。两版均为 1920×1080 H.264 + AAC。按实际原片长度混音，循环将尾部 0.45 秒与开头做音画叠化，因此循环成片较原片短约 0.45 秒。后期两遍响度归一化并复测 AAC，目标分别为过场 −15.5、循环 −22 LUFS，允许 ±0.5 LU。
- `work_dir/subtitles.json` 的结构是 `{"nodes":{"节点ID":{"subtitles":[{"start":0.5,"end":2.8,"text":"守夜人：……"}]}}}`。核听验收后，将每个节点的 subtitles 数组同步到 `src/data/storyGraph.json` 对应节点，保留其余剧情字段。
