import { useEffect, useRef } from 'react';
import type { BgmTrackId } from '../core/types';

interface AtmosphereOverlayProps {
  /** 当前情绪轨：决定雨势 / 灰烬 / 冷雾配比，切换时在约 1.5s 内平滑过渡 */
  track: BgmTrackId;
}

/** 可随情绪平滑插值的氛围参数 */
interface Mood {
  /** 雨丝密度 0..1 */
  rain: number;
  /** 雨丝不透明度（克制：远低于字幕与人脸对比度） */
  rainAlpha: number;
  /** 雨速倍率 */
  rainSpeed: number;
  /** 雨丝相对竖直方向的倾角（弧度） */
  slant: number;
  /** 冷雾强度 0..1 */
  mist: number;
  /** 灰烬 / 浮尘密度 0..1 */
  mote: number;
  /** 灰烬上升速度倍率 */
  moteRise: number;
  /** 暗金占比：0 = 全幽蓝，1 = 全暗金 */
  warm: number;
  /** 火星闪烁强度 0..1 */
  spark: number;
}

/** explore 细雨冷雾 · confrontation 雨势略紧 + 暗金火星 · abyss 幽蓝深渊浮尘 */
const MOODS: Record<BgmTrackId, Mood> = {
  explore: {
    rain: 0.62,
    rainAlpha: 0.1,
    rainSpeed: 1,
    slant: 0.2,
    mist: 0.55,
    mote: 0.45,
    moteRise: 1,
    warm: 0.5,
    spark: 0,
  },
  confrontation: {
    rain: 1,
    rainAlpha: 0.13,
    rainSpeed: 1.32,
    slant: 0.27,
    mist: 0.25,
    mote: 0.8,
    moteRise: 1.55,
    warm: 1,
    spark: 1,
  },
  abyss: {
    rain: 0.3,
    rainAlpha: 0.075,
    rainSpeed: 0.8,
    slant: 0.14,
    mist: 0.7,
    mote: 1,
    moteRise: 0.7,
    warm: 0,
    spark: 0,
  },
};

interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
  /** 0 = 远景细丝，1 = 中景，2 = 近景 */
  layer: number;
}

interface Mote {
  x: number;
  y: number;
  r: number;
  /** 上升速度（px/s，正值向上） */
  rise: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
  twinkle: number;
  /** 0..1 的个体色偏：与情绪 warm 比较后决定暗金 / 幽蓝的混合比 */
  tint: number;
}

const TAU = Math.PI * 2;
const RAIN_POOL = 180;
const MOTE_POOL = 84;
/** DPR 上限：全屏 2D Canvas 每帧都要重新合成，1.25 已足够让 1px 雨丝保持锐利 */
const MAX_DPR = 1.25;
/** 画布像素上限（仅在 1440p / 4K 等超大画布上生效），避免整屏 clearRect 与雾团贴图填充过重 */
const MAX_PIXELS = 4_200_000;
/** 帧预算：氛围层是低频的远景雨雾，30fps 足以骗过眼睛，把主线程与合成线程让给视频转场 */
const FRAME_BUDGET_MS = 1000 / 30;
const MOOD_BLEND_SECONDS = 1.5;

/** 远 / 中 / 近三层雨丝的速度、长度、亮度与线宽 */
const RAIN_LAYERS = [
  { speed: 0.52, len: 0.6, alpha: 0.42, width: 0.7 },
  { speed: 0.8, len: 1, alpha: 0.68, width: 0.95 },
  { speed: 1.16, len: 1.6, alpha: 1, width: 1.3 },
] as const;

const GOLD_CORE = 'rgb(232, 176, 92)';
const GOLD_GLOW = 'rgb(214, 132, 48)';
const BLUE_CORE = 'rgb(150, 196, 245)';
const BLUE_GLOW = 'rgb(84, 132, 214)';

const rand = (min: number, max: number): number => min + Math.random() * (max - min);
const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

