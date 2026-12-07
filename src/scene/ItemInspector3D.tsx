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
import { X, Rotate3D } from 'lucide-react';
import * as THREE from 'three';
import type { InventoryItem } from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { createDarkFantasyGLTFLoader, resolveAssetUrl } from './gltfLoader';
import { ProceduralRelicModel } from './ProceduralAltarFallback';
import {
  ASH_PARTICLE_FRAGMENT,
  ASH_PARTICLE_VERTEX,
  RELIC_RIM_FRAGMENT_MAIN,
  RELIC_RIM_FRAGMENT_PARS,
  RELIC_RIM_VERTEX_MAIN,
  RELIC_RIM_VERTEX_PARS,
} from './shaders/relicInspectorShaders';

interface ItemInspector3DProps {
  item: InventoryItem;
  onClose: () => void;
}

interface LoadedRelic {
  scene: THREE.Group;
  /** 归一化后模型底部的世界高度，地面 / 符文阵 / 接触阴影都贴着它放置 */
  floorY: number;
}

/**
 * 氛围特效层（地面、符文阵、灰烬微粒）专用图层。
 * 主相机同时渲染 0 / 1 两层，而 ContactShadows 的正交相机与聚光灯阴影相机只渲染 0 层，
 * 因此这些半透明特效不会被烘焙进接触阴影或阴影贴图。
 */
const FX_LAYER = 1;

/** 圣物归一化后的最大边长（.glb 与程序化 fallback 共用） */
const RELIC_FIT_SIZE = 1.6;
const CAMERA_POSITION: [number, number, number] = [0, 0.85, 3.3];
const ORBIT_TARGET: [number, number, number] = [0, -0.14, 0];
const DEFAULT_FLOOR_Y = -0.9;

/** 符文阵最外圈半径（世界单位） */
const RUNE_RADIUS = 0.88;
const RUNE_TEXTURE_SIZE = 1024;
const GROUND_RADIUS = 2.3;
/** 灰烬微粒分布圆柱 */
const ASH_RADIUS = 1.9;
const ASH_HEIGHT = 2.6;

/**
 * 菲涅尔边缘光 + 呼吸自发光共享 uniform。
 * 所有被注入的材质引用同一批 `{ value }` 对象，由 RelicStage 每帧统一推进时间。
 */
const relicRimUniforms = {
  uRelicTime: { value: 0 },
  uRimWarm: { value: new THREE.Color('#d9b56c') },
  uRimCold: { value: new THREE.Color('#7fa6de') },
  uRimPower: { value: 2.6 },
  uRimStrength: { value: 0.85 },
  uPulseColor: { value: new THREE.Color('#e0a658') },
  uPulseStrength: { value: 0.26 },
};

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
function injectRelicRim(material: THREE.MeshStandardMaterial): () => void {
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
    Object.assign(shader.uniforms, relicRimUniforms);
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

/** 为模型开启投影 / 受影并注入边缘光，返回撤销函数（供 React 托管的程序化模型在卸载时还原） */
function prepareRelic(root: THREE.Object3D): () => void {
  const undo: Array<() => void> = [];
  const patched = new Set<THREE.Material>();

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
      undo.push(injectRelicRim(material));
    }
  });

  return () => undo.forEach((restore) => restore());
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
 * drei@10 的 ContactShadows 在卸载时不会释放任何内部资源（源码中没有 dispose 调用），
 * 地面网格与两张渲染目标都会泄漏。这里在挂载期间临时包装 `gl.setRenderTarget`
 * 记录它使用过的渲染目标，并在卸载（或 resolution 变化重建）时连同地面网格一并释放。
 */
