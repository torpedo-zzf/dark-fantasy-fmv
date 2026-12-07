# Multi-Agent Collaboration Contract (Agy + Claude/MiniMax-M4 + Codex + DeepSeek-Flash)

## 项目定位
电影级暗黑奇幻探索互动影游《沉没圣堂的守夜人》（多锚点图 + MiniMax-H3 2K 预渲染电影视频流 + WebGL2/R3F 局部 3D 交互与着色器混合架构）。

## 严格目录边界（严禁越界修改）

### 1. Agy (导演 / 总控 / 视听制片)
- **负责目录**: `assets_raw/**`, `public/videos/**`, `public/audio/**`, `docs/**`（及跨角色任务拆解、集成验收与发布）
- **核心职责**:
  - 统筹剧情大方向、分镜设计与节奏规划，把关角色/场景/道具锚点图视觉一致性。
  - 执行与验收 MiniMax-H3 视频制片、声线固定（如守夜人 B 版沉冷低音御姐 / 大祭司苍老男低音）、BGM 自动闪避与环境音效混音及抽帧质检。
  - 拆解并派发研发任务给 Claude 与 Codex，负责最终构建验收与 GitHub Pages 上线发布。

### 2. Claude · MiniMax-M4 (技术美术 TA / 3D 与前端交互)
- **负责目录**: `src/scene/**`, `src/ui/**`, `src/App.tsx`, `src/index.css`
- **核心职责**:
  - 发挥 MiniMax-M4 在 Three.js / WebGL2 / GLSL Shader 与长上下文前端上的强项，负责 3D 圣物检视（`ItemInspector3D.tsx`）、3D 互动机关/解谜组件与光影后处理。
  - 编写视频帧无缝溶解进入交互场景的 GLSL 转场着色器（`src/scene/shaders/`）与暗黑奇幻氛围粒子/符文特效。
  - 构建羊皮纸/金属蚀刻风格的暗黑奇幻沉浸式 HUD、电影宋体字幕、结局图鉴与音画无缝衔接交互，严格遵守 WebGL 资源 `.dispose()` 释放规范。

### 3. Codex (主程 / 状态机 / 管线自动化)
- **负责目录**: `src/core/**`, `src/data/**`, `scripts/**`
- **核心职责**:
  - 维护基于有向无环图 (DAG) 的 `StoryEngine.ts`（分支状态机、线索收集、San 值判定、本地存档）。
  - 维护 `AssetPreloader.ts`：在视频播放至 60% 时静默预测预加载下一分支视频与 `.glb` 模型，并在切换节点时强制递归调用 `.dispose()` 释放显存。
  - 维护 `src/data/storyGraph.json` 剧情分支、圣物配置与精确波形字幕时间轴。
  - 维护 `scripts/` 下的全套自动化生产管线（多锚点参考图 MiniMax-H3 提交、台词时长校验、波形卡点、BGM 自动闪避与音效混音、飞书验收预览生成及 DeepSeek API 批处理集成）。

### 4. DeepSeek · `deepseek-flash` (编剧助理 / 提示词与文案批处理引擎)
- **角色性质**: API 服务角色（由 `scripts/` 自动化脚本或 Agy 调用，不直接修改源码目录）
- **核心职责**:
  - 暗黑奇幻中文台词起草、润色与时长卡字（严格按 3.8 字/秒核算，防漏词与变速）。
  - 圣物背景考据（Lore）、分支选项文案、结局判词批量生成与校对。
  - 中文分镜脚本 → MiniMax-H3 结构化提示词批量编译与格式校验。
  - 后续多语言字幕本地化与轻量动态叙事文本生成。

## 资产与制作规范红线
1. **3D 模型**：所有进入 `public/models/` 的 `.glb` 必须经过 Draco/Meshopt 几何压缩与 WebP/KTX2 纹理压缩，单模型三角面数 < 30,000。
2. **电影视频**：所有进入 `public/videos/` 的视频统一为 1080p H.264 MP4；过场视频须采用多锚点参考图直出（角色三视图 + 场景四视角总卡 + 独立道具单图），音画同出且严禁生成层自带 BGM（统一后期 sidechain 混音至 `-15.5 LUFS`）。
3. **声线与时长**：角色声线全剧固定；单镜中文口播按 `字数 ÷ 3.8 + 标点停顿(0.35s/处) + 留白(1.0s)` 预校验，严禁硬塞导致漏词或抢拍。
