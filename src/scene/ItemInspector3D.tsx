import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  ContactShadows,
  Environment,
  Lightformer,
  OrbitControls,
} from '@react-three/drei';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import { BookOpen, Orbit, Rotate3D, RotateCcw, X } from 'lucide-react';
import * as THREE from 'three';
import type { InventoryItem } from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { createDarkFantasyGLTFLoader, resolveAssetUrl } from './gltfLoader';
import { ProceduralRelicModel } from './ProceduralAltarFallback';
import {
  ASH_PARTICLE_FRAGMENT,
  ASH_PARTICLE_VERTEX,
  AURA_PARTICLE_FRAGMENT,
  AURA_PARTICLE_VERTEX,
  RELIC_RIM_FRAGMENT_MAIN,
  RELIC_RIM_FRAGMENT_PARS,
  RELIC_RIM_VERTEX_MAIN,
  RELIC_RIM_VERTEX_PARS,
} from './shaders/relicInspectorShaders';

interface ItemInspector3DProps {
  item: InventoryItem;
  onClose: () => void;
  /** 打开「圣堂卷宗」的圣物图鉴页签，便于在检视器内直接切换圣物（可选） */
  onOpenReliquary?: () => void;
}

/**
 * 暗纹线索文案：把「」内的铭文 / 低语单独提亮（纯展示，不改动文案本身）。
 * `clueHint` 来自 `storyGraph.json` 的 `items[id].clueHint`。
 */
