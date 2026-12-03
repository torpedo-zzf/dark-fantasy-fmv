# Dark Fantasy FMV — 电影级暗黑奇幻探索互动影游初始化包

## macOS 快速启动步骤

1. **检查本机环境并初始化环境变量**
   ```bash
   chmod +x scripts/*.sh
   ./scripts/check_env.sh
   ```
   - 根据终端输出，补齐缺失的组件（如 `ffmpeg`、`blender`、`@gltf-transform/cli`）。
   - 编辑自动生成的 `.env.local`，填入你的 `MINIMAX_API_KEY`。

2. **安装项目依赖**
   ```bash
   npm install
   ```

3. **放入免费版 Muse / Tripo 测试资产并自动压缩转码**
   - 将 Meta Muse 网页端免费生成的 10s 带原生音效视频放入 `assets_raw/muse_videos/muse_intro_sanctuary.mp4`。
   - 将 Tripo AI 网页端免费积分导出的 `.glb` 模型放入 `assets_raw/tripo_models/tripo_cursed_sword.glb`。
   - 运行一键处理脚本：
     ```bash
     npm run assets:build
     ```

4. **启动多智能体协作开发 (Agy + Codex)**
   - 将本项目挂载给 **Agy** 和 **Codex**，让它们阅读 `AGENTS.md` 和 `src/data/storyGraph.json` 按边界各自实现功能。
