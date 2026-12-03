import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Procedural Dark Fantasy Sanctuary Altar & Cursed Rune Sword.
 * Rendered automatically when a node's `.glb` model has not yet been placed in `public/models/`.
 */
export const ProceduralAltarFallback: React.FC = () => {
  const runeGlowRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const medallionRef = useRef<THREE.Group | null>(null);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (runeGlowRef.current) {
      runeGlowRef.current.emissiveIntensity = 1.35 + Math.sin(t * 2.4) * 0.45;
    }
    if (medallionRef.current) {
      medallionRef.current.rotation.y = t * 0.35;
    }
  });

  return (
    <group position={[0, 0, 0]}>
      {/* Cracked Sanctuary Floor */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <circleGeometry args={[12, 48]} />
        <meshStandardMaterial
          color="#121318"
          roughness={0.88}
          metalness={0.12}
        />
      </mesh>

      {/* Stepped Basalt Altar Dais */}
      <mesh position={[0, 0.12, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[1.65, 1.9, 0.24, 8]} />
        <meshStandardMaterial color="#1d1e24" roughness={0.85} metalness={0.15} />
      </mesh>
      <mesh position={[0, 0.34, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[1.25, 1.42, 0.2, 8]} />
        <meshStandardMaterial color="#23242c" roughness={0.82} metalness={0.18} />
      </mesh>

      {/* Central Stone Pedestal */}
      <mesh position={[0, 0.72, 0]} castShadow receiveShadow>
        <boxGeometry args={[1.28, 0.56, 0.86]} />
        <meshStandardMaterial color="#292830" roughness={0.78} metalness={0.2} />
      </mesh>
      {/* Top Slab */}
      <mesh position={[0, 1.03, 0]} castShadow receiveShadow>
        <boxGeometry args={[1.42, 0.08, 0.98]} />
        <meshStandardMaterial color="#302d35" roughness={0.72} metalness={0.25} />
      </mesh>

      {/* Etched Brass Rim */}
      <mesh position={[0, 1.0, 0]}>
        <boxGeometry args={[1.45, 0.025, 1.01]} />
        <meshStandardMaterial color="#8f7240" roughness={0.42} metalness={0.85} />
      </mesh>

      {/* Cursed Rune Greatsword Embedded in the Altar */}
      <group position={[0.1, 1.07, 0]} rotation={[0.08, 0.25, -0.14]}>
        {/* Blade */}
        <mesh position={[0, 0.34, 0]} castShadow>
          <boxGeometry args={[0.09, 0.72, 0.022]} />
          <meshStandardMaterial color="#5c6270" roughness={0.32} metalness={0.92} />
        </mesh>
        {/* Glowing Rune Fuller */}
        <mesh position={[0, 0.36, 0.013]}>
          <boxGeometry args={[0.022, 0.52, 0.006]} />
          <meshStandardMaterial
            ref={runeGlowRef}
            color="#f5b855"
            emissive="#ff8c24"
            emissiveIntensity={1.5}
            roughness={0.2}
            metalness={0.3}
          />
        </mesh>
        {/* Crossguard */}
        <mesh position={[0, 0.72, 0]} castShadow>
          <boxGeometry args={[0.42, 0.055, 0.065]} />
          <meshStandardMaterial color="#7d6338" roughness={0.38} metalness={0.88} />
        </mesh>
        {/* Grip */}
        <mesh position={[0, 0.89, 0]} castShadow>
          <cylinderGeometry args={[0.024, 0.028, 0.28, 12]} />
          <meshStandardMaterial color="#2b1b17" roughness={0.9} metalness={0.1} />
        </mesh>
        {/* Pommel */}
        <mesh position={[0, 1.06, 0]} castShadow>
          <octahedronGeometry args={[0.055, 0]} />
          <meshStandardMaterial color="#a68344" roughness={0.3} metalness={0.9} />
        </mesh>
      </group>

      {/* Secondary Relic: Ash Medallion resting on the left side of the altar */}
      <group ref={medallionRef} position={[-0.45, 1.12, 0.18]}>
        <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
          <torusGeometry args={[0.075, 0.018, 12, 24]} />
          <meshStandardMaterial color="#9e824c" roughness={0.35} metalness={0.88} />
        </mesh>
        <mesh>
          <octahedronGeometry args={[0.04, 0]} />
          <meshStandardMaterial
            color="#88a8c9"
            emissive="#4a7fb5"
            emissiveIntensity={1.2}
            roughness={0.2}
            metalness={0.6}
          />
        </mesh>
      </group>

      {/* Background Ruined Gothic Pillars */}
      {[
        [-3.4, 2.2, -3.2],
        [3.4, 2.2, -3.2],
        [-4.2, 1.8, -0.6],
        [4.2, 1.8, -0.6],
      ].map(([x, y, z], idx) => (
        <mesh key={idx} position={[x, y, z]} castShadow receiveShadow>
          <cylinderGeometry args={[0.32, 0.38, y * 2, 8]} />
          <meshStandardMaterial color="#181920" roughness={0.92} metalness={0.08} />
        </mesh>
      ))}
    </group>
  );
};

/**
 * Procedural 3D relic model for the 360° Item Inspector when a `.glb` is not yet available.
 */
export const ProceduralRelicModel: React.FC<{ itemId: string }> = ({ itemId }) => {
  const isMedallion = itemId.includes('medallion') || itemId.includes('amulet');

  if (isMedallion) {
    return (
      <group scale={2.4}>
        <mesh castShadow>
          <torusGeometry args={[0.32, 0.065, 20, 48]} />
          <meshStandardMaterial color="#a5864c" roughness={0.3} metalness={0.92} />
        </mesh>
        <mesh>
          <octahedronGeometry args={[0.17, 0]} />
          <meshStandardMaterial
            color="#8fb8de"
            emissive="#3b78b8"
            emissiveIntensity={1.6}
            roughness={0.15}
            metalness={0.4}
          />
        </mesh>
      </group>
    );
  }

  return (
    <group rotation={[0, 0, Math.PI * 0.12]} scale={1.15}>
      <mesh position={[0, -0.1, 0]} castShadow>
        <boxGeometry args={[0.13, 1.25, 0.03]} />
        <meshStandardMaterial color="#676e7d" roughness={0.28} metalness={0.94} />
      </mesh>
      <mesh position={[0, -0.08, 0.018]}>
        <boxGeometry args={[0.032, 0.92, 0.008]} />
        <meshStandardMaterial
          color="#ffd07b"
          emissive="#ff8822"
          emissiveIntensity={1.9}
          roughness={0.2}
          metalness={0.3}
        />
      </mesh>
      <mesh position={[0, 0.56, 0]} castShadow>
        <boxGeometry args={[0.58, 0.075, 0.09]} />
        <meshStandardMaterial color="#8f703d" roughness={0.34} metalness={0.9} />
      </mesh>
      <mesh position={[0, 0.78, 0]} castShadow>
        <cylinderGeometry args={[0.032, 0.038, 0.36, 16]} />
        <meshStandardMaterial color="#301e19" roughness={0.88} metalness={0.12} />
      </mesh>
      <mesh position={[0, 1.0, 0]} castShadow>
        <octahedronGeometry args={[0.072, 0]} />
        <meshStandardMaterial color="#b38d49" roughness={0.26} metalness={0.92} />
      </mesh>
    </group>
  );
};
