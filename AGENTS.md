# Multi-Agent Collaboration Contract (Agy + Codex)

## 项目定位
电影级暗黑奇幻探索互动影游（WebGPU/WebGL2 + R3F + 预渲染电影视频流混合架构）。

## 严格目录边界（严禁越界修改）
### 1. Agy (导演 / 技术美术 TA / 前端与视觉表现)
- **负责目录**: `src/scene/**`, `src/ui/**`, `src/App.tsx`, `src/index.css`
- **核心职责**:
  - 编写视频最后一帧无缝溶解进入 3D 探索场景的 GLSL 转场着色器 (`src/scene/shaders/`)。
  - 配置 R3F 暗黑奇幻光影（动态提灯点光源、`FogExp2` 体积雾、IBL 环境光）及统一电影调色后处理（ACES Filmic ToneMapping + Film Grain + Vignette）。
  - 构建羊皮纸/金属蚀刻风格的暗黑奇幻沉浸式 HUD 与 360° 物品检视交互界面。

### 2. Codex (主程 / 状态机 / 资产与显存调度)
- **负责目录**: `src/core/**`, `src/data/**`, `scripts/**`
- **核心职责**:
  - 维护基于有向无环图 (DAG) 的 `StoryEngine.ts`（分支状态机、线索收集、San值判定、本地存档）。
  - 实现 `AssetPreloader.ts`：在视频播放至 60% 时静默预测预加载下一分支视频与 `.glb` 模型，并在切换节点时强制递归调用 `.dispose()` 释放 WebGL/WebGPU 显存。
  - 维护 `scripts/` 下的资产处理脚本，将 `assets_raw/` 中的免费版 Muse 视频与 Tripo/ComfyUI 3D 模型压缩转码至 `public/`。

## 资产规范红线
1. 所有进入 `public/models/` 的 `.glb` 必须经过 Draco/Meshopt 几何压缩与 WebP/KTX2 纹理压缩，单模型三角面数 < 30,000。
2. 所有进入 `public/videos/` 的视频统一为 1080p H.264 MP4（保留 Muse 原生音轨或 MMAudio 音轨）。
