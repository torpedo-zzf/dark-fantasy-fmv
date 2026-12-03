#!/bin/bash
# Generate the four original procedural clips and two Blender props used by the demo.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

for tool in ffmpeg blender; do
  command -v "$tool" >/dev/null || { echo "Required tool: $tool" >&2; exit 1; }
done

mkdir -p assets_raw/muse_videos assets_raw/tripo_models

generate_clip() {
  local name=$1 pitch=$2 blue=$3 red=$4 scene=$5
  local duration=5.5
  # x/y live in registers 0/1. Register 2 darkens the edges. Render at a
  # smaller internal film resolution, then upscale for the 1080p master.
  local coords='st(0,2*X/W-1);st(1,2*Y/H-1);st(2,1-0.56*clip(hypot(ld(0),0.9*ld(1)),0,1));'
  local haze='(8+4*sin(8*ld(0)+11*ld(1)-0.6*T)+3*cos(13*ld(0)-19*ld(1)+0.4*T))'
  local motes='(72*exp(-1.1*hypot(X-177-6*sin(T),Y-218+17*T))+66*exp(-0.8*hypot(X-298+4*cos(T),Y-126+10*T))+58*exp(-hypot(X-255-5*cos(T),Y-244+11*T)))'
  local video="geq=lum='${coords}clip(16+ld(2)*(${haze}+${scene})+${motes},16,220)':cb='128+(${blue}-128)*(0.58+0.42*abs(2*X/W-1))':cr='128+(${red}-128)*(0.63+0.37*abs(2*X/W-1))',noise=alls=3:allf=u:all_seed=314,scale=1920:1080:flags=bicubic,setsar=1"
  local drone="aevalsrc='0.039*sin(2*PI*${pitch}*t+0.55*sin(2*PI*0.18*t))+0.018*sin(2*PI*${pitch}*1.498*t)+0.008*sin(2*PI*${pitch}*2.01*t)*(0.62+0.38*cos(2*PI*0.37*t))':sample_rate=48000:duration=${duration}"
  local mix="[1:a]afade=t=in:d=0.55,afade=t=out:st=4.55:d=0.95,pan=stereo|c0=c0|c1=0.94*c0[audio]"

  echo "Generating $name"
  ffmpeg -hide_banner -loglevel error -nostdin -y \
    -f lavfi -i 'nullsrc=s=480x270:r=24' -f lavfi -i "$drone" \
    -vf "$video" -filter_complex "$mix" -map 0:v:0 -map '[audio]' \
    -t "$duration" -c:v libx264 -preset veryfast -crf 18 -pix_fmt yuv420p \
    -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv \
    -c:a aac -b:a 128k -movflags +faststart "assets_raw/muse_videos/$name.mp4"
}

# A pointed vault, vertical door seam, buried fissure, and distant moon gate.
generate_clip muse_intro_sanctuary 43.65 119 136 \
  '39*exp(-5*hypot(ld(0)+0.04,ld(1)+0.20))+22*exp(-32*abs(abs(ld(0))+0.53*max(-ld(1)-0.07,0)-0.46))*lt(ld(1),0.59)+11*exp(-11*abs(ld(0)))*gt(ld(1),0.4)'
generate_clip secret_door_awakening 36.71 123 141 \
  '21*exp(-3*hypot(ld(0),ld(1)))+(6+9*T)*exp(-61*abs(ld(0)))*lt(abs(ld(1)+0.05),0.70)+(7+2.8*T)*exp(-36*abs(abs(ld(0))+0.58*max(-ld(1)-0.13,0)-0.36))*lt(ld(1),0.68)'
generate_clip below_ending 32.70 140 126 \
  '46*exp(-8*abs(ld(1)-0.18-0.035*sin(17*ld(0)+0.3*T))-1.9*abs(ld(0)))+26*exp(-4*hypot(ld(0)+0.17,ld(1)-0.11))+7*gt(cos(42*ld(1)+6*abs(ld(0))),0.6)*gt(ld(1),0.28)*exp(-3*abs(ld(0)))'
generate_clip retreat_ending 49.00 136 130 \
  '48*exp(-5*hypot(ld(0)-0.28,ld(1)+0.38))+42*lt(hypot(ld(0)-0.28,(ld(1)+0.38)*0.5625),0.046)+21*exp(-42*abs(ld(1)-0.34))*exp(-1.8*abs(ld(0)))'

blender --background --factory-startup --python-exit-code 1 \
  --python scripts/generate_demo_models.py -- assets_raw/tripo_models
