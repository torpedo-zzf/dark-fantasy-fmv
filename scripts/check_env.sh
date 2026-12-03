#!/bin/bash
set -e

echo "=================================================="
echo "🔍 检查 macOS (M5 Pro) 开发与 3D 资产环境"
echo "=================================================="

MISSING_TOOLS=0

check_cmd() {
  if command -v "$1" >/dev/null 2>&1; then
    echo "✅ [已安装] $1 ($(command -v $1))"
  else
    echo "❌ [缺失]   $1 -> 建议安装命令: $2"
    MISSING_TOOLS=$((MISSING_TOOLS + 1))
  fi
}

check_cmd "brew" '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
check_cmd "node" "brew install node"
check_cmd "ffmpeg" "brew install ffmpeg"
check_cmd "gltf-transform" "npm install -g @gltf-transform/cli"

if [ -d "/Applications/Blender.app" ] || command -v blender >/dev/null 2>&1; then
  echo "✅ [已安装] Blender (用于 3D 减面、法线烘焙与深度图导出)"
else
  echo "❌ [缺失]   Blender -> 建议安装命令: brew install --cask blender"
  MISSING_TOOLS=$((MISSING_TOOLS + 1))
fi

if curl -s http://127.0.0.1:8188/system_stats >/dev/null 2>&1; then
  echo "✅ [在线]   本地 ComfyUI 服务 (http://127.0.0.1:8188)"
else
  echo "⚠️ [未启动] 本地 ComfyUI 服务未在 8188 端口响应 (生成资产前请先启动 ComfyUI)"
fi

echo ""
if [ ! -f ".env.local" ] && [ -f ".env.example" ]; then
  cp .env.example .env.local
  echo "📄 已自动生成 .env.local，请填入你的 MINIMAX_API_KEY。"
fi

echo "=================================================="
if [ $MISSING_TOOLS -gt 0 ]; then
  echo "⚠️ 发现 $MISSING_TOOLS 个缺失的本地工具，请按上方提示安装后再执行: npm install"
else
  echo "🚀 所有本机环境检查通过！正在准备安装前端依赖..."
  echo "👉 请运行: npm install && npm run dev"
fi
