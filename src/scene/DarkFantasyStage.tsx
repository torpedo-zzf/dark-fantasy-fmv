import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  ContactShadows,
  Environment,
  Lightformer,
  MeshReflectorMaterial,
  OrbitControls,
  Sparkles,
} from '@react-three/drei';
import {
  Bloom,
  ChromaticAberration,
  EffectComposer,
  Noise,
  Vignette,
} from '@react-three/postprocessing';
import { BlendFunction } from 'postprocessing';
import * as THREE from 'three';
import type { CameraPreset, Explore3DNode, Hotspot } from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { createDarkFantasyGLTFLoader, resolveAssetUrl } from './gltfLoader';
import { sanctuaryAudio } from './ambientAudio';
import { ProceduralAltarFallback } from './ProceduralAltarFallback';

interface DarkFantasyStageProps {
  nodeId: string;
  node: Explore3DNode;
  sanity: number;
  inventory: string[];
  onInteractHotspot: (hotspotId: string) => void;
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

/**
 * Automatically adjusts camera FOV & distance on narrow portrait phone screens
 * so the altar, sword, and side relics never get cropped horizontally.
 */
const ResponsiveCameraRig: React.FC<{ preset: CameraPreset }> = ({ preset }) => {
  const { camera, size } = useThree();

  useEffect(() => {
    const persp = camera as THREE.PerspectiveCamera;
    const aspect = size.width / Math.max(size.height, 1);

    if (aspect < 1) {
      // Portrait framing: widen FOV slightly and pull back smoothly along view ray
      const portraitFactor = THREE.MathUtils.clamp(1 / Math.max(aspect, 0.52), 1.0, 1.72);
      persp.fov = Math.min(54, preset.fov * (0.92 + (portraitFactor - 1) * 0.55));
      const target = new THREE.Vector3(...preset.target);
      const basePos = new THREE.Vector3(...preset.position);
      const offset = basePos.clone().sub(target).multiplyScalar(1 + (portraitFactor - 1) * 0.42);
      persp.position.copy(target).add(offset);
    } else {
      persp.fov = preset.fov;
      persp.position.set(...preset.position);
    }

    persp.updateProjectionMatrix();
  }, [camera, preset, size.width, size.height]);

  return null;
};

/**
 * Handheld flickering lantern point light with subtle pointer parallax.
 */
const DynamicLanternLight: React.FC<{ sanity: number; isMobile: boolean }> = ({
  sanity,
  isMobile,
}) => {
  const lightRef = useRef<THREE.PointLight | null>(null);

  useFrame(({ clock, pointer }) => {
    const light = lightRef.current;
    if (!light) return;

    const t = clock.getElapsedTime();
    const flicker =
      Math.sin(t * 7.3) * 0.16 +
      Math.sin(t * 17.1) * 0.07 +
      Math.cos(t * 3.1) * 0.11;

    const sanityRatio = THREE.MathUtils.clamp(sanity / 100, 0, 1);
    light.intensity = (3.4 + flicker) * (0.72 + sanityRatio * 0.28);

    const parallaxScale = isMobile ? 0.45 : 1.35;
    light.position.x = THREE.MathUtils.lerp(
      light.position.x,
      0.55 + pointer.x * parallaxScale,
      0.06
    );
    light.position.y = THREE.MathUtils.lerp(
      light.position.y,
      1.95 + pointer.y * (isMobile ? 0.2 : 0.45),
      0.06
    );
  });

  const shadowRes = isMobile ? 512 : 1024;

  return (
    <pointLight
      ref={lightRef}
      position={[0.55, 1.95, 2.3]}
      color="#f4ad58"
      intensity={3.4}
      distance={13}
      decay={1.75}
      castShadow
      shadow-mapSize-width={shadowRes}
      shadow-mapSize-height={shadowRes}
      shadow-bias={-0.0004}
    />
  );
};

/**
 * Volumetric-feel Gothic cathedral light shafts (god rays) descending diagonally onto the altar.
 */
const CathedralLightShafts: React.FC = () => {
  const shaftRef = useRef<THREE.MeshBasicMaterial | null>(null);

  useFrame(({ clock }) => {
    if (!shaftRef.current) return;
    shaftRef.current.opacity = 0.045 + Math.sin(clock.getElapsedTime() * 0.7) * 0.012;
  });

  return (
    <group position={[-1.4, 3.6, -1.0]} rotation={[0.18, 0.1, -0.34]}>
      <mesh>
        <coneGeometry args={[2.2, 8.5, 24, 1, true]} />
        <meshBasicMaterial
          ref={shaftRef}
          color="#89a8d4"
          transparent
          opacity={0.048}
          depthWrite={false}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
        />
      </mesh>
    </group>
  );
};

/**
 * Wet dark basalt sanctuary floor — crisp mirror sheen on desktop, fast glossy PBR on mobile.
 */
const SanctuaryFloor: React.FC<{ isMobile: boolean }> = ({ isMobile }) => {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.005, 0]} receiveShadow>
      <circleGeometry args={[14, 48]} />
      {isMobile ? (
        <meshStandardMaterial
          color="#0e0f14"
          roughness={0.34}
          metalness={0.42}
        />
      ) : (
        <MeshReflectorMaterial
          blur={[320, 120]}
          resolution={512}
          mixBlur={0.92}
          mixStrength={1.35}
          roughness={0.46}
          depthScale={0.8}
          minDepthThreshold={0.4}
          maxDepthThreshold={1.4}
          color="#0c0d12"
          metalness={0.45}
          mirror={0.35}
        />
      )}
    </mesh>
  );
};