function renderClueText(clueHint: string): React.ReactNode {
  return clueHint
    .split(/(「[^」]*」)/g)
    .map((part, idx) =>
      part.startsWith('「') && part.endsWith('」') ? (
        <mark key={idx}>{part}</mark>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
}

type Vec3Tuple = [number, number, number];

interface LoadedRelic {
  scene: THREE.Group;
  /** 归一化后模型底部的世界高度，展台 / 符文阵 / 接触阴影都贴着它放置 */
  floorY: number;
  /** 模型预留的特效挂点（归一化后的根空间坐标），没有预留时为 null */
  anchor: THREE.Vector3 | null;
  /** 带自发光贴图的 PBR 材质及其原始强度，用于火苗 / 炭火的摇曳 */
  emissiveMaterials: Array<{
    material: THREE.MeshStandardMaterial;
    base: number;
  }>;
}

/**
 * 氛围特效层（地面、符文阵、灰烬微粒、挂点光效）专用图层。
 * 主相机同时渲染 0 / 1 两层，而 ContactShadows 的正交相机与聚光灯阴影相机只渲染 0 层，
 * 因此这些半透明特效不会被烘焙进接触阴影或阴影贴图。
 */
const FX_LAYER = 1;

/** 圣物归一化后的最大边长（.glb 与程序化 fallback 共用） */
const RELIC_FIT_SIZE = 1.6;
const CAMERA_POSITION: Vec3Tuple = [0, 0.85, 3.3];
const ORBIT_TARGET: Vec3Tuple = [0, -0.14, 0];
const DEFAULT_FLOOR_Y = -0.9;

/** 自动缓转角速度（OrbitControls：2.0 ≈ 30 秒一圈），0.9 ≈ 67 秒一圈 */
const AUTO_ROTATE_SPEED = 0.9;
/** 拖拽结束后延迟恢复自动缓转的时间 */
const AUTO_ROTATE_RESUME_MS = 1400;
/** 「重置视角」平滑复位的时长 */
const VIEW_RESET_SECONDS = 0.7;

/** 符文阵最外圈半径（世界单位） */
const RUNE_RADIUS = 0.88;
const RUNE_TEXTURE_SIZE = 1024;
const GROUND_RADIUS = 2.3;
/** 灰烬微粒分布圆柱 */
const ASH_RADIUS = 1.9;
const ASH_HEIGHT = 2.6;

/** 双层石质展台：圣物底部落在展台顶面，地面 / 符文阵整体下沉 DAIS_HEIGHT */
const DAIS_HEIGHT = 0.08;
const DAIS_TOP_RADIUS = 0.56;
/** 展台顶面可用的最大底部半径：模型底部超出它（如断剑自带的大型祭坛）时不使用展台 */
const DAIS_MAX_BASE_RADIUS = DAIS_TOP_RADIUS - 0.04;
/** 测量模型底部水平半径时取样的高度范围（世界单位） */
const BASE_SAMPLE_HEIGHT = 0.06;
/**
 * 接触阴影地面尺寸。保持常量：drei 的 ContactShadows 会在 scale 变化时重建渲染目标与网格，
 * 而旧资源不会自动释放（见 RelicContactShadows）。
 */
const CONTACT_SHADOW_SCALE = 3.4;

/** 挂点氛围光源规格 */
interface AuraLightSpec {
  color: string;
  /** 可选：随时间混入的第二种颜色（提灯暖琥珀火芯里游走的幽蓝） */
  mixColor?: string;
  mix?: number;
  mixSpeed?: number;
  intensity: number;
  distance: number;
  /** 相对挂点的位置偏移（世界单位） */
  offset: Vec3Tuple;
  /** 0..1：强度随闪烁曲线起伏的幅度 */
  flicker: number;
  speed: number;
  phase: number;
}

/** 挂点氛围微粒层规格（提灯火星 / 盐雾 / 香炉青烟） */
interface AuraLayerSpec {
  name: string;
  count: number;
  seed: number;
  blending: THREE.Blending;
  /** 生命速度范围（周期/秒） */
  speed: [number, number];
  /** 单个生命周期内上升的高度（世界单位） */
  rise: number;
  /** 绕竖轴盘旋的角速度（弧度/秒） */
  spin: number;
  /** 出生半径与生命周期末端的额外展开半径 */
  radius: number;
  spread: number;
  /** 粒径（世界单位）与末端放大倍率 */
  size: number;
  sizeGrow: number;
  /** 0..1：亮度闪烁幅度（火星） */
  twinkle: number;
  /** 高亮核心强度（> 0 时可被 Bloom 拾取） */
  core: number;
  opacity: number;
  colorA: string;
  colorB: string;
  /** 相对挂点的起始高度偏移（世界单位） */
  offsetY: number;
}

/** 每件圣物的边缘光 / 呼吸光色调与专属挂点特效 */
interface RelicAuraProfile {
  rimWarm: string;
  rimCold: string;
  rimPower: number;
  rimStrength: number;
  pulseColor: string;
  pulseStrength: number;
  /** 地面符文阵的色调 */
  runeColor: string;
  /** .glb 中预留的特效挂点节点名 */
  anchorName?: string;
  /** 挂点缺失（走程序化 fallback）时，相对归一化包围盒的兜底位置（0..1） */
  fallbackAnchor?: Vec3Tuple;
  /** 自发光贴图（火苗 / 炭火）的闪烁幅度与速度 */
  emissive?: { amount: number; speed: number };
  /**
   * 强制使用双层石质展台。缺省按模型底部半径自动判断（自带大型基座的模型放不下展台）；
   * 独立断剑这类「底部很窄、理应落在展台上」的圣物显式开启，避免换模型后被误判。
   */
  useDais?: boolean;
  /**
   * 归一化后整体下沉的量（世界单位，缺省 0）。给高挑圣物的顶部留出画面上缘的余量，
   * 同时让环绕中心更贴近模型中心，360° 旋转时不易甩出画框。
   */
  centerOffsetY?: number;
  /**
   * 机位跟随补光：玩家 360° 转到背面时，正对相机的一面仍有光可读
   * （断剑背面的「别拔。——十三」、徽章背面的「XIII / 拾叁」不再落入暗部）。
   */
  viewFill?: { color: string; intensity: number };
  lights?: AuraLightSpec[];
  layers?: AuraLayerSpec[];
}

const DEFAULT_AURA_PROFILE: RelicAuraProfile = {
  rimWarm: '#d9b56c',
  rimCold: '#7fa6de',
  rimPower: 2.6,
  rimStrength: 0.85,
  pulseColor: '#e0a658',
  pulseStrength: 0.26,
  runeColor: '#c9973f',
};

const AURA_PROFILES: Record<string, RelicAuraProfile> = {
  // 符文断剑：冷金菲涅尔 + 符文呼吸光
  // 独立竖直断剑（不含石台）：显式落在双层展台上；整体下沉 0.1 给剑首留出画面上缘余量；
  // 背面刻着「别拔。——十三」，用一束提灯冷光色调的机位补光保证转到背面时铭文可读。
  rune_sword: {
    rimWarm: '#e2c27c',
    rimCold: '#8fa9d2',
    rimPower: 2.6,
    rimStrength: 0.85,
    pulseColor: '#e0a658',
    pulseStrength: 0.26,
    runeColor: '#c9973f',
    useDais: true,
    centerOffsetY: 0.1,
    viewFill: { color: '#dfe9ff', intensity: 4 },
  },
  // 灰烬徽章：苍蓝星纹呼吸光；背面钥匙孔上下刻着「XIII」「拾叁」，机位补光保证转到背面时可读
  ash_medallion: {
    rimWarm: '#a9cdf5',
    rimCold: '#5f93dc',
    rimPower: 2.4,
    rimStrength: 0.9,
    pulseColor: '#7db4ff',
    pulseStrength: 0.32,
    runeColor: '#6f9fe0',
    viewFill: { color: '#ffe9cc', intensity: 1.6 },
  },
  // 古铜提灯：幽蓝 / 暖琥珀混合摇曳火光 + 上升火星与盐雾
  brass_lantern: {
    rimWarm: '#f0b264',
    rimCold: '#6aaef8',
    rimPower: 2.4,
    rimStrength: 0.8,
    pulseColor: '#f0a04a',
    pulseStrength: 0.2,
    runeColor: '#d0a04c',
    anchorName: 'Lantern_Flame',
    fallbackAnchor: [0.5, 0.45, 0.5],
    emissive: { amount: 0.42, speed: 8.5 },
    lights: [
      {
        color: '#ffb066',
        mixColor: '#6fb4ff',
        mix: 0.45,
        mixSpeed: 0.9,
        intensity: 0.6,
        distance: 2.8,
        offset: [0, 0.17, 0],
        flicker: 0.45,
        speed: 7.3,
        phase: 0,
      },
      {
        color: '#6fb4ff',
        intensity: 0.34,
        distance: 3.2,
        offset: [0, 0.3, 0],
        flicker: 0.75,
        speed: 1.7,
        phase: 1.3,
      },
    ],
    layers: [
      {
        name: 'lantern-sparks',
        count: 140,
        seed: 0x1a27e,
        blending: THREE.AdditiveBlending,
        speed: [0.16, 0.46],
        rise: 1.1,
        spin: 0.5,
        radius: 0.03,
        spread: 0.34,
        size: 0.017,
        sizeGrow: 0.5,
        twinkle: 0.85,
        core: 0.8,
        opacity: 1,
        colorA: '#ffb45a',
        colorB: '#7fc0ff',
        offsetY: 0.16,
      },
      {
        name: 'lantern-salt-mist',
        count: 48,
        seed: 0x5a17,
        blending: THREE.AdditiveBlending,
        speed: [0.05, 0.12],
        rise: 0.95,
        spin: 0.25,
        radius: 0.06,
        spread: 0.3,
        size: 0.075,
        sizeGrow: 2.2,
        twinkle: 0,
        core: 0,
        opacity: 0.1,
        colorA: '#d6e4f4',
        colorB: '#8fb2dc',
        offsetY: 0.1,
      },
    ],
  },
  // 青铜香炉权杖：暗红微弱炭火 + 缓慢盘旋上升的半透明青烟
  censer_staff: {
    rimWarm: '#d2743e',
    rimCold: '#7d9a94',
    rimPower: 2.5,
    rimStrength: 0.78,
    pulseColor: '#b8381c',
    pulseStrength: 0.2,
    runeColor: '#b0683c',
    anchorName: 'Censer_Embers',
    fallbackAnchor: [0.55, 0.75, 0.5],
    emissive: { amount: 0.3, speed: 1.5 },
    lights: [
      {
        color: '#b3261a',
        intensity: 0.2,
        distance: 2.4,
        offset: [0, 0.05, 0],
        flicker: 0.3,
        speed: 1.4,
        phase: 0.4,
      },
    ],
    layers: [
      {
        name: 'censer-smoke',
        count: 96,
        seed: 0xc35e,
        blending: THREE.NormalBlending,
        speed: [0.045, 0.1],
        rise: 1.25,
        spin: 0.75,
        radius: 0.03,
        spread: 0.2,
        size: 0.1,
        sizeGrow: 2.8,
        twinkle: 0,
        core: 0,
        opacity: 0.28,
        colorA: '#a9c2ba',
        colorB: '#6f9089',
        offsetY: 0.1,
      },
    ],
  },
};

function getRelicAuraProfile(itemId: string): RelicAuraProfile {
  return Object.hasOwn(AURA_PROFILES, itemId)
    ? AURA_PROFILES[itemId]
    : DEFAULT_AURA_PROFILE;
}

type RelicRimUniforms = ReturnType<typeof createRelicRimUniforms>;

/**
 * 菲涅尔边缘光 + 呼吸自发光共享 uniform。
 * 每件圣物一份：所有被注入的材质引用同一批 `{ value }` 对象，由 RelicStage 每帧统一推进时间。
 */
function createRelicRimUniforms(profile: RelicAuraProfile) {
  return {
    uRelicTime: { value: 0 },
    uRimWarm: { value: new THREE.Color(profile.rimWarm) },
    uRimCold: { value: new THREE.Color(profile.rimCold) },
    uRimPower: { value: profile.rimPower },
    uRimStrength: { value: profile.rimStrength },
    uPulseColor: { value: new THREE.Color(profile.pulseColor) },
    uPulseStrength: { value: profile.pulseStrength },
  };
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(max-width: 768px), (pointer: coarse)').matches
      : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px), (pointer: coarse)');
    const update = () => setIsMobile(mq.matches);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  return isMobile;
}

/** 确定性伪随机数，保证程序化纹理每次生成结果一致 */
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** 0..1 的平滑闪烁曲线（多频正弦叠加），用于火苗摇曳与炭火呼吸 */
function flicker(t: number, speed: number, phase: number): number {
  return (
    0.5 +
    0.5 *
      (0.55 * Math.sin(t * speed + phase) +
        0.3 * Math.sin(t * speed * 2.31 + phase * 1.7) +
        0.15 * Math.sin(t * speed * 4.13 + phase * 0.6))
  );
}

/** 暗黑径向渐变氛围底（屏幕空间背景），逐像素带抖动以避免暗部色带 */
function createBackdropTexture(size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');

  const image = ctx.createImageData(size, size);
  const inner = [27, 33, 50];
  const mid = [12, 14, 22];
  const outer = [4, 5, 8];
  const rand = mulberry32(0x0a11ce);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5;
      const dy = ((y + 0.5) / size - 0.4) * 1.15;
      const r = Math.min(Math.sqrt(dx * dx + dy * dy) / 0.62, 1);
      const stops = r < 0.45 ? inner : r < 0.8 ? [0, 1, 2].map((i) => mix(inner[i], mid[i], (r - 0.45) / 0.35)) : [0, 1, 2].map((i) => mix(mid[i], outer[i], (r - 0.8) / 0.2));
      const offset = (y * size + x) * 4;
      for (let i = 0; i < 3; i++) {
        image.data[offset + i] = stops[i] + (rand() - 0.5);
      }
      image.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 地面圆盘 alphaMap：中心不透明，边缘渐隐到背景中 */
function createRadialFadeTexture(size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');

  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5;
      const dy = (y + 0.5) / size - 0.5;
      const r = Math.min(Math.sqrt(dx * dx + dy * dy) / 0.5, 1);
      const fade = THREE.MathUtils.smoothstep(r, 0.42, 1);
      const value = Math.round((1 - fade) * 255);
      const offset = (y * size + x) * 4;
      image.data[offset] = value;
      image.data[offset + 1] = value;
      image.data[offset + 2] = value;
      image.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

/** 在 3×5 点阵上随机生成一笔竖干加若干斜笔的符文字形 */
function createRuneGlyph(rand: () => number): Array<[number, number, number, number]> {
  const strokes: Array<[number, number, number, number]> = [];
  const staveX = rand() < 0.7 ? 0 : rand() < 0.5 ? -1 : 1;
  strokes.push([staveX, -2, staveX, 2]);
  const count = 2 + Math.floor(rand() * 2);
  for (let i = 0; i < count; i++) {
    const y0 = Math.floor(rand() * 5) - 2;
    const x1 = staveX + (rand() < 0.5 ? -1 : 1);
    if (Math.abs(x1) > 1) continue;
    const y1 = THREE.MathUtils.clamp(y0 + (rand() < 0.5 ? 1 : -1), -2, 2);
    strokes.push([staveX, y0, x1, y1]);
  }
  return strokes;
}

/** 程序化暗金哥特符文阵：同心环 + 刻度 + 八芒星 + 环形符文带（白线黑底，叠加混合时由材质着色） */
function createRuneCircleTexture(size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  ctx.translate(size / 2, size / 2);
  ctx.strokeStyle = '#fff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(255, 255, 255, 0.55)';
  ctx.shadowBlur = size * 0.01;

  const R = size / 2;
  const ring = (radius: number, width: number, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
  };

  ring(R * 0.955, size * 0.0022, 0.85);
  ring(R * 0.925, size * 0.006, 1);
  ring(R * 0.76, size * 0.003, 0.9);
  ring(R * 0.725, size * 0.0016, 0.75);
  ring(R * 0.4, size * 0.0024, 0.8);
  ring(R * 0.365, size * 0.0012, 0.6);

  // 内外环之间的刻度
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = size * 0.0018;
  for (let i = 0; i < 72; i++) {
    const angle = (i / 72) * Math.PI * 2;
    const inner = i % 6 === 0 ? R * 0.725 : R * 0.742;
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
    ctx.lineTo(Math.cos(angle) * R * 0.76, Math.sin(angle) * R * 0.76);
    ctx.stroke();
  }

  // 八芒星 {8/3}
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = size * 0.0028;
  ctx.beginPath();
  for (let i = 0; i <= 8; i++) {
    const angle = ((i * 3) / 8) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(angle) * R * 0.725;
    const y = Math.sin(angle) * R * 0.725;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // 内层交叠双正方形
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = size * 0.002;
  for (const offset of [0, Math.PI / 4]) {
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const angle = offset + (i / 4) * Math.PI * 2;
      const x = Math.cos(angle) * R * 0.4;
      const y = Math.sin(angle) * R * 0.4;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // 星芒顶点上的封印圆环
  ctx.lineWidth = size * 0.0022;
  for (let k = 0; k < 8; k++) {
    const angle = (k / 8) * Math.PI * 2 - Math.PI / 2;
    const cx = Math.cos(angle) * R * 0.725;
    const cy = Math.sin(angle) * R * 0.725;
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.9;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.012, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
  }

  // 环形符文带
  const rand = mulberry32(0x5e71c);
  const glyphRadius = R * 0.8425;
  const halfHeight = R * 0.0525;
  const halfWidth = R * 0.022;
  ctx.globalAlpha = 0.95;
  ctx.lineWidth = size * 0.0034;
  for (let i = 0; i < 24; i++) {
    ctx.save();
    ctx.rotate((i / 24) * Math.PI * 2);
    ctx.translate(0, -glyphRadius);
    ctx.beginPath();
    for (const [x0, y0, x1, y1] of createRuneGlyph(rand)) {
      ctx.moveTo(x0 * halfWidth, (-y0 * halfHeight) / 2);
      ctx.lineTo(x1 * halfWidth, (-y1 * halfHeight) / 2);
    }
    ctx.stroke();
    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 灰烬 / 尘埃微粒的 Geometry 与 ShaderMaterial（位置与随机种子在 CPU 端一次性生成） */
function createAshParticles(count: number): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
} {
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 4);
  const rand = mulberry32(0xa5b0f);

  for (let i = 0; i < count; i++) {
    const radius = ASH_RADIUS * Math.sqrt(rand());
    const angle = rand() * Math.PI * 2;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = rand() * ASH_HEIGHT;
    positions[i * 3 + 2] = Math.sin(angle) * radius;
    seeds[i * 4] = 0.035 + rand() * 0.075; // 上升速度（单位/秒）
    seeds[i * 4 + 1] = 0.008 + rand() * 0.018; // 粒径（世界单位）
    seeds[i * 4 + 2] = rand(); // 摆动相位
    seeds[i * 4 + 3] = 0.35 + rand() * 0.65; // 亮度
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 500 },
      uFloorY: { value: DEFAULT_FLOOR_Y },
      uHeight: { value: ASH_HEIGHT },
      uAshColor: { value: new THREE.Color('#a39c92') },
      uEmberColor: { value: new THREE.Color('#ffb060') },
    },
    vertexShader: ASH_PARTICLE_VERTEX,
    fragmentShader: ASH_PARTICLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  return { geometry, material };
}

/**
 * 挂点氛围微粒层的 Geometry 与 ShaderMaterial。
 * 轨迹完全在顶点着色器里由种子 + uniform 推出，CPU 端只存生命相位与随机种子。
 */
function createAuraLayer(
  spec: AuraLayerSpec,
  count: number
): { spec: AuraLayerSpec; geometry: THREE.BufferGeometry; material: THREE.ShaderMaterial } {
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 4);
  const rand = mulberry32(spec.seed);

  for (let i = 0; i < count; i++) {
    positions[i * 3 + 1] = rand(); // 初始生命相位
    seeds[i * 4] = spec.speed[0] + rand() * (spec.speed[1] - spec.speed[0]);
    seeds[i * 4 + 1] = rand(); // 粒径
    seeds[i * 4 + 2] = rand(); // 相位
    seeds[i * 4 + 3] = rand(); // 亮度
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 500 },
      uRise: { value: spec.rise },
      uSpin: { value: spec.spin },
      uRadius: { value: spec.radius },
      uSpread: { value: spec.spread },
      uSize: { value: spec.size },
      uSizeGrow: { value: spec.sizeGrow },
      uTwinkle: { value: spec.twinkle },
      uColorA: { value: new THREE.Color(spec.colorA) },
      uColorB: { value: new THREE.Color(spec.colorB) },
      uOpacity: { value: spec.opacity },
      uCore: { value: spec.core },
    },
    vertexShader: AURA_PARTICLE_VERTEX,
    fragmentShader: AURA_PARTICLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: spec.blending,
  });

  return { spec, geometry, material };
}

