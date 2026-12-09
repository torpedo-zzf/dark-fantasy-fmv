/// <reference types="vite/client" />
import type * as THREE from 'three';
import type { StoryGraph } from './types';

interface CachedAsset<T> {
  nodeIds: Set<string>;
  pending?: Promise<void>;
  value?: T;
}

type Disposable = THREE.BufferGeometry | THREE.Material | THREE.Texture;

function revokeVideoUrl(url: string): void {
  // A node switch can evict the outgoing blob before React detaches its video element.
  if (typeof document !== 'undefined' && Array.from(document.querySelectorAll('video'))
    .some((video) => video.currentSrc === url || video.src === url)) {
    setTimeout(() => revokeVideoUrl(url), 250);
    return;
  }
  URL.revokeObjectURL(url);
}

function resolvePreloadUrl(src: string): string {
  const base = import.meta.env?.BASE_URL;
  // Public assets must resolve against the same deployment base as playback.
  if (base && src.startsWith('/') && !src.startsWith('//')) return `${base}${src.slice(1)}`;
  return src;
}

function collectDisposables(root: THREE.Object3D, resources: Set<Disposable>): void {
  function addTextures(value: unknown): void {
    const values: unknown[] = Array.isArray(value) ? value : [value];
    for (const candidate of values) {
      const texture = candidate as THREE.Texture | null | undefined;
      if (texture?.isTexture) resources.add(texture);
    }
  }

  root.traverse((object) => {
    const { geometry, material } = object as Partial<THREE.Mesh>;
    if (geometry?.isBufferGeometry) resources.add(geometry);
    const materials = Array.isArray(material) ? material : [material];
    for (const entry of materials) {
      if (!entry || resources.has(entry)) continue;
      resources.add(entry);
      for (const value of Object.values(entry)) addTextures(value);
      const { uniforms } = entry as Partial<THREE.ShaderMaterial>;
      for (const uniform of Object.values(uniforms ?? {})) addTextures(uniform.value);
    }
  });
}

export class AssetPreloader {
  private readonly videos = new Map<string, CachedAsset<string>>();
  private readonly models = new Map<string, CachedAsset<ArrayBuffer>>();
  private readonly objects = new Map<string, Set<THREE.Object3D>>();

  async preloadForNode(nodeId: string, graph: StoryGraph): Promise<void> {
    const node = graph.nodes[nodeId];
    if (node?.type === 'video') this.videos.get(node.videoSrc)?.nodeIds.add(nodeId);
    const nextIds = node?.preloadNext ?? [];
    const targetIds = node?.type === 'interactive_video' ? [nodeId, ...nextIds] : nextIds;
    await Promise.all(targetIds.map((targetId) => {
      const target = graph.nodes[targetId];
      if (target?.type === 'video') {
        return this.preloadVideoUrl(target.videoSrc, targetId);
      }
      if (target?.type === 'interactive_video') {
        const outfitSources = target.outfits?.map((outfit) => outfit.videoSrc) ?? [];
        return Promise.all([target.videoSrc, ...outfitSources].map((src) => this.preloadVideoUrl(src, targetId)));
      }
      if (target?.type === 'explore_3d') {
        return this.preload(this.models, target.modelSrc, targetId, (response) => response.arrayBuffer());
      }
    }));
  }

  preloadVideoUrl(src: string, ownerId: string): Promise<void> {
    return this.preload(
      this.videos, src, ownerId,
      async (response) => URL.createObjectURL(await response.blob()),
      revokeVideoUrl,
    );
  }

  getPreloadedVideoUrl(src: string): string {
    return this.videos.get(src)?.value ?? src;
  }

  registerDisposable(nodeId: string, object: THREE.Object3D): void {
    let roots = this.objects.get(nodeId);
    if (!roots) {
      roots = new Set();
      this.objects.set(nodeId, roots);
    }
    roots.add(object);
  }

  disposeObject3D(root: THREE.Object3D): void {
    const resources = new Set<Disposable>();
    collectDisposables(root, resources);
    for (const resource of resources) resource.dispose();
  }

  releaseUnusedAssets(activeNodeId: string, keepNodeIds: string[] = []): void {
    const retained = new Set([activeNodeId, ...keepNodeIds]);
    this.releaseCache(this.videos, retained, revokeVideoUrl);
    this.releaseCache(this.models, retained);

    const retainedResources = new Set<Disposable>();
    const releasedResources = new Set<Disposable>();
    for (const [nodeId, roots] of this.objects) {
      const keep = retained.has(nodeId);
      for (const root of roots) {
        collectDisposables(root, keep ? retainedResources : releasedResources);
      }
      if (!keep) this.objects.delete(nodeId);
    }
    for (const resource of releasedResources) {
      if (!retainedResources.has(resource)) resource.dispose();
    }
  }

  getStats(): { cachedVideos: number; cachedModels: number; activeObjects: number } {
    return {
      cachedVideos: Array.from(this.videos.values()).filter((asset) => asset.value !== undefined).length,
      cachedModels: Array.from(this.models.values()).filter((asset) => asset.value !== undefined).length,
      activeObjects: Array.from(this.objects.values()).reduce((count, roots) => count + roots.size, 0),
    };
  }

  private preload<T>(
    cache: Map<string, CachedAsset<T>>,
    src: string,
    nodeId: string,
    read: (response: Response) => Promise<T>,
    release?: (value: T) => void,
  ): Promise<void> {
    const cached = cache.get(src);
    if (cached) {
      cached.nodeIds.add(nodeId);
      return cached.pending ?? Promise.resolve();
    }

    const asset: CachedAsset<T> = { nodeIds: new Set([nodeId]) };
    cache.set(src, asset);
    const fetchAsset = async () => {
      try {
        const response = await fetch(resolvePreloadUrl(src));
        if (!response.ok || asset.nodeIds.size === 0) return;
        const value = await read(response);
        if (asset.nodeIds.size > 0) asset.value = value;
        else release?.(value);
      } catch {
        // Missing placeholder assets and network failures should never interrupt playback.
      } finally {
        if (asset.value === undefined) cache.delete(src);
        asset.pending = undefined;
      }
    };
    asset.pending = fetchAsset();
    return asset.pending;
  }

  private releaseCache<T>(
    cache: Map<string, CachedAsset<T>>,
    retained: Set<string>,
    release?: (value: T) => void,
  ): void {
    for (const [src, asset] of cache) {
      for (const nodeId of asset.nodeIds) {
        if (!retained.has(nodeId)) asset.nodeIds.delete(nodeId);
      }
      if (asset.nodeIds.size === 0 && asset.value !== undefined) {
        release?.(asset.value);
        cache.delete(src);
      }
    }
  }
}

export const assetPreloader = new AssetPreloader();