function createMistSprite(): HTMLCanvasElement {
  const size = 256;
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(
      size / 2,
      size / 2,
      0,
      size / 2,
      size / 2,
      size / 2
    );
    gradient.addColorStop(0, 'rgba(168, 184, 206, 0.55)');
    gradient.addColorStop(0.45, 'rgba(150, 168, 194, 0.22)');
    gradient.addColorStop(1, 'rgba(150, 168, 194, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  return sprite;
}

/**
 * 跨切点常驻的连续前景氛围层（2D Canvas，`pointer-events: none`）：
 * - 斜向微细雨丝 + 缓慢上升的灰烬 / 浮尘 + 低位冷雾；
 * - 强度随 `bgmTrack` 平滑过渡；
 * - 组件实例在 App 根部常驻，不随 `currentNodeId` 卸载重建，因此即使底层视频在切镜，
 *   前景雨丝与灰烬也始终连续飘落，从视觉神经上消除画面断层感。
 */
export const AtmosphereOverlay: React.FC<AtmosphereOverlayProps> = ({ track }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackRef = useRef<BgmTrackId>(track);

  useEffect(() => {
    trackRef.current = track;
  }, [track]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const motionScale = reducedMotion ? 0.6 : 1;
    const densityScale = reducedMotion ? 0.4 : 1;

    let width = 1;
    let height = 1;
    let scale = 1;
    let areaFactor = 1;

    const rain: RainDrop[] = [];
    const motes: Mote[] = [];
    for (let i = 0; i < RAIN_POOL; i += 1) {
      const layer = i % 3;
      rain.push({
        x: 0,
        y: 0,
        len: 30 * RAIN_LAYERS[layer].len * rand(0.7, 1.3),
        speed: 1150 * RAIN_LAYERS[layer].speed * rand(0.82, 1.18) * motionScale,
        layer,
      });
    }
    for (let i = 0; i < MOTE_POOL; i += 1) {
      motes.push({
        x: 0,
        y: 0,
        r: rand(0.6, 1.9),
        rise: rand(7, 22) * motionScale,
        swayAmp: rand(4, 16),
        swayFreq: rand(0.25, 0.8),
        phase: rand(0, TAU),
        alpha: rand(0.35, 0.9),
        twinkle: rand(0.6, 2.1),
        tint: Math.random(),
      });
    }

    const respawnDrop = (drop: RainDrop, anywhere: boolean): void => {
      // 雨丝向左下方飘落：出生带向右侧外扩，保证斜向轨迹不露边
      drop.x = rand(-0.1, 1.35) * width;
      drop.y = anywhere ? rand(-0.1, 1) * height : rand(-0.25, -0.02) * height;
    };
    const respawnMote = (mote: Mote, anywhere: boolean): void => {
      mote.x = rand(-0.02, 1.02) * width;
      mote.y = anywhere ? rand(0, 1) * height : rand(1.02, 1.12) * height;
    };

    const resize = (): void => {
      const cssWidth = Math.max(1, window.innerWidth);
      const cssHeight = Math.max(1, window.innerHeight);
      const ratioX = cssWidth / width;
      const ratioY = cssHeight / height;
      width = cssWidth;
      height = cssHeight;
      scale = Math.min(
        window.devicePixelRatio || 1,
        MAX_DPR,
        Math.sqrt(MAX_PIXELS / (width * height))
      );
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      areaFactor = clamp((width * height) / (1920 * 1080), 0.35, 1.25);
      for (const drop of rain) {
        drop.x *= ratioX;
        drop.y *= ratioY;
      }
      for (const mote of motes) {
        mote.x *= ratioX;
        mote.y *= ratioY;
      }
    };

    resize();
    for (const drop of rain) respawnDrop(drop, true);
    for (const mote of motes) respawnMote(mote, true);

    const mistSprite = createMistSprite();
    const mood: Mood = { ...MOODS[trackRef.current] };
    let time = 0;
    let last = performance.now();
    let rafId = 0;

    const frame = (now: number): void => {
      rafId = requestAnimationFrame(frame);
      const elapsed = now - last;
      if (elapsed < FRAME_BUDGET_MS) return;
      // 保留溢出时间，避免在 60Hz 屏上「33ms / 50ms」交替而抖动到约 24fps
      last = now - (elapsed % FRAME_BUDGET_MS);
      const dt = Math.min(0.05, elapsed / 1000) * motionScale;
      time += dt;

      // 情绪参数平滑过渡
      const target = MOODS[trackRef.current];
      const blend = 1 - Math.exp(-dt / MOOD_BLEND_SECONDS);
      mood.rain += (target.rain - mood.rain) * blend;
      mood.rainAlpha += (target.rainAlpha - mood.rainAlpha) * blend;
      mood.rainSpeed += (target.rainSpeed - mood.rainSpeed) * blend;
      mood.slant += (target.slant - mood.slant) * blend;
      mood.mist += (target.mist - mood.mist) * blend;
      mood.mote += (target.mote - mood.mote) * blend;
      mood.moteRise += (target.moteRise - mood.moteRise) * blend;
      mood.warm += (target.warm - mood.warm) * blend;
      mood.spark += (target.spark - mood.spark) * blend;

      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'source-over';

      // 1) 低位冷雾：三团缓慢横移的柔光，避开画面中上部的人脸
      if (mood.mist > 0.01) {
        const rx = width * 0.58;
        const ry = height * 0.3;
        for (let i = 0; i < 3; i += 1) {
          const span = width + rx * 2;
          const x =
            ((i * 0.37 * span + time * (9 + i * 4)) % span) - rx;
          const y = height * (0.7 + i * 0.11);
          ctx.globalAlpha = mood.mist * (0.2 - i * 0.035);
          ctx.drawImage(mistSprite, x - rx, y - ry, rx * 2, ry * 2);
        }
        ctx.globalAlpha = 1;
      }

      // 2) 斜向微细雨丝：三层景深各一次 stroke
      const sinSlant = Math.sin(mood.slant);
      const cosSlant = Math.cos(mood.slant);
      const activeRain = Math.round(
        RAIN_POOL * mood.rain * areaFactor * densityScale
      );
      ctx.lineCap = 'butt';
      for (let layer = 0; layer < RAIN_LAYERS.length; layer += 1) {
        const spec = RAIN_LAYERS[layer];
        ctx.beginPath();
        for (let i = layer; i < activeRain; i += 3) {
          const drop = rain[i];
          const step = drop.speed * mood.rainSpeed * dt;
          drop.x -= sinSlant * step;
          drop.y += cosSlant * step;
          if (drop.y - cosSlant * drop.len > height || drop.x + drop.len < 0) {
            respawnDrop(drop, false);
          }
          ctx.moveTo(drop.x, drop.y);
          ctx.lineTo(drop.x + sinSlant * drop.len, drop.y - cosSlant * drop.len);
        }
        ctx.strokeStyle = `rgba(196, 208, 226, ${(
          mood.rainAlpha * spec.alpha
        ).toFixed(3)})`;
        ctx.lineWidth = spec.width;
        ctx.stroke();
      }

      // 3) 缓慢上升飘散的暗金 / 幽蓝灰烬微粒（加色混合，带柔光晕）
      const activeMotes = Math.round(
        MOTE_POOL * mood.mote * areaFactor * densityScale
      );
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < activeMotes; i += 1) {
        const mote = motes[i];
        mote.y -= mote.rise * mood.moteRise * dt;
        mote.x +=
          Math.sin(time * mote.swayFreq + mote.phase) * mote.swayAmp * dt;
        if (mote.y < -12) respawnMote(mote, false);

        const edge = Math.min(
          1,
          mote.y / (height * 0.14),
          (height - mote.y) / (height * 0.14)
        );
        if (edge <= 0) continue;
        const twinkleAmp = 0.28 + mood.spark * 0.42;
        const flicker =
          1 - twinkleAmp + twinkleAmp * Math.sin(time * mote.twinkle * 2.4 + mote.phase);
        const alpha = mote.alpha * edge * flicker * 0.78;
        if (alpha <= 0.01) continue;

        // 个体色偏与情绪 warm 比较：每个微粒各自在幽蓝 ↔ 暗金之间柔和过渡
        const goldMix = clamp((mood.warm - mote.tint) * 4 + 0.5, 0, 1);
        const blueMix = 1 - goldMix;
        if (goldMix > 0.01) {
          ctx.globalAlpha = alpha * goldMix * 0.26;
          ctx.fillStyle = GOLD_GLOW;
          ctx.beginPath();
          ctx.arc(mote.x, mote.y, mote.r * 3.4, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = alpha * goldMix;
          ctx.fillStyle = GOLD_CORE;
          ctx.beginPath();
          ctx.arc(mote.x, mote.y, mote.r, 0, TAU);
          ctx.fill();
        }
        if (blueMix > 0.01) {
          ctx.globalAlpha = alpha * blueMix * 0.26;
          ctx.fillStyle = BLUE_GLOW;
          ctx.beginPath();
          ctx.arc(mote.x, mote.y, mote.r * 3.4, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = alpha * blueMix;
          ctx.fillStyle = BLUE_CORE;
          ctx.beginPath();
          ctx.arc(mote.x, mote.y, mote.r, 0, TAU);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    };

    rafId = requestAnimationFrame(frame);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="df-atmosphere-overlay"
      aria-hidden="true"
    />
  );
};
