export type Vec3 = [number, number, number];
export type BgmTrackId = 'explore' | 'confrontation' | 'abyss';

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
  clueHint?: string;
}

export interface VideoChoice {
  id: string;
  label: string;
  nextNode: string;
  requiredItem?: string;
  minSanity?: number;
  sanityDelta?: number;
  requiredTruth?: number;
  requiredFlag?: string;
  lockedHint?: string;
  flameDelta?: number;
  stanceDelta?: number;
  grantItem?: string;
  removeItem?: string;
  setFlag?: string;
  setRoute?: 'A' | 'B' | 'C';
}

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface VideoNode {
  type: 'video';
  bgmTrack?: BgmTrackId;
  title: string;
  subtitle?: string;
  missionTitle?: string;
  missionObjective?: string;
  videoSrc: string;
  subtitles?: SubtitleCue[];
  sanityDelta?: number;
  wantedDelta?: number;
  currencyDelta?: number;
  completeMission?: string;
  preloadNext?: string[];
  nextNode?: string;
  choices?: VideoChoice[];
}

export interface Explore3DNode {
  type: 'explore_3d';
  bgmTrack?: BgmTrackId;
  title: string;
  subtitle?: string;
  missionTitle?: string;
  missionObjective?: string;
  modelSrc: string;
  hdriSrc?: string;
  ambientAudioSrc?: string;
  cameraPreset: CameraPreset;
  hotspots: Hotspot[];
  preloadNext?: string[];
}

export type VideoHotspotIcon = 'question' | 'pin' | 'inspect' | 'wardrobe';

export interface VideoHotspot {
  id: string;
  label: string;
  description?: string;
  icon?: VideoHotspotIcon;
  isPrimary?: boolean;
  /** Percentage 0..100 within the 16:9 video frame */
  x: number;
  y: number;
  startTime?: number;
  endTime?: number;
  grantItem?: string;
  inspectItem?: string;
  afterInspectNode?: string;
  requiredItem?: string;
  lockedHint?: string;
  sanityDelta?: number;
  once?: boolean;
  truthDelta?: number;
  flameDelta?: number;
  stanceDelta?: number;
  requiredTruth?: number;
  requiredFlag?: string;
  setFlag?: string;
  removeItem?: string;
  osText?: string;
  wantedDelta?: number;
  currencyDelta?: number;
  openWardrobe?: boolean;
  completeMission?: string;
  nextNode?: string;
}

export interface OutfitOption {
  id: string;
  code: string;
  label: string;
  category: string;
  videoSrc: string;
  owned?: boolean;
}

export interface InteractiveVideoNode {
  type: 'interactive_video';
  bgmTrack?: BgmTrackId;
  title: string;
  subtitle?: string;
  missionTitle?: string;
  missionObjective?: string;
  videoSrc: string;
  loop?: boolean;
  wantedLevel?: number;
  hotspots: VideoHotspot[];
  outfits?: OutfitOption[];
  preloadNext?: string[];
}

export type StoryNode = VideoNode | Explore3DNode | InteractiveVideoNode;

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
  | 'interactive_video'
  | 'ending';

export interface SaveState {
  currentNodeId: string;
  visitedNodes: string[];
  inventory: string[];
  sanity: number;
  maxSanity: number;
  flags: Record<string, boolean | string>;
  timestamp: number;
  wantedLevel?: number;
  currency?: number;
  activeOutfitId?: string | null;
  flame?: number;
  truth?: number;
  stance?: number;
  route?: 'A' | 'B' | 'C' | null;
  triggeredHotspots?: string[];
}

export interface SaveSlotSummary {
  slotId: string;
  label: string;
  nodeId: string;
  nodeTitle: string;
  sanity: number;
  inventoryCount: number;
  savedAt: number;
}