/**
 * Dynamic FogExp2 whose density & tint respond to player Sanity.
 */
const AtmosphericFog: React.FC<{ sanity: number }> = ({ sanity }) => {
  const { scene } = useThree();

  useEffect(() => {
    const lowSanity = 1 - THREE.MathUtils.clamp(sanity / 100, 0, 1);
    const fogColor = new THREE.Color('#08090e').lerp(
      new THREE.Color('#1a0a12'),
      lowSanity * 0.65
    );
    const density = 0.075 + lowSanity * 0.07;
    scene.fog = new THREE.FogExp2(fogColor, density);
    scene.background = fogColor;
  }, [scene, sanity]);

  return null;
};

/**
 * Loads the node's `.glb` model via Draco/Meshopt-enabled GLTFLoader and registers it for GPU disposal.
 * Gracefully falls back to ProceduralAltarFallback when the asset isn't present yet.
 */
const SceneModel: React.FC<{ nodeId: string; modelSrc: string }> = ({
  nodeId,
  modelSrc,
}) => {
  const [loadedScene, setLoadedScene] = useState<THREE.Group | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadedScene(null);

    const loader = createDarkFantasyGLTFLoader();
    loader.load(
      resolveAssetUrl(modelSrc),
      (gltf) => {
        if (cancelled) {
          assetPreloader.disposeObject3D(gltf.scene);
          return;
        }
        gltf.scene.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            // Boost subtle IBL response on PBR materials for richer specular highlights
            const mats = Array.isArray(mesh.material)
              ? mesh.material
              : [mesh.material];
            mats.forEach((m) => {
              if (m && 'envMapIntensity' in m) {
                (m as THREE.MeshStandardMaterial).envMapIntensity = 1.35;
              }
            });
          }
        });
        assetPreloader.registerDisposable(nodeId, gltf.scene);
        setLoadedScene(gltf.scene);
      },
      undefined,
      () => {
        if (!cancelled) {
          setLoadedScene(null);
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [nodeId, modelSrc]);

  if (loadedScene) {
    return <primitive object={loadedScene} />;
  }

  return <ProceduralAltarFallback />;
};

/**
 * 3D beacon mesh for a hotspot + projects its 3D world position onto a viewport-clamped 2D overlay.
 */
