import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  dissolveFragmentShader,
  dissolveVertexShader,
} from './shaders/dissolveTransition';

interface DissolveOverlayProps {
  frameDataUrl: string | null;
  durationMs?: number;
  onComplete: () => void;
}

/**
 * Fullscreen WebGL2 GLSL Dissolve Overlay.
 * Takes the captured last frame from the video player and burns/dissolves it away
 * to seamlessly reveal the live R3F 3D exploration canvas underneath.
 */
export const DissolveOverlay: React.FC<DissolveOverlayProps> = ({
  frameDataUrl,
  durationMs = 1550,
  onComplete,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    completedRef.current = false;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const uniforms = {
      uTexture: { value: null as THREE.Texture | null },
      uHasTexture: { value: 0.0 },
      uProgress: { value: 0.0 },
      uTime: { value: 0.0 },
      uEdgeWidth: { value: 0.09 },
      uEdgeColorHot: { value: new THREE.Color('#ffcf70') },
      uEdgeColorCool: { value: new THREE.Color('#8f3412') },
      uResolution: {
        value: new THREE.Vector2(window.innerWidth, window.innerHeight),
      },
    };

    let loadedTexture: THREE.Texture | null = null;
    if (frameDataUrl) {
      const loader = new THREE.TextureLoader();
      loadedTexture = loader.load(frameDataUrl, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        uniforms.uTexture.value = tex;
        uniforms.uHasTexture.value = 1.0;
      });
    }

    const geometry = new THREE.PlaneGeometry(2, 2);
    const material = new THREE.ShaderMaterial({
      vertexShader: dissolveVertexShader,
      fragmentShader: dissolveFragmentShader,
      uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    const quad = new THREE.Mesh(geometry, material);
    scene.add(quad);

    const handleResize = () => {
      renderer.setSize(window.innerWidth, window.innerHeight, false);
      uniforms.uResolution.value.set(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', handleResize);

    const startTime = performance.now();
    let rafId = 0;

    const animate = (now: number) => {
      const elapsed = now - startTime;
      const rawT = Math.min(elapsed / durationMs, 1);
      // Smooth ease-in-out cubic for cinematic dissolve pacing
      const eased =
        rawT < 0.5
          ? 4 * rawT * rawT * rawT
          : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

      uniforms.uProgress.value = eased;
      uniforms.uTime.value = elapsed * 0.001;
      renderer.render(scene, camera);

      if (rawT < 1) {
        rafId = requestAnimationFrame(animate);
      } else if (!completedRef.current) {
        completedRef.current = true;
        onCompleteRef.current();
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      geometry.dispose();
      material.dispose();
      if (loadedTexture) {
        loadedTexture.dispose();
      }
      renderer.dispose();
    };
  }, [frameDataUrl, durationMs]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        zIndex: 30,
        pointerEvents: 'none',
      }}
    />
  );
};
