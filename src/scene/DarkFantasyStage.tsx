import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  Environment,
  Lightformer,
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
import type { Explore3DNode, Hotspot } from '../core/types';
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

/**
 * Handheld flickering lantern point light with subtle pointer parallax.
 */
const DynamicLanternLight: React.FC<{ sanity: number }> = ({ sanity }) => {
  const lightRef = useRef<THREE.PointLight | null>(null);

  useFrame(({ clock, pointer }) => {
    const light = lightRef.current;
    if (!light) return;

    const t = clock.getElapsedTime();
    const flicker =
      Math.sin(t * 7.3) * 0.14 +
      Math.sin(t * 17.1) * 0.06 +
      Math.cos(t * 3.1) * 0.1;

    const sanityRatio = THREE.MathUtils.clamp(sanity / 100, 0, 1);
    light.intensity = (2.7 + flicker) * (0.72 + sanityRatio * 0.28);
    light.position.x = THREE.MathUtils.lerp(
      light.position.x,
      pointer.x * 1.4,
      0.06
    );
    light.position.y = THREE.MathUtils.lerp(
      light.position.y,
      1.85 + pointer.y * 0.45,
      0.06
    );
  });

  return (
    <pointLight
      ref={lightRef}
      position={[0.4, 1.9, 2.2]}
      color="#f0ab58"
      intensity={2.8}
      distance={11}
      decay={1.8}
      castShadow
      shadow-mapSize-width={1024}
      shadow-mapSize-height={1024}
      shadow-bias={-0.0005}
    />
  );
};

/**
 * Dynamic FogExp2 whose density & tint respond to player Sanity.
 */
const AtmosphericFog: React.FC<{ sanity: number }> = ({ sanity }) => {
  const { scene } = useThree();

  useEffect(() => {
    const lowSanity = 1 - THREE.MathUtils.clamp(sanity / 100, 0, 1);
    const fogColor = new THREE.Color('#090a0f').lerp(
      new THREE.Color('#190a12'),
      lowSanity * 0.65
    );
    const density = 0.085 + lowSanity * 0.075;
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
          if ((child as THREE.Mesh).isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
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
 * 3D beacon mesh for a hotspot + projects its 3D world position onto a native 2D React overlay element.
 * Avoids @react-three/drei <Html>'s nested createRoot portal unmount bugs in React 19.
 */
const HotspotBeacon3D: React.FC<{
  hotspot: Hotspot;
  isLocked: boolean;
  isCollected: boolean;
  isHovered: boolean;
  overlayMapRef: React.MutableRefObject<Record<string, HTMLButtonElement | null>>;
  onHoverChange: (hovered: boolean) => void;
  onSelect: () => void;
}> = ({
  hotspot,
  isLocked,
  isCollected,
  isHovered,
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

    const x = (projected.x * 0.5 + 0.5) * size.width;
    const y = (-projected.y * 0.5 + 0.5) * size.height;
    el.style.opacity = '1';
    el.style.pointerEvents = 'auto';
    el.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -140%)`;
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
        <octahedronGeometry args={[isHovered ? 0.085 : 0.065, 0]} />
        <meshStandardMaterial
          color={isLocked ? '#6b6470' : isCollected ? '#7fa68a' : '#e6bd6b'}
          emissive={isLocked ? '#332838' : isCollected ? '#3c7a57' : '#d98a2b'}
          emissiveIntensity={isHovered ? 2.4 : 1.4}
          roughness={0.25}
          metalness={0.8}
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
        dpr={[1, 2]}
        camera={{
          position: node.cameraPreset.position,
          fov: node.cameraPreset.fov,
          near: 0.1,
          far: 60,
        }}
        gl={{
          antialias: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
          powerPreference: 'high-performance',
        }}
      >
        <AtmosphericFog sanity={sanity} />

        {/* Offline-safe procedural IBL Environment */}
        <Environment resolution={256} frames={1}>
          <Lightformer
            form="ring"
            intensity={1.1}
            color="#7a93b8"
            position={[0, 6, -4]}
            scale={[10, 10, 1]}
            rotation={[Math.PI / 2, 0, 0]}
          />
          <Lightformer
            form="rect"
            intensity={1.4}
            color="#d99a4e"
            position={[4, 2, 4]}
            scale={[4, 3, 1]}
            target={[0, 1, 0]}
          />
          <Lightformer
            form="rect"
            intensity={0.5}
            color="#36415c"
            position={[-5, 2, -2]}
            scale={[6, 4, 1]}
            target={[0, 1, 0]}
          />
        </Environment>

        {/* Cold Sanctuary Moonlight + Warm Flickering Lantern */}
        <hemisphereLight args={['#586a8a', '#141117', 0.45]} />
        <directionalLight
          position={[-3.5, 6.5, -2.5]}
          intensity={1.15}
          color="#7e97bf"
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
        />
        <DynamicLanternLight sanity={sanity} />

        {/* 3D Scene Model with automatic procedural fallback */}
        <SceneModel nodeId={nodeId} modelSrc={node.modelSrc} />

        {/* Floating Ash & Ember Dust Motes */}
        <Sparkles
          count={55}
          scale={[6.5, 3.8, 6.5]}
          position={[0, 1.8, 0]}
          size={1.6}
          speed={0.22}
          opacity={0.42}
          color="#e8c382"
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
          dampingFactor={0.055}
          minDistance={1.8}
          maxDistance={5.2}
          minPolarAngle={Math.PI * 0.22}
          maxPolarAngle={Math.PI * 0.48}
        />

        {/* Unified Cinematic Film Grading Post-Processing */}
        <EffectComposer multisampling={4}>
          <Bloom
            mipmapBlur
            luminanceThreshold={0.85}
            intensity={0.45}
            radius={0.62}
          />
          <Noise opacity={0.045} blendFunction={BlendFunction.OVERLAY} />
          <Vignette eskil={false} offset={0.24} darkness={0.78} />
          <ChromaticAberration
            blendFunction={BlendFunction.NORMAL}
            offset={chromaticOffset}
            radialModulation={false}
            modulationOffset={0.15}
          />
        </EffectComposer>
      </Canvas>

      {/* Native React 2D Screen-Projected Hotspot Layer (zero portal unmount warnings) */}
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