const HotspotBeacon3D: React.FC<{
  hotspot: Hotspot;
  isLocked: boolean;
  isCollected: boolean;
  isHovered: boolean;
  isMobile: boolean;
  overlayMapRef: React.MutableRefObject<Record<string, HTMLButtonElement | null>>;
  onHoverChange: (hovered: boolean) => void;
  onSelect: () => void;
}> = ({
  hotspot,
  isLocked,
  isCollected,
  isHovered,
  isMobile,
  overlayMapRef,
  onHoverChange,
  onSelect,
}) => {
  const worldPos = useMemo(
    () => new THREE.Vector3(...hotspot.position),
    [hotspot.position]
  );
  const projected = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ camera, size }) => {
    const el = overlayMapRef.current[hotspot.id];
    if (!el) return;

    projected.copy(worldPos).project(camera);
    const isBehind = projected.z > 1;
    if (isBehind) {
      el.style.opacity = '0';
      el.style.pointerEvents = 'none';
      return;
    }

    const rawX = (projected.x * 0.5 + 0.5) * size.width;
    const rawY = (-projected.y * 0.5 + 0.5) * size.height;

    // Clamp inside safe viewport bounds so mobile hotspot labels never clip off screen
    const halfBtnWidth = isMobile ? 86 : 112;
    const clampedX = THREE.MathUtils.clamp(
      rawX,
      halfBtnWidth,
      Math.max(halfBtnWidth, size.width - halfBtnWidth)
    );
    const clampedY = THREE.MathUtils.clamp(
      rawY,
      isMobile ? 126 : 108,
      Math.max(140, size.height - (isMobile ? 128 : 110))
    );

    el.style.opacity = '1';
    el.style.pointerEvents = 'auto';
    el.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0) translate(-50%, -130%)`;
  });

  return (
    <group position={hotspot.position}>
      <mesh
        onPointerOver={() => onHoverChange(true)}
        onPointerOut={() => onHoverChange(false)}
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
        }}
      >
        <octahedronGeometry args={[isHovered ? 0.08 : 0.06, 0]} />
        <meshStandardMaterial
          color={isLocked ? '#6b6470' : isCollected ? '#7fa68a' : '#f0c774'}
          emissive={isLocked ? '#332838' : isCollected ? '#3c7a57' : '#e6912e'}
          emissiveIntensity={isHovered ? 2.6 : 1.65}
          roughness={0.22}
          metalness={0.85}
        />
      </mesh>
    </group>
  );
};

export const DarkFantasyStage: React.FC<DarkFantasyStageProps> = ({
  nodeId,
  node,
  sanity,
  inventory,
  onInteractHotspot,
}) => {
  const isMobile = useIsMobileViewport();
  const overlayMapRef = useRef<Record<string, HTMLButtonElement | null>>({});
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const chromaticOffset = useMemo(() => {
    const lowSanity = Math.max(0, (55 - sanity) / 55);
    const amount = lowSanity * 0.0022;
    return new THREE.Vector2(amount, amount * 0.6);
  }, [sanity]);

  const handleHotspotClick = (hotspotId: string) => {
    sanctuaryAudio.playRelicChime();
    onInteractHotspot(hotspotId);
  };

  return (
    <div className="df-stage-container">
      <Canvas
        shadows
        dpr={isMobile ? [1, 1.5] : [1, 2]}
        camera={{
          position: node.cameraPreset.position,
          fov: node.cameraPreset.fov,
          near: 0.1,
          far: 60,
        }}
        gl={{
          antialias: !isMobile,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.12,
          powerPreference: 'high-performance',
        }}
      >
        <ResponsiveCameraRig preset={node.cameraPreset} />
        <AtmosphericFog sanity={sanity} />

        {/* Rich Multi-Tone Gothic Cathedral IBL Environment */}
        <Environment resolution={256} frames={1}>
          {/* Cold stained-glass skylight */}
          <Lightformer
            form="ring"
            intensity={1.6}
            color="#88a6d4"
            position={[-1.5, 7, -3.5]}
            scale={[9, 9, 1]}
            rotation={[Math.PI / 2, 0, 0]}
          />
          {/* Warm torch / lantern key reflection */}
          <Lightformer
            form="rect"
            intensity={2.2}
            color="#ebb05c"
            position={[4.2, 2.4, 3.8]}
            scale={[3.8, 2.8, 1]}
            target={[0, 1, 0]}
          />
          {/* Deep amber rim reflection on blade edge */}
          <Lightformer
            form="rect"
            intensity={1.5}
            color="#d96b2b"
            position={[-3.2, 1.8, -3.8]}
            scale={[2.6, 4.2, 1]}
            target={[0, 1, 0]}
          />
          {/* Cool stone bounce */}
          <Lightformer
            form="rect"
            intensity={0.65}
            color="#3b4c6e"
            position={[-5, 2.2, 1.5]}
            scale={[6, 4, 1]}
            target={[0, 1, 0]}
          />
        </Environment>

        {/* Cold Sanctuary Moonlight + Warm Rim + Dynamic Flickering Lantern */}
        <hemisphereLight args={['#60769e', '#151118', 0.42]} />
        <directionalLight
          position={[-3.2, 6.8, -2.2]}
          intensity={1.55}
          color="#8ca9d6"
          castShadow
          shadow-mapSize-width={isMobile ? 512 : 1024}
          shadow-mapSize-height={isMobile ? 512 : 1024}
          shadow-bias={-0.0004}
        />
        {/* Warm ember rim light behind the sword */}
        <spotLight
          position={[2.4, 3.4, -2.6]}
          angle={0.55}
          penumbra={0.85}
          intensity={2.4}
          color="#e88a3e"
        />
        <DynamicLanternLight sanity={sanity} isMobile={isMobile} />

        {/* Volumetric Cathedral God Ray */}
        <CathedralLightShafts />

        {/* Wet Basalt Sanctuary Floor + Grounded Contact Shadows */}
        <SanctuaryFloor isMobile={isMobile} />
        <ContactShadows
          position={[0, 0.01, 0]}
          opacity={0.72}
          scale={8}
          blur={2.1}
          far={2.6}
          resolution={isMobile ? 256 : 512}
          color="#020205"
        />

        {/* 3D Scene Model with automatic procedural fallback */}
        <SceneModel nodeId={nodeId} modelSrc={node.modelSrc} />

        {/* Floating Ash & Ember Dust Motes */}
        <Sparkles
          count={isMobile ? 32 : 68}
          scale={[6.2, 3.8, 6.2]}
          position={[0, 1.85, 0]}
          size={isMobile ? 2.1 : 1.7}
          speed={0.22}
          opacity={0.48}
          color="#f0c87d"
        />

        {/* Interactive 3D Hotspot Beacons */}
        {node.hotspots.map((hotspot) => {
          const isLocked = Boolean(
            hotspot.requiredItem && !inventory.includes(hotspot.requiredItem)
          );
          const isCollected = Boolean(
            hotspot.grantItem && inventory.includes(hotspot.grantItem)
          );
          return (
            <HotspotBeacon3D
              key={hotspot.id}
              hotspot={hotspot}
              isLocked={isLocked}
              isCollected={isCollected}
              isHovered={hoveredId === hotspot.id}
              isMobile={isMobile}
              overlayMapRef={overlayMapRef}
              onHoverChange={(hovered) =>
                setHoveredId(hovered ? hotspot.id : null)
              }
              onSelect={() => handleHotspotClick(hotspot.id)}
            />
          );
        })}

        <OrbitControls
          target={node.cameraPreset.target}
          enablePan={false}
          enableDamping
          dampingFactor={0.06}
          rotateSpeed={isMobile ? 0.72 : 0.85}
          minDistance={1.7}
          maxDistance={isMobile ? 6.2 : 5.2}
          minPolarAngle={Math.PI * 0.2}
          maxPolarAngle={Math.PI * 0.48}
        />

        {/* Unified Cinematic Film Grading Post-Processing (Mobile GPU Tiered) */}
        <EffectComposer multisampling={isMobile ? 0 : 4}>
          <Bloom
            mipmapBlur
            luminanceThreshold={0.82}
            intensity={isMobile ? 0.38 : 0.52}
            radius={0.64}
          />
          <Noise opacity={0.04} blendFunction={BlendFunction.OVERLAY} />
          <Vignette eskil={false} offset={0.22} darkness={0.8} />
          <ChromaticAberration
            blendFunction={BlendFunction.NORMAL}
            offset={chromaticOffset}
            radialModulation={false}
            modulationOffset={0.15}
          />
        </EffectComposer>
      </Canvas>

      {/* Native React 2D Screen-Projected Hotspot Layer (Viewport-Clamped for Mobile) */}
      <div className="df-hotspot-overlay">
        {node.hotspots.map((hotspot) => {
          const isLocked = Boolean(
            hotspot.requiredItem && !inventory.includes(hotspot.requiredItem)
          );
          const isCollected = Boolean(
            hotspot.grantItem && inventory.includes(hotspot.grantItem)
          );
          const isHovered = hoveredId === hotspot.id;

          return (
            <button
              key={hotspot.id}
              ref={(el) => {
                overlayMapRef.current[hotspot.id] = el;
              }}
              type="button"
              style={{ opacity: 0 }}
              className={`df-hotspot-btn ${isLocked ? 'is-locked' : ''} ${
                isHovered ? 'is-hovered' : ''
              }`}
              onMouseEnter={() => setHoveredId(hotspot.id)}
              onMouseLeave={() => setHoveredId(null)}
              onClick={() => handleHotspotClick(hotspot.id)}
            >
              <span className="df-hotspot-diamond" />
              <span className="df-hotspot-label">{hotspot.label}</span>
              {isLocked && <span className="df-hotspot-tag">封印</span>}
              {!isLocked && isCollected && (
                <span className="df-hotspot-tag">已检视</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