const RelicContactShadows: React.FC<{ y: number; resolution: number }> = ({
  y,
  resolution,
}) => {
  const gl = useThree((state) => state.gl);
  const groupRef = useRef<THREE.Group>(null);
  // 记录上一帧实际渲染的地面几何体与阴影贴图：resolution 变化时子组件会先换上新的资源，
  // 清理时再读当前网格只会释放到尚未上传的新资源，从而漏掉旧的
  const renderedGeometryRef = useRef<THREE.BufferGeometry | null>(null);
  const renderedShadowMapRef = useRef<THREE.Texture | null>(null);

  useFrame(() => {
    const plane = groupRef.current?.children[0] as THREE.Mesh | undefined;
    renderedGeometryRef.current = plane?.geometry ?? null;
    renderedShadowMapRef.current =
      (plane?.material as THREE.MeshBasicMaterial | undefined)?.map ?? null;
  });

  useLayoutEffect(() => {
    const seen = new Set<
      THREE.WebGLRenderTarget<THREE.Texture | THREE.Texture[]>
    >();
    const original = gl.setRenderTarget;
    gl.setRenderTarget = (target, ...rest) => {
      if (target) seen.add(target);
      return original.call(gl, target, ...rest);
    };

    return () => {
      gl.setRenderTarget = original;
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
      scale={3.4}
      blur={2.2}
      far={1.25}
      resolution={resolution}
      color="#000000"
    />
  );
};

/** 圣物脚下的舞台：石质地面、接触阴影、旋转符文阵与上升的灰烬微粒 */
const RelicStage: React.FC<{ floorY: number; isMobile: boolean }> = ({
  floorY,
  isMobile,
}) => {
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

    relicRimUniforms.uRelicTime.value = t;

    const uniforms = ash.material.uniforms;
    const camera = state.camera as THREE.PerspectiveCamera;
    uniforms.uTime.value = t;
    uniforms.uFloorY.value = floorY;
    uniforms.uScale.value =
      (state.size.height * state.viewport.dpr * 0.5) /
      Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));

    if (runeRef.current) {
      runeRef.current.rotation.z = t * 0.07;
      (runeRef.current.material as THREE.MeshBasicMaterial).opacity =
        0.44 + 0.14 * breath;
    }
  });

  const runePlaneSize = (RUNE_RADIUS * 2) / 0.955;

  return (
    <>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, floorY - 0.02, 0]}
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
        position={[0, floorY - 0.01, 0]}
        renderOrder={2}
        layers={FX_LAYER}
      >
        <planeGeometry args={[runePlaneSize, runePlaneSize]} />
        <meshBasicMaterial
          map={textures.runeCircle}
          color="#c9973f"
          transparent
          opacity={0.5}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>

      <RelicContactShadows
        y={floorY - 0.004}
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

const InspectedMesh: React.FC<{ item: InventoryItem; isMobile: boolean }> = ({
  item,
  isMobile,
}) => {
  const [loaded, setLoaded] = useState<LoadedRelic | null>(null);
  const [floorY, setFloorY] = useState(DEFAULT_FLOOR_Y);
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
        gltf.scene.scale.setScalar(scale);
        gltf.scene.position.copy(center.multiplyScalar(-scale));
        prepareRelic(gltf.scene);
        setLoaded({ scene: gltf.scene, floorY: bottomY });
        setFloorY(bottomY);
      },
      undefined,
      () => {
        if (!cancelled) setLoaded(null);
      }
    );

    return () => {
      cancelled = true;
    };
  }, [item.modelSrc]);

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
    fit.position.y = -center.y * scale;

    const restore = prepareRelic(root);
    const bottomY = (box.min.y - center.y) * scale;
    setFloorY(Number.isFinite(bottomY) ? bottomY : DEFAULT_FLOOR_Y);
    return restore;
  }, [loaded, item.id]);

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
      <RelicStage floorY={floorY} isMobile={isMobile} />
    </>
  );
};

export const ItemInspector3D: React.FC<ItemInspector3DProps> = ({
  item,
  onClose,
}) => {
  const isMobile = useIsMobileViewport();
  const shadowMapSize = isMobile ? 1024 : 2048;

  return (
    <div className="df-modal-backdrop" role="dialog" aria-modal="true">
      <div className="df-inspector-card">
        <div className="df-inspector-header">
          <div className="df-inspector-title-group">
            <span className="df-kicker">RELIQUARY INSPECTION · 360°</span>
            <h2>{item.name}</h2>
          </div>
          <button
            type="button"
            className="df-icon-btn"
            onClick={onClose}
            aria-label="关闭检视"
          >
            <X size={18} />
          </button>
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

              <OrbitControls
                target={ORBIT_TARGET}
                enablePan={false}
                enableDamping
                dampingFactor={0.07}
                autoRotate
                autoRotateSpeed={1.2}
                minDistance={1.4}
                maxDistance={4.2}
                maxPolarAngle={Math.PI * 0.53}
              />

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
          </div>

          <div className="df-inspector-lore">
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
