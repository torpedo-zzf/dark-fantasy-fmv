#!/bin/bash
# Transcode raw videos and package compressed glTF assets for offline use.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

for tool in ffmpeg gltf-transform node; do
  command -v "$tool" >/dev/null || { echo "Required tool: $tool" >&2; exit 1; }
done

draco_source=node_modules/three/examples/jsm/libs/draco
draco_files=(draco_decoder.js draco_decoder.wasm draco_wasm_wrapper.js draco_encoder.js)
for file in "${draco_files[@]}"; do
  [[ -s "$draco_source/gltf/$file" ]] || { echo "Missing Three.js Draco file: $file" >&2; exit 1; }
done

staging=$(mktemp -d "${TMPDIR:-/tmp}/dark-fantasy-assets.XXXXXX")
trap 'rm -rf -- "$staging"' EXIT
mkdir -p "$staging/videos" "$staging/models" public/videos public/models public/draco
shopt -s nullglob

for video in assets_raw/muse_videos/*.mp4; do
  filename=${video##*/}
  ffmpeg -hide_banner -loglevel error -nostdin -y -i "$video" \
    -map 0:v:0 -map '0:a:0?' -c:v libx264 -crf 20 -preset fast -pix_fmt yuv420p \
    -vf 'scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1' \
    -c:a aac -b:a 192k -movflags +faststart "$staging/videos/$filename"
  echo "Prepared 1080p H.264 video: $filename"
done

for model in assets_raw/tripo_models/*.glb; do
  filename=${model##*/}
  gltf-transform optimize "$model" "$staging/models/$filename" \
    --compress draco --texture-compress webp --instance false --palette false --simplify false
  node scripts/verify_web_model.mjs "$staging/models/$filename"
done

for video in "$staging"/videos/*.mp4; do mv -- "$video" public/videos/; done
for model in "$staging"/models/*.glb; do mv -- "$model" public/models/; done
for file in "${draco_files[@]}"; do cp -- "$draco_source/gltf/$file" public/draco/; done
cp -- "$draco_source/README.md" public/draco/
echo 'Published videos, Draco GLBs, and offline Draco decoders.'
