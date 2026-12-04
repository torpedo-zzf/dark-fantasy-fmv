import React, { useEffect, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { Environment, Lightformer, OrbitControls } from '@react-three/drei';
import { X, Rotate3D } from 'lucide-react';
import * as THREE from 'three';
import type { InventoryItem } from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { createDarkFantasyGLTFLoader, resolveAssetUrl } from './gltfLoader';
import { ProceduralRelicModel } from './ProceduralAltarFallback';

interface ItemInspector3DProps {
  item: InventoryItem;
  onClose: () => void;
}

const InspectedMesh: React.FC<{ item: InventoryItem }> = ({ item }) => {
  const [sceneObj, setSceneObj] = useState<THREE.Group | null>(null);

  useEffect(() => {
    if (!item.modelSrc) {
      setSceneObj(null);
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
        const scale = 1.6 / maxDim;
        gltf.scene.scale.setScalar(scale);
        gltf.scene.position.copy(center.multiplyScalar(-scale));
        gltf.scene.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            const mats = Array.isArray(mesh.material)
              ? mesh.material
              : [mesh.material];
            mats.forEach((m) => {
              if (m && 'envMapIntensity' in m) {
                (m as THREE.MeshStandardMaterial).envMapIntensity = 1.5;
              }
            });
          }
        });
        setSceneObj(gltf.scene);
      },
      undefined,
      () => {
        if (!cancelled) setSceneObj(null);
      }
    );

    return () => {
      cancelled = true;
    };
  }, [item.modelSrc]);

  useEffect(() => {
    return () => {
      if (sceneObj) {
        assetPreloader.disposeObject3D(sceneObj);
      }
    };
  }, [sceneObj]);

  if (sceneObj) {
    return <primitive object={sceneObj} />;
  }

  return <ProceduralRelicModel itemId={item.id} />;
};

export const ItemInspector3D: React.FC<ItemInspector3DProps> = ({
  item,
  onClose,
}) => {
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
              dpr={[1, 2]}
              camera={{ position: [0, 0.35, 2.7], fov: 36 }}
              gl={{
                antialias: true,
                toneMapping: THREE.ACESFilmicToneMapping,
                toneMappingExposure: 1.1,
              }}
            >
              <color attach="background" args={['#090a0e']} />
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
              <ambientLight intensity={0.35} />
              <spotLight
                position={[2.5, 3.8, 3.2]}
                angle={0.45}
                penumbra={0.8}
                intensity={2.4}
                color="#f5c678"
              />
              <pointLight
                position={[-2.5, -1.2, -2]}
                intensity={1.1}
                color="#5d7cb0"
              />

              <InspectedMesh item={item} />

              <OrbitControls
                enablePan={false}
                enableDamping
                dampingFactor={0.07}
                autoRotate
                autoRotateSpeed={1.2}
                minDistance={1.4}
                maxDistance={4.2}
              />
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
