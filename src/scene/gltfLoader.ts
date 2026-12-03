/// <reference types="vite/client" />
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

let sharedDracoLoader: DRACOLoader | null = null;

/**
 * Resolves root-relative public asset paths (e.g. `/models/foo.glb`) against Vite's BASE_URL
 * so assets load cleanly both locally and on GitHub Pages subpath deployments.
 */
export function resolveAssetUrl(src: string): string {
  if (/^(blob:|data:|https?:\/\/)/i.test(src)) {
    return src;
  }
  const base = import.meta.env.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const normalizedSrc = src.startsWith('/') ? src.slice(1) : src;
  return `${normalizedBase}${normalizedSrc}`;
}

/**
 * Returns a GLTFLoader configured with offline DRACOLoader (`/draco/`)
 * and MeshoptDecoder to match the `npm run assets:build` compression pipeline.
 */
export function createDarkFantasyGLTFLoader(): GLTFLoader {
  if (!sharedDracoLoader) {
    sharedDracoLoader = new DRACOLoader();
    sharedDracoLoader.setDecoderPath(resolveAssetUrl('/draco/'));
    sharedDracoLoader.preload();
  }

  const loader = new GLTFLoader();
  loader.setDRACOLoader(sharedDracoLoader);
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}