/**
 * 模型底部 BASE_SAMPLE_HEIGHT 高度内的最大水平半径（归一化后的根空间）。
 * 用来判断圣物能否稳妥地落在双层展台上：自带大型基座（如断剑的祭坛）的模型会放不下。
 */
function measureBaseRadius(root: THREE.Object3D, bottomY: number): number {
  const vertex = new THREE.Vector3();
  const limitY = bottomY + BASE_SAMPLE_HEIGHT;
  let maxRadius = 0;
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    const position = mesh.isMesh ? mesh.geometry?.attributes.position : undefined;
    if (!position) return;
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      if (vertex.y > limitY) continue;
      maxRadius = Math.max(maxRadius, Math.hypot(vertex.x, vertex.z));
    }
  });
  return maxRadius;
}

function isStandardMaterial(
  material: THREE.Material
): material is THREE.MeshStandardMaterial {
  return (material as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;
}

/**
 * 给标准 PBR 材质注入菲涅尔边缘光与呼吸自发光，返回撤销函数。
 * 只改写着色器源码与 uniform 引用，不克隆材质、不新增贴图；
 * 着色器程序随材质 `.dispose()` 由 three.js 一并释放。
 */
function injectRelicRim(
  material: THREE.MeshStandardMaterial,
  rimUniforms: RelicRimUniforms
): () => void {
  const previousCompile = material.onBeforeCompile;
  const previousCacheKey = material.customProgramCacheKey;

  // 取代统一 envMapIntensity = 1.5 的粗暴提亮：光滑金属反射更强，粗糙表面更克制
  material.envMapIntensity = THREE.MathUtils.clamp(
    0.85 + 0.35 * material.metalness - 0.25 * material.roughness,
    0.75,
    1.2
  );

  material.onBeforeCompile = (shader, renderer) => {
    previousCompile.call(material, shader, renderer);
    Object.assign(shader.uniforms, rimUniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\n${RELIC_RIM_VERTEX_PARS}`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\n${RELIC_RIM_VERTEX_MAIN}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${RELIC_RIM_FRAGMENT_PARS}`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\n${RELIC_RIM_FRAGMENT_MAIN}`
      );
  };
  material.customProgramCacheKey = () =>
    `${previousCacheKey.call(material)}|relic-rim-v1`;
  material.needsUpdate = true;

  return () => {
    material.onBeforeCompile = previousCompile;
    material.customProgramCacheKey = previousCacheKey;
    material.needsUpdate = true;
  };
}

/** 圣物贴图的各向异性过滤上限（实际取值不超过渲染器支持的上限） */
const RELIC_TEXTURE_ANISOTROPY = 16;

/** 标准 PBR 材质上承载贴图的槽位（ORM 贴图会同时出现在 roughness / metalness / ao 三个槽位） */
const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'emissiveMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
] as const;

/**
 * 为圣物贴图开启各向异性过滤。
 *
 * 断剑背面的铭文条只有约 0.04 个单位宽，贴图在这一方向上被压缩了三十多倍：
 * 普通三线性 mipmap 会按最大压缩率选层，把笔画平均成一条细线；各向异性过滤沿长轴多采样，
 * 铭文笔画才分辨得出来。斜视角下的金属 / 皮革纹理也因此更清晰。
 * 只改采样参数，不新增贴图，贴图仍随模型 `.dispose()` 释放。
 */
function sharpenRelicTextures(
  material: THREE.MeshStandardMaterial,
  maxAnisotropy: number
): void {
  const anisotropy = Math.min(RELIC_TEXTURE_ANISOTROPY, maxAnisotropy);
  if (anisotropy <= 1) return;
  const seen = new Set<THREE.Texture>();
  for (const slot of TEXTURE_SLOTS) {
    const texture = material[slot];
    if (!texture || seen.has(texture)) continue;
    seen.add(texture);
    texture.anisotropy = anisotropy;
    texture.needsUpdate = true;
  }
}

/**
 * 为模型开启投影 / 受影、注入边缘光并提高贴图采样质量。
 * 返回撤销函数（供 React 托管的程序化模型在卸载时还原）与带自发光贴图的材质列表。
 */
function prepareRelic(
  root: THREE.Object3D,
  rimUniforms: RelicRimUniforms,
  maxAnisotropy = 1
): {
  undo: () => void;
  emissiveMaterials: LoadedRelic['emissiveMaterials'];
} {
  const undo: Array<() => void> = [];
  const patched = new Set<THREE.Material>();
  const emissiveMaterials: LoadedRelic['emissiveMaterials'] = [];

  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];
    for (const material of materials) {
      if (!material || patched.has(material) || !isStandardMaterial(material)) {
        continue;
      }
      patched.add(material);
      undo.push(injectRelicRim(material, rimUniforms));
      sharpenRelicTextures(material, maxAnisotropy);
      if (material.emissiveMap) {
        emissiveMaterials.push({
          material,
          base: material.emissiveIntensity,
        });
      }
    }
  });

  return { undo: () => undo.forEach((restore) => restore()), emissiveMaterials };
}

/** 屏幕空间暗黑径向渐变背景，挂载时挂到 scene.background，卸载时还原并释放纹理 */
const RelicBackdrop: React.FC = () => {
  const scene = useThree((state) => state.scene);
  const texture = useMemo(() => createBackdropTexture(256), []);

  useLayoutEffect(() => {
    const previous = scene.background;
    scene.background = texture;
    return () => {
      scene.background = previous;
      texture.dispose();
    };
  }, [scene, texture]);

  return null;
};

/** 让主相机额外渲染特效层 */
const FxLayerCamera: React.FC = () => {
  const camera = useThree((state) => state.camera);

  useLayoutEffect(() => {
    camera.layers.enable(FX_LAYER);
    return () => {
      camera.layers.disable(FX_LAYER);
    };
  }, [camera]);

  return null;
};

/**
 * drei@10 的 ContactShadows 既不会在卸载时释放内部资源（源码中没有 dispose 调用），
 * 也不会在 `resolution` / `scale` / `color` 变化时释放被重建的渲染目标与地面几何体。
 * 这里在挂载期间临时包装 `gl.setRenderTarget` 记录它使用过的渲染目标，
 * 并在卸载或上述属性变化时连同地面网格一并释放，保证反复切换圣物不会累积显存。
 */
const RelicContactShadows: React.FC<{
  y: number;
  resolution: number;
}> = ({ y, resolution }) => {
  const gl = useThree((state) => state.gl);
  const groupRef = useRef<THREE.Group>(null);
  // 记录上一帧实际渲染的地面几何体与阴影贴图：属性变化时子组件会先换上新的资源，
  // 清理时再读当前网格只会释放到尚未上传的新资源，从而漏掉旧的
  const renderedGeometryRef = useRef<THREE.BufferGeometry | null>(null);
  const renderedShadowMapRef = useRef<THREE.Texture | null>(null);
  const seenRef = useRef<
    Set<THREE.WebGLRenderTarget<THREE.Texture | THREE.Texture[]>>
  >(new Set());

  useFrame(() => {
    const plane = groupRef.current?.children[0] as THREE.Mesh | undefined;
    renderedGeometryRef.current = plane?.geometry ?? null;
    renderedShadowMapRef.current =
      (plane?.material as THREE.MeshBasicMaterial | undefined)?.map ?? null;
  });

  useLayoutEffect(() => {
    const seen = seenRef.current;
    const original = gl.setRenderTarget;
    gl.setRenderTarget = (target, ...rest) => {
      if (target) seen.add(target);
      return original.call(gl, target, ...rest);
    };

    return () => {
      gl.setRenderTarget = original;
    };
  }, [gl]);

  useLayoutEffect(() => {
    const seen = seenRef.current;
    return () => {
      renderedGeometryRef.current?.dispose();
      const shadowMap = renderedShadowMapRef.current;
      for (const target of seen) {
        const texture = target.texture;
        if (Array.isArray(texture)) continue;
        // 接触阴影的两张目标均为 resolution² 的 8 位纹理；后处理链使用的是半浮点目标
        const isContactTarget =
          texture === shadowMap ||
          (texture.type === THREE.UnsignedByteType &&
            target.width === resolution &&
            target.height === resolution);
        if (isContactTarget) target.dispose();
      }
      seen.clear();
    };
  }, [gl, resolution]);

  return (
    <ContactShadows
      ref={groupRef}
      position={[0, y, 0]}
      renderOrder={3}
      opacity={0.82}
      scale={CONTACT_SHADOW_SCALE}
      blur={2.2}
      far={1.25}
      resolution={resolution}
      color="#000000"
    />
  );
};

/**
 * 圣物脚下的舞台：双层石质展台（嵌古铜金环）、渐隐地面、接触阴影、旋转符文阵与上升的灰烬微粒。
 * 展台以下全部属于特效层（FX_LAYER），不参与接触阴影与聚光灯阴影的烘焙。
 */
const RelicStage: React.FC<{
  floorY: number;
  hasDais: boolean;
  isMobile: boolean;
  rimUniforms: RelicRimUniforms;
  runeColor: string;
}> = ({ floorY, hasDais, isMobile, rimUniforms, runeColor }) => {
  const gl = useThree((state) => state.gl);
  const runeRef = useRef<THREE.Mesh>(null);

  const textures = useMemo(() => {
    const anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
    const groundFade = createRadialFadeTexture(128);
    const runeCircle = createRuneCircleTexture(RUNE_TEXTURE_SIZE);
    runeCircle.anisotropy = anisotropy;
    return { groundFade, runeCircle };
  }, [gl]);

  const ash = useMemo(
    () => createAshParticles(isMobile ? 70 : 150),
    [isMobile]
  );

  // 有展台时圣物落在展台顶面，地面 / 符文阵 / 接触阴影整体下沉 DAIS_HEIGHT
  const groundY = hasDais ? floorY - DAIS_HEIGHT : floorY;
  const runePlaneSize = (RUNE_RADIUS * 2) / 0.955;

  useEffect(
    () => () => {
      textures.groundFade.dispose();
      textures.runeCircle.dispose();
    },
    [textures]
  );

  useEffect(
    () => () => {
      ash.geometry.dispose();
      ash.material.dispose();
    },
    [ash]
  );

  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    const breath = 0.5 + 0.5 * Math.sin(t * 0.9);

    rimUniforms.uRelicTime.value = t;

    const uniforms = ash.material.uniforms;
    const camera = state.camera as THREE.PerspectiveCamera;
    uniforms.uTime.value = t;
    uniforms.uFloorY.value = groundY;
    uniforms.uScale.value =
      (state.size.height * state.viewport.dpr * 0.5) /
      Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));

    if (runeRef.current) {
      runeRef.current.rotation.z = t * 0.07;
      (runeRef.current.material as THREE.MeshBasicMaterial).opacity =
        0.44 + 0.14 * breath;
    }
  });

  return (
    <>
      {/* 双层石质展台：圣物底部落在顶面，顶面嵌一圈古铜金环 */}
      {hasDais && (
      <group position={[0, groundY, 0]}>
        <mesh position={[0, DAIS_HEIGHT * 0.25, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[DAIS_TOP_RADIUS + 0.1, DAIS_TOP_RADIUS + 0.16, DAIS_HEIGHT * 0.5, 72]} />
          <meshStandardMaterial
            color="#2a2b33"
            roughness={0.82}
            metalness={0.12}
            envMapIntensity={0.4}
          />
        </mesh>
        <mesh position={[0, DAIS_HEIGHT * 0.75, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[DAIS_TOP_RADIUS, DAIS_TOP_RADIUS + 0.04, DAIS_HEIGHT * 0.5, 72]} />
          <meshStandardMaterial
            color="#34343d"
            roughness={0.7}
            metalness={0.18}
            envMapIntensity={0.5}
          />
        </mesh>
        <mesh position={[0, DAIS_HEIGHT * 0.5, 0]}>
          <cylinderGeometry args={[DAIS_TOP_RADIUS + 0.148, DAIS_TOP_RADIUS + 0.156, 0.012, 96, 1, true]} />
          <meshStandardMaterial
            color="#b89454"
            roughness={0.36}
            metalness={0.95}
            envMapIntensity={1.1}
          />
        </mesh>
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, DAIS_HEIGHT + 0.0015, 0]}
          receiveShadow
        >
          <ringGeometry args={[DAIS_TOP_RADIUS - 0.09, DAIS_TOP_RADIUS - 0.06, 96]} />
          <meshStandardMaterial
            color="#c9a45c"
            roughness={0.3}
            metalness={0.96}
            envMapIntensity={1.15}
          />
        </mesh>
      </group>
      )}

      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, groundY - 0.02, 0]}
        renderOrder={1}
        receiveShadow
        layers={FX_LAYER}
      >
        <circleGeometry args={[GROUND_RADIUS, 64]} />
        <meshStandardMaterial
          color="#62646e"
          roughness={0.7}
          metalness={0.05}
          envMapIntensity={0.35}
          alphaMap={textures.groundFade}
          transparent
          depthWrite={false}
        />
      </mesh>

      <mesh
        ref={runeRef}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, groundY - 0.01, 0]}
        renderOrder={2}
        layers={FX_LAYER}
      >
        <planeGeometry args={[runePlaneSize, runePlaneSize]} />
        <meshBasicMaterial
          map={textures.runeCircle}
          color={runeColor}
          transparent
          opacity={0.5}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>

      {/* 接触阴影贴在地面上：展台与圣物一起投下一圈柔和的环境遮蔽 */}
      <RelicContactShadows
        y={groundY - 0.004}
        resolution={isMobile ? 256 : 512}
      />

      <points
        geometry={ash.geometry}
        material={ash.material}
        frustumCulled={false}
        renderOrder={4}
        layers={FX_LAYER}
      />
    </>
  );
};

/**
 * 圣物挂点专属氛围特效：摇曳点光源 + 上升微粒（火星 / 盐雾 / 青烟）。
 * 所有 PointLight、粒子 Geometry 与 ShaderMaterial 都在组件卸载（关闭弹窗或切换圣物）时完整 `.dispose()`。
 */
const RelicAuraFx: React.FC<{
  anchor: THREE.Vector3;
  profile: RelicAuraProfile;
  isMobile: boolean;
}> = ({ anchor, profile, isMobile }) => {
  const lights = useMemo(
    () =>
      (profile.lights ?? []).map((spec) => {
        const light = new THREE.PointLight(
          spec.color,
          spec.intensity,
          spec.distance,
          2
        );
        light.position.set(spec.offset[0], spec.offset[1], spec.offset[2]);
        return {
          spec,
          light,
          baseColor: new THREE.Color(spec.color),
          mixColor: spec.mixColor ? new THREE.Color(spec.mixColor) : null,
        };
      }),
    [profile]
  );

  const layers = useMemo(
    () =>
      (profile.layers ?? []).map((spec) =>
        createAuraLayer(
          spec,
          isMobile ? Math.max(12, Math.round(spec.count * 0.5)) : spec.count
        )
      ),
    [profile, isMobile]
  );

  useEffect(
    () => () => {
      for (const { light } of lights) light.dispose();
    },
    [lights]
  );

  useEffect(
    () => () => {
      for (const { geometry, material } of layers) {
        geometry.dispose();
        material.dispose();
      }
    },
    [layers]
  );

  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    const camera = state.camera as THREE.PerspectiveCamera;
    const scale =
      (state.size.height * state.viewport.dpr * 0.5) /
      Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));

    for (const { spec, light, baseColor, mixColor } of lights) {
      const level = flicker(t, spec.speed, spec.phase);
      light.intensity = spec.intensity * (1 - spec.flicker * (1 - level));
      if (mixColor) {
        const mix =
          (spec.mix ?? 0) *
          (0.5 + 0.5 * Math.sin(t * (spec.mixSpeed ?? 1) + spec.phase));
        light.color.copy(baseColor).lerp(mixColor, mix);
      }
    }

    for (const { material } of layers) {
      material.uniforms.uTime.value = t;
      material.uniforms.uScale.value = scale;
    }
  });

  return (
    <group position={[anchor.x, anchor.y, anchor.z]}>
      {lights.map(({ spec, light }) => (
        <primitive key={`${spec.color}-${spec.phase}`} object={light} />
      ))}
      {layers.map(({ spec, geometry, material }) => (
        <points
          key={spec.name}
          geometry={geometry}
          material={material}
          position={[0, spec.offsetY, 0]}
          frustumCulled={false}
          renderOrder={5}
          layers={FX_LAYER}
        />
      ))}
    </group>
  );
};

type OrbitControlsHandle = React.ComponentRef<typeof OrbitControls>;

/**
 * 机位跟随补光：一束随相机移动的平行光（不投影），始终从相机左上方照向圣物。
 *
 * 场景主光固定在正面（聚光灯 + 暖色环境光），玩家 360° 转到背面时，正对相机的那一面会落入暗部；
 * 这束补光保证背面铭文（断剑「别拔。——十三」、徽章「XIII / 拾叁」）在任何方位都有光可读。
 * 偏移按相机距离等比缩放，缩放检视时光线与视线的夹角保持不变。
 * 平行光不创建阴影贴图，没有 GPU 资源，无需 dispose。
 */
const ViewFillLight: React.FC<{ color: string; intensity: number }> = ({
  color,
  intensity,
}) => {
  const lightRef = useRef<THREE.DirectionalLight>(null);
  const offset = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ camera }) => {
    const light = lightRef.current;
    if (!light) return;
    // 相机局部坐标下约 14° 的「左上方」偏移：略偏离光轴，刻痕起伏仍有明暗
    offset
      .set(-0.2, 0.16, 0)
      .multiplyScalar(camera.position.length())
      .applyQuaternion(camera.quaternion);
    light.position.copy(camera.position).add(offset);
  });

  return <directionalLight ref={lightRef} color={color} intensity={intensity} />;
};

/**
 * 检视机位控制：默认极慢的 360° 自动缓转（拖拽时暂停，松开后稍等片刻再恢复），
 * 并支持从任意机位平滑复位到最佳检视机位。
 */
const RelicCameraRig: React.FC<{ autoRotate: boolean; resetToken: number }> = ({
  autoRotate,
  resetToken,
}) => {
  const controlsRef = useRef<OrbitControlsHandle>(null);
  const camera = useThree((state) => state.camera);
  const [interacting, setInteracting] = useState(false);
  const resumeTimerRef = useRef(0);
  const resetRef = useRef<{
    from: THREE.Spherical;
    to: THREE.Spherical;
    elapsed: number;
  } | null>(null);

  useEffect(() => () => window.clearTimeout(resumeTimerRef.current), []);

  useEffect(() => {
    const controls = controlsRef.current;
    if (resetToken === 0 || !controls) return;

    // 先清掉拖拽 / 缩放残留的阻尼惯性，再从当前机位出发平滑复位
    const currentOffset = camera.position.clone().sub(controls.target);
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = true;
    controls.target.set(ORBIT_TARGET[0], ORBIT_TARGET[1], ORBIT_TARGET[2]);

    const from = new THREE.Spherical().setFromVector3(currentOffset);
    const to = new THREE.Spherical().setFromVector3(
      new THREE.Vector3(
        CAMERA_POSITION[0] - ORBIT_TARGET[0],
        CAMERA_POSITION[1] - ORBIT_TARGET[1],
        CAMERA_POSITION[2] - ORBIT_TARGET[2]
      )
    );
    // 沿最短的方位角路径转回去
    const deltaTheta = to.theta - from.theta;
    to.theta = from.theta + Math.atan2(Math.sin(deltaTheta), Math.cos(deltaTheta));
    resetRef.current = { from, to, elapsed: 0 };
  }, [resetToken, camera]);

  useFrame((_, delta) => {
    const anim = resetRef.current;
    const controls = controlsRef.current;
    if (!anim || !controls) return;

    anim.elapsed += Math.min(delta, 0.05);
    const t = Math.min(1, anim.elapsed / VIEW_RESET_SECONDS);
    const eased = 1 - Math.pow(1 - t, 3);
    const radius = THREE.MathUtils.lerp(anim.from.radius, anim.to.radius, eased);
    const phi = THREE.MathUtils.lerp(anim.from.phi, anim.to.phi, eased);
    const theta = THREE.MathUtils.lerp(anim.from.theta, anim.to.theta, eased);

    controls.target.set(ORBIT_TARGET[0], ORBIT_TARGET[1], ORBIT_TARGET[2]);
    camera.position.setFromSphericalCoords(radius, phi, theta).add(controls.target);
    camera.lookAt(controls.target);

    if (t >= 1) {
      resetRef.current = null;
      setInteracting(false);
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      target={ORBIT_TARGET}
      enablePan={false}
      enableDamping
      dampingFactor={0.07}
      autoRotate={autoRotate && !interacting}
      autoRotateSpeed={AUTO_ROTATE_SPEED}
      minDistance={1.4}
      maxDistance={4.2}
      maxPolarAngle={Math.PI * 0.53}
      onStart={() => {
        window.clearTimeout(resumeTimerRef.current);
        resetRef.current = null;
        setInteracting(true);
      }}
      onEnd={() => {
        window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = window.setTimeout(
          () => setInteracting(false),
          AUTO_ROTATE_RESUME_MS
        );
      }}
    />
  );
};

const InspectedMesh: React.FC<{ item: InventoryItem; isMobile: boolean }> = ({
  item,
  isMobile,
}) => {
  const profile = getRelicAuraProfile(item.id);
  const rimUniforms = useMemo(() => createRelicRimUniforms(profile), [profile]);
  const gl = useThree((state) => state.gl);
  const maxAnisotropy = gl.capabilities.getMaxAnisotropy();
  const [loaded, setLoaded] = useState<LoadedRelic | null>(null);
  const [layout, setLayout] = useState<{ floorY: number; hasDais: boolean }>({
    floorY: DEFAULT_FLOOR_Y,
    hasDais: true,
  });
  const [fxAnchor, setFxAnchor] = useState<{
    itemId: string;
    position: THREE.Vector3;
  } | null>(null);
  const rootRef = useRef<THREE.Group>(null);
  const fitRef = useRef<THREE.Group>(null);

  useEffect(() => {
    if (!item.modelSrc) {
      setLoaded(null);
      return;
    }

    let cancelled = false;
    const loader = createDarkFantasyGLTFLoader();
    loader.load(
      resolveAssetUrl(item.modelSrc),
      (gltf) => {
        if (cancelled) {
          assetPreloader.disposeObject3D(gltf.scene);
          return;
        }
        // Normalize scale & center for clean 360° inspection
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const scale = RELIC_FIT_SIZE / maxDim;
        const bottomY = (box.min.y - center.y) * scale;
        const centerOffsetY = profile.centerOffsetY ?? 0;
        gltf.scene.scale.setScalar(scale);
        gltf.scene.position.copy(center.multiplyScalar(-scale));
        // 居中高度微调：整体下沉，展台 / 地面随模型底部（floorY）一起下移
        gltf.scene.position.y -= centerOffsetY;
        gltf.scene.updateMatrixWorld(true);

        // 特效挂点：把 .glb 里预留的节点位置换算到归一化后的根空间
        const anchorNode = profile.anchorName
          ? gltf.scene.getObjectByName(profile.anchorName)
          : undefined;
        const anchor = anchorNode
          ? anchorNode.getWorldPosition(new THREE.Vector3())
          : null;

        const { emissiveMaterials } = prepareRelic(
          gltf.scene,
          rimUniforms,
          maxAnisotropy
        );
        setLoaded({
          scene: gltf.scene,
          floorY: bottomY - centerOffsetY,
          anchor,
          emissiveMaterials,
        });
        setLayout({
          floorY: bottomY - centerOffsetY,
          hasDais:
            profile.useDais ??
            measureBaseRadius(gltf.scene, bottomY) <= DAIS_MAX_BASE_RADIUS,
        });
        setFxAnchor(anchor ? { itemId: item.id, position: anchor } : null);
      },
      undefined,
      () => {
        if (!cancelled) setLoaded(null);
      }
    );

    return () => {
      cancelled = true;
    };
  }, [item.id, item.modelSrc, profile, rimUniforms, maxAnisotropy]);

  useEffect(() => {
    return () => {
      if (loaded) {
        assetPreloader.disposeObject3D(loaded.scene);
      }
    };
  }, [loaded]);

  // 程序化 fallback 模型：首帧前完成投影设置、边缘光注入、尺寸归一化与底部高度测量
  useLayoutEffect(() => {
    const root = rootRef.current;
    const fit = fitRef.current;
    if (!root || !fit || loaded) return;

    // 以未缩放状态测量，使其与 .glb 一样收敛到统一的检视尺寸并居中
    fit.scale.setScalar(1);
    fit.position.set(0, 0, 0);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = Math.min(
      1,
      RELIC_FIT_SIZE / Math.max(size.x, size.y, size.z, 0.001)
    );
    fit.scale.setScalar(scale);
    const centerOffsetY = profile.centerOffsetY ?? 0;
    fit.position.y = -center.y * scale - centerOffsetY;

    const { undo } = prepareRelic(root, rimUniforms, maxAnisotropy);
    const bottomY = (box.min.y - center.y) * scale;
    const floorY = Number.isFinite(bottomY)
      ? bottomY - centerOffsetY
      : DEFAULT_FLOOR_Y;
    setLayout({
      floorY,
      hasDais:
        profile.useDais ??
        measureBaseRadius(root, bottomY) <= DAIS_MAX_BASE_RADIUS,
    });
    const [fx, fy, fz] = profile.fallbackAnchor ?? [];
    setFxAnchor(
      fx !== undefined && fy !== undefined && fz !== undefined
        ? {
            itemId: item.id,
            position: new THREE.Vector3(
              box.min.x + size.x * fx,
              box.min.y + size.y * fy,
              box.min.z + size.z * fz
            ),
          }
        : null
    );
    return undo;
  }, [loaded, item.id, profile, rimUniforms, maxAnisotropy]);

  // 火苗 / 炭火自发光随闪烁曲线起伏（符文断剑与灰烬徽章由着色器内的呼吸节律负责）
  useFrame((state) => {
    const emissive = profile.emissive;
    if (!emissive || !loaded) return;
    const t = state.clock.getElapsedTime();
    const level = 1 - emissive.amount * (1 - flicker(t, emissive.speed, 0.7));
    for (const { material, base } of loaded.emissiveMaterials) {
      material.emissiveIntensity = base * level;
    }
  });

  // 切换圣物时旧模型会保留到新模型就位，这段时间不显示旧挂点的特效
  const activeAnchor = fxAnchor?.itemId === item.id ? fxAnchor.position : null;
  const hasAuraFx = Boolean(profile.lights?.length || profile.layers?.length);

  return (
    <>
      <group ref={rootRef}>
        {loaded ? (
          <primitive object={loaded.scene} />
        ) : (
          <group ref={fitRef}>
            <ProceduralRelicModel itemId={item.id} />
          </group>
        )}
      </group>
      <RelicStage
        floorY={layout.floorY}
        hasDais={layout.hasDais}
        isMobile={isMobile}
        rimUniforms={rimUniforms}
        runeColor={profile.runeColor}
      />
      {activeAnchor && hasAuraFx && (
        <RelicAuraFx
          key={item.id}
          anchor={activeAnchor}
          profile={profile}
          isMobile={isMobile}
        />
      )}
      {profile.viewFill && (
        <ViewFillLight
          color={profile.viewFill.color}
          intensity={profile.viewFill.intensity}
        />
      )}
    </>
  );
};

export const ItemInspector3D: React.FC<ItemInspector3DProps> = ({
  item,
  onClose,
  onOpenReliquary,
}) => {
  const isMobile = useIsMobileViewport();
  const shadowMapSize = isMobile ? 1024 : 2048;
  const [autoRotate, setAutoRotate] = useState(true);
  const [resetToken, setResetToken] = useState(0);

  return (
    <div className="df-modal-backdrop" role="dialog" aria-modal="true">
      <div className="df-inspector-card">
        <div className="df-inspector-header">
          <div className="df-inspector-title-group">
            <span className="df-kicker">RELIQUARY INSPECTION · 360°</span>
            <h2>{item.name}</h2>
          </div>
          <div className="df-inspector-header-actions">
            {onOpenReliquary && (
              <button
                type="button"
                className="df-icon-btn df-icon-btn-wide"
                onClick={onOpenReliquary}
                aria-label="打开圣物图鉴"
                title="圣物图鉴 · 切换检视其他圣物"
              >
                <BookOpen size={15} />
                <span>图鉴</span>
              </button>
            )}
            <button
              type="button"
              className="df-icon-btn"
              onClick={onClose}
              aria-label="关闭检视"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="df-inspector-body">
          <div className="df-inspector-viewport">
            <Canvas
              shadows
              dpr={isMobile ? [1, 1.5] : [1, 2]}
              camera={{
                position: CAMERA_POSITION,
                fov: 36,
                near: 0.1,
                far: 40,
              }}
              gl={{
                antialias: !isMobile,
                toneMapping: THREE.ACESFilmicToneMapping,
                toneMappingExposure: 1.1,
                powerPreference: 'high-performance',
              }}
            >
              <RelicBackdrop />
              <FxLayerCamera />

              <Environment resolution={128} frames={1}>
                <Lightformer
                  form="ring"
                  intensity={1.5}
                  color="#f0c77c"
                  position={[2, 4, 3]}
                  scale={[5, 5, 1]}
                />
                <Lightformer
                  form="rect"
                  intensity={1.1}
                  color="#6c89b8"
                  position={[-4, 1, -2]}
                  scale={[5, 4, 1]}
                />
              </Environment>
              <ambientLight intensity={0.25} />
              <spotLight
                position={[2.5, 3.8, 3.2]}
                angle={0.45}
                penumbra={0.8}
                intensity={9}
                color="#f5c678"
                castShadow
                shadow-mapSize-width={shadowMapSize}
                shadow-mapSize-height={shadowMapSize}
                shadow-camera-near={1.5}
                shadow-camera-far={11}
                shadow-focus={0.85}
                shadow-bias={-0.0003}
                shadow-normalBias={0.02}
              />
              <pointLight
                position={[-2.5, -1.2, -2]}
                intensity={1.1}
                color="#5d7cb0"
              />

              <InspectedMesh item={item} isMobile={isMobile} />

              <RelicCameraRig autoRotate={autoRotate} resetToken={resetToken} />

              <EffectComposer multisampling={isMobile ? 0 : 4}>
                <Bloom
                  mipmapBlur
                  luminanceThreshold={0.9}
                  luminanceSmoothing={0.3}
                  intensity={isMobile ? 0.42 : 0.58}
                  radius={0.72}
                />
                <Vignette eskil={false} offset={0.28} darkness={0.74} />
              </EffectComposer>
            </Canvas>
            <div className="df-inspector-hint">
              <Rotate3D size={14} />
              <span>拖拽 360° 旋转 · 滚轮缩放</span>
            </div>
            <div className="df-inspector-tools">
              <button
                type="button"
                className={`df-relic-tool-btn ${autoRotate ? 'is-active' : ''}`}
                aria-pressed={autoRotate}
                onClick={() => setAutoRotate((prev) => !prev)}
                title="自动缓转（拖拽时自动暂停）"
              >
                <Orbit size={14} />
                <span>自动缓转 · {autoRotate ? '开' : '关'}</span>
              </button>
              <button
                type="button"
                className="df-relic-tool-btn"
                onClick={() => setResetToken((prev) => prev + 1)}
                title="平滑复位到最佳检视机位"
              >
                <RotateCcw size={14} />
                <span>重置视角</span>
              </button>
            </div>
          </div>

          <div className="df-inspector-lore">
            {item.clueHint && (
              <div
                className="df-clue-card"
                role="note"
                aria-label="暗纹线索"
                data-clue-item={item.id}
              >
                <div className="df-clue-card-tag">★ 暗纹线索</div>
                <p className="df-clue-card-text">
                  {renderClueText(item.clueHint)}
                </p>
              </div>
            )}
            <p className="df-lore-desc">{item.description}</p>
            {item.lore && (
              <blockquote className="df-lore-quote">“{item.lore}”</blockquote>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
