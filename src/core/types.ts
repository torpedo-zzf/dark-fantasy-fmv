export type Vec3 = [number, number, number];

export interface CameraPreset {
  position: Vec3;
  target: Vec3;
  fov: number;
}

export interface Hotspot {
  id: string;
  label: string;
  description?: string;
  position: Vec3;
  grantItem?: string;
  requiredItem?: string;
  sanityDelta?: number;
  inspectModelSrc?: string;
  nextNode?: string;
}

export interface InventoryItem {
  id: string;
  name: string;
  description: string;
  modelSrc?: string;
  lore?: string;
}

export interface VideoChoice {
  id: string;
  label: string;
  nextNode: string;
  requiredItem?: string;
  minSanity?: number;
  sanityDelta?: number;
}

export interface VideoNode {
  type: 'video';
  title: string;
  subtitle?: string;
  videoSrc: string;
  sanityDelta?: number;
  preloadNext?: string[];
  nextNode?: string;
  choices?: VideoChoice[];
}

export interface Explore3DNode {
  type: 'explore_3d';
  title: string;
  subtitle?: string;
  modelSrc: string;
  hdriSrc?: string;
  ambientAudioSrc?: string;
  cameraPreset: CameraPreset;
  hotspots: Hotspot[];
  preloadNext?: string[];
}

export type StoryNode = VideoNode | Explore3DNode;

export interface StoryGraph {
  initialNode: string;
  items?: Record<string, InventoryItem>;
  nodes: Record<string, StoryNode>;
}

export type EnginePhase =
  | 'title'
  | 'video'
  | 'transition'
  | 'explore_3d'
  | 'ending';

export interface SaveState {
  currentNodeId: string;
  visitedNodes: string[];
  inventory: string[];
  sanity: number;
  maxSanity: number;
  flags: Record<string, boolean>;
  timestamp: number;
}
