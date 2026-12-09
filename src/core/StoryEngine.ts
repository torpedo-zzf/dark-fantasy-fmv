import { create } from 'zustand';
import storyGraph from '../data/storyGraph.json';
import { assetPreloader } from './AssetPreloader';
import { platformBridge } from './PlatformBridge';
import type { EnginePhase, InventoryItem, SaveSlotSummary, SaveState, StoryGraph, StoryNode } from './types';

const SAVE_KEY = 'dark_fantasy_fmv_save_v1';
const SAVE_SLOTS = ['slot_1', 'slot_2', 'slot_3'].map((id, index) => ({
  id, key: `${SAVE_KEY}_${id}`, label: `存档 ${index + 1}`,
}));
const AUDIO_KEY = 'dark_fantasy_audio_prefs_v1';
const DEFAULT_AUDIO = { bgmVolume: 0.75, videoVolume: 1 };
const MAX_SANITY = 100;
const DEFAULT_WANTED_LEVEL = 1;
const DEFAULT_CURRENCY = 48_219;
const LEGACY_OUTFIT_IDS = new Map([
  ['night_cloak', 'outfit_01_cloak'],
  ['ash_regalia', 'outfit_02_regalia'],
  ['travel_cloak', 'outfit_03_mantle'],
]);
// JSON imports widen node types and three-coordinate positions to strings and arrays.
const graph = storyGraph as unknown as StoryGraph;

interface StoryStore {
  graph: StoryGraph;
  currentNodeId: string;
  phase: EnginePhase;
  /** Use as the video stage key to restart playback and subtitles on same-node re-entry. */
  nodeEntryVersion: number;
  visitedNodes: string[];
  inventory: string[];
  sanity: number;
  maxSanity: number;
  flags: Record<string, boolean>;
  wantedLevel: number;
  currency: number;
  activeMission: { title: string; objective: string } | null;
  missionBanner: string | null;
  activeOutfitId: string | null;
  wardrobeOpen: boolean;
  inspectingItemId: string | null;
  pendingAfterInspectNode: string | null;
  lastVideoFrameDataUrl: string | null;
  hasSave: boolean;
  bgmVolume: number;
  videoVolume: number;
  notification: string | null;
  preloadedAt60ForNode: string | null;
  startNewGame(): void;
  loadGame(): boolean;
  saveGame(): void;
  resetSave(): void;
  saveToSlot(slotId: string): boolean;
  loadFromSlot(slotId: string): boolean;
  deleteSlot(slotId: string): void;
  listSaveSlots(): Array<SaveSlotSummary | null>;
  jumpToNode(nodeId: string): void;
  getAllChapterNodes(): Array<{ id: string; title: string; type: StoryNode['type']; visited: boolean }>;
  setBgmVolume(v: number): void;
  setVideoVolume(v: number): void;
  getCurrentNode(): StoryNode | undefined;
  getItemInfo(itemId: string): InventoryItem | undefined;
  goToNode(nodeId: string, opts?: { captureFrame?: string | null; useDissolve?: boolean; clearOverlays?: boolean }): void;
  onVideoProgress(progress01: number): void;
  onVideoEnded(lastFrameDataUrl?: string | null): void;
  selectVideoChoice(choiceId: string): void;
  completeTransition(): void;
  interactHotspot(hotspotId: string): void;
  interactVideoHotspot(hotspotId: string): void;
  selectOutfit(outfitId: string): void;
  toggleWardrobe(open?: boolean): void;
  dismissMissionBanner(): void;
  openInspect(itemId: string): void;
  closeInspect(): void;
  adjustSanity(delta: number): void;
  clearNotification(): void;
}

const resetSceneState = {
  inspectingItemId: null,
  pendingAfterInspectNode: null,
  lastVideoFrameDataUrl: null,
  preloadedAt60ForNode: null,
  wardrobeOpen: false,
};

function newProgress(currentNodeId: string) {
  return {
    currentNodeId,
    visitedNodes: [currentNodeId],
    inventory: [] as string[],
    sanity: MAX_SANITY,
    maxSanity: MAX_SANITY,
    flags: {} as Record<string, boolean>,
    wantedLevel: DEFAULT_WANTED_LEVEL,
    currency: DEFAULT_CURRENCY,
    activeMission: null,
    missionBanner: null,
    activeOutfitId: null,
  };
}

function getNode(graph: StoryGraph, nodeId: string): StoryNode | undefined {
  return Object.hasOwn(graph.nodes, nodeId) ? graph.nodes[nodeId] : undefined;
}

function clampSanity(sanity: number, maxSanity: number): number {
  return Math.min(maxSanity, Math.max(0, sanity));
}

function clampWantedLevel(level: number): number {
  return Math.min(5, Math.max(0, level));
}

function getNodePresentation(node: StoryNode, activeOutfitId: string | null) {
  const outfits = node.type === 'interactive_video' ? node.outfits : undefined;
  const completeMission = node.type === 'video' ? node.completeMission : undefined;
  return {
    activeMission: node.missionTitle && !completeMission
      ? { title: node.missionTitle, objective: node.missionObjective ?? '' }
      : null,
    activeOutfitId: outfits?.length && !outfits.some(({ id }) => id === activeOutfitId)
      ? outfits[0].id
      : activeOutfitId,
    completeMission,
  };
}

function getArrivalStats(node: StoryNode, wantedLevel: number, currency: number) {
  if (node.type === 'interactive_video') {
    return { wantedLevel: clampWantedLevel(node.wantedLevel ?? wantedLevel), currency };
  }
  if (node.type === 'video') {
    return {
      wantedLevel: clampWantedLevel(wantedLevel + (node.wantedDelta ?? 0)),
      currency: currency + (node.currencyDelta ?? 0),
    };
  }
  return { wantedLevel, currency };
}

function prepareNodeAssets(nodeId: string, node: StoryNode, graph: StoryGraph): void {
  assetPreloader.releaseUnusedAssets(nodeId, node.preloadNext);
  if (node.type === 'interactive_video') void assetPreloader.preloadForNode(nodeId, graph);
}

function findSlot(id: string) {
  return SAVE_SLOTS.find(slot => slot.id === id);
}

function clampVolume(value: unknown, fallback: number): number {
  return typeof value === 'number' && !Number.isNaN(value)
    ? Math.max(0, Math.min(1, value)) : fallback;
}

function readAudioPrefs(): typeof DEFAULT_AUDIO {
  try {
    const prefs = JSON.parse(platformBridge.readStorage(AUDIO_KEY) ?? 'null');
    return {
      bgmVolume: clampVolume(prefs?.bgmVolume, DEFAULT_AUDIO.bgmVolume),
      videoVolume: clampVolume(prefs?.videoVolume, DEFAULT_AUDIO.videoVolume),
    };
  } catch {
    return DEFAULT_AUDIO;
  }
}

function updateAudio(state: StoryStore, channel: keyof typeof DEFAULT_AUDIO, value: number) {
  const audio = { bgmVolume: state.bgmVolume, videoVolume: state.videoVolume };
  audio[channel] = clampVolume(value, audio[channel]);
  platformBridge.writeStorage(AUDIO_KEY, JSON.stringify(audio));
  return audio;
}

function readSave(graph: StoryGraph, key = SAVE_KEY): SaveState | null {
  try {
    const raw = platformBridge.readStorage(key);
    if (!raw) return null;
    const save: Partial<SaveState> | null = JSON.parse(raw);
    if (
      !save || typeof save.currentNodeId !== 'string' || !getNode(graph, save.currentNodeId) ||
      (save.visitedNodes !== undefined && (!Array.isArray(save.visitedNodes) ||
        !save.visitedNodes.every((id) => typeof id === 'string'))) ||
      !Array.isArray(save.inventory) || !save.inventory.every((id) => typeof id === 'string') ||
      typeof save.sanity !== 'number' || !Number.isFinite(save.sanity) ||
      typeof save.maxSanity !== 'number' || !Number.isFinite(save.maxSanity) || save.maxSanity <= 0 ||
      !save.flags || typeof save.flags !== 'object' || Array.isArray(save.flags) ||
      !Object.values(save.flags).every((flag) => typeof flag === 'boolean') ||
      typeof save.timestamp !== 'number' || !Number.isFinite(save.timestamp)
    ) return null;
    save.visitedNodes = [...new Set([...(save.visitedNodes ?? []), save.currentNodeId])];
    return save as SaveState;
  } catch {
    return null;
  }
}

function restoreProgress(graph: StoryGraph, save: SaveState, node: StoryNode) {
  const { currentNodeId, visitedNodes, inventory, sanity, flags, wantedLevel, currency } = save;
  const maxSanity = Math.min(save.maxSanity, MAX_SANITY);
  const defaultWantedLevel = node.type === 'interactive_video'
    ? node.wantedLevel ?? DEFAULT_WANTED_LEVEL
    : DEFAULT_WANTED_LEVEL;
  const savedOutfitId = typeof save.activeOutfitId === 'string' ? save.activeOutfitId : null;
  const restoredOutfitId = savedOutfitId === null
    ? null
    : LEGACY_OUTFIT_IDS.get(savedOutfitId) ?? savedOutfitId;
  const { activeMission, activeOutfitId } = getNodePresentation(node, restoredOutfitId);
  prepareNodeAssets(currentNodeId, node, graph);
  return {
    ...resetSceneState,
    currentNodeId,
    visitedNodes,
    inventory,
    sanity: clampSanity(sanity, maxSanity),
    maxSanity,
    flags,
    wantedLevel: clampWantedLevel(typeof wantedLevel === 'number' && Number.isFinite(wantedLevel)
      ? wantedLevel
      : defaultWantedLevel),
    currency: typeof currency === 'number' && Number.isFinite(currency) ? currency : DEFAULT_CURRENCY,
    activeMission,
    activeOutfitId,
    missionBanner: null,
    phase: node.type,
    notification: null,
  };
}

function writeSave(key: string, state: StoryStore): boolean {
  const { currentNodeId, visitedNodes, inventory, sanity, maxSanity, flags, wantedLevel, currency, activeOutfitId } = state;
  const save: SaveState = {
    currentNodeId, visitedNodes, inventory, sanity, maxSanity, flags,
    wantedLevel, currency, activeOutfitId, timestamp: Date.now(),
  };
  const raw = JSON.stringify(save);
  platformBridge.writeStorage(key, raw);
  return platformBridge.readStorage(key) === raw;
}

export const useStoryStore = create<StoryStore>((set, get) => ({
  graph,
  ...newProgress(graph.initialNode),
  ...resetSceneState,
  ...readAudioPrefs(),
  phase: 'title',
  nodeEntryVersion: 0,
  hasSave: readSave(graph) !== null,
  notification: null,

  startNewGame() {
    const { graph, saveGame } = get();
    const node = getNode(graph, graph.initialNode);
    if (!node) return;
    const progress = newProgress(graph.initialNode);
    const { activeMission, activeOutfitId, completeMission } = getNodePresentation(node, null);
    prepareNodeAssets(graph.initialNode, node, graph);
    set({
      ...progress,
      nodeEntryVersion: get().nodeEntryVersion + 1,
      ...resetSceneState,
      ...getArrivalStats(node, progress.wantedLevel, progress.currency),
      activeMission,
      activeOutfitId,
      missionBanner: completeMission ?? null,
      phase: node.type,
      notification: null,
    });
    saveGame();
  },

  loadGame() {
    const { graph } = get();
    const save = readSave(graph);
    const node = save && getNode(graph, save.currentNodeId);
    if (!save || !node) {
      set({ hasSave: false });
      return false;
    }
    set({ ...restoreProgress(graph, save, node), nodeEntryVersion: get().nodeEntryVersion + 1, hasSave: true });
    return true;
  },

  saveGame() {
    if (writeSave(SAVE_KEY, get()) && !get().hasSave) {
      set({ hasSave: true });
    }
  },

  resetSave() {
    platformBridge.removeStorage(SAVE_KEY);
    set({ hasSave: false });
  },

  saveToSlot(slotId) {
    const slot = findSlot(slotId);
    return !!slot && writeSave(slot.key, get());
  },

  loadFromSlot(slotId) {
    const { graph, saveGame } = get();
    const slot = findSlot(slotId);
    const save = slot && readSave(graph, slot.key);
    if (!save) return false;
    set({ ...restoreProgress(graph, save, graph.nodes[save.currentNodeId]), nodeEntryVersion: get().nodeEntryVersion + 1 });
    saveGame();
    return true;
  },

  deleteSlot(slotId) {
    const slot = findSlot(slotId);
    if (slot) platformBridge.removeStorage(slot.key);
  },

  listSaveSlots() {
    const { graph } = get();
    return SAVE_SLOTS.map(({ id, key, label }) => {
      const save = readSave(graph, key);
      return save && {
        slotId: id, label, nodeId: save.currentNodeId,
        nodeTitle: graph.nodes[save.currentNodeId].title,
        sanity: clampSanity(save.sanity, Math.min(save.maxSanity, MAX_SANITY)),
        inventoryCount: save.inventory.length, savedAt: save.timestamp,
      };
    });
  },

  jumpToNode(nodeId) {
    get().goToNode(nodeId, { clearOverlays: true });
  },

  getAllChapterNodes() {
    const { graph, visitedNodes } = get();
    return Object.entries(graph.nodes).map(([id, { title, type }]) => ({
      id, title, type, visited: visitedNodes.includes(id),
    }));
  },

  setBgmVolume(v) {
    set(updateAudio(get(), 'bgmVolume', v));
  },

  setVideoVolume(v) {
    set(updateAudio(get(), 'videoVolume', v));
  },

  getCurrentNode() {
    const { graph, currentNodeId } = get();
    return getNode(graph, currentNodeId);
  },

  getItemInfo(itemId) {
    const { items } = get().graph;
    return items && Object.hasOwn(items, itemId) ? items[itemId] : undefined;
  },

  goToNode(nodeId, opts) {
    const {
      graph, visitedNodes, sanity, maxSanity, wantedLevel, currency, missionBanner,
      activeOutfitId: previousOutfitId, saveGame,
    } = get();
    const node = getNode(graph, nodeId);
    if (!node) return;
    const { activeMission, activeOutfitId, completeMission } = getNodePresentation(node, previousOutfitId);
    prepareNodeAssets(nodeId, node, graph);
    set({
      ...resetSceneState,
      currentNodeId: nodeId,
      nodeEntryVersion: get().nodeEntryVersion + 1,
      visitedNodes: visitedNodes.includes(nodeId) ? visitedNodes : [...visitedNodes, nodeId],
      sanity: clampSanity(sanity + (node.type === 'video' ? node.sanityDelta ?? 0 : 0), maxSanity),
      ...getArrivalStats(node, wantedLevel, currency),
      activeMission,
      activeOutfitId,
      missionBanner: opts?.clearOverlays ? null : completeMission ?? missionBanner,
      ...(opts?.clearOverlays && { notification: null }),
      phase: opts?.useDissolve && node.type === 'explore_3d' ? 'transition' : node.type,
      lastVideoFrameDataUrl: opts?.captureFrame ?? null,
    });
    saveGame();
  },

  onVideoProgress(progress01) {
    const { graph, phase, currentNodeId, preloadedAt60ForNode } = get();
    if (phase !== 'video' || !Number.isFinite(progress01) || progress01 < 0.6 ||
      preloadedAt60ForNode === currentNodeId) return;
    void assetPreloader.preloadForNode(currentNodeId, graph);
    set({ preloadedAt60ForNode: currentNodeId });
  },

  onVideoEnded(lastFrameDataUrl) {
    const { phase, getCurrentNode, goToNode } = get();
    const node = getCurrentNode();
    if (phase !== 'video' || node?.type !== 'video') return;
    const captureFrame = lastFrameDataUrl ?? null;
    if (node.nextNode) {
      goToNode(node.nextNode, { captureFrame, useDissolve: true });
    } else {
      set({ phase: node.choices?.length ? 'video' : 'ending', lastVideoFrameDataUrl: captureFrame });
    }
  },

  selectVideoChoice(choiceId) {
    const { phase, graph, inventory, sanity, maxSanity, lastVideoFrameDataUrl, getCurrentNode, goToNode } = get();
    const node = getCurrentNode();
    if (phase !== 'video' || node?.type !== 'video') return;
    const choice = node.choices?.find(({ id }) => id === choiceId);
    if (!choice) return;
    const nextNode = getNode(graph, choice.nextNode);
    if (!nextNode || (choice.requiredItem && !inventory.includes(choice.requiredItem)) ||
      (choice.minSanity !== undefined && sanity < choice.minSanity)) return;
    if (choice.sanityDelta !== undefined) {
      set({ sanity: clampSanity(sanity + choice.sanityDelta, maxSanity) });
    }
    goToNode(choice.nextNode, { captureFrame: lastVideoFrameDataUrl, useDissolve: nextNode.type === 'explore_3d' });
  },

  completeTransition() {
    if (get().phase === 'transition') set({ phase: 'explore_3d' });
  },

  interactHotspot(hotspotId) {
    const { graph, phase, inventory, sanity, maxSanity, getCurrentNode, getItemInfo, goToNode, saveGame } = get();
    const node = getCurrentNode();
    if (phase !== 'explore_3d' || node?.type !== 'explore_3d') return;
    const hotspot = node.hotspots.find(({ id }) => id === hotspotId);
    if (!hotspot) return;
    const { requiredItem, grantItem, sanityDelta, nextNode } = hotspot;
    if (requiredItem && !inventory.includes(requiredItem)) {
      set({ notification: `需要 ${getItemInfo(requiredItem)?.name ?? requiredItem}` });
      return;
    }
    if (nextNode && !getNode(graph, nextNode)) return;

    const acquired = grantItem && !inventory.includes(grantItem) ? grantItem : undefined;
    set({
      sanity: clampSanity(sanity + (sanityDelta ?? 0), maxSanity),
      ...(acquired && {
        inventory: [...inventory, acquired],
        notification: `获得 ${getItemInfo(acquired)?.name ?? acquired}`,
      }),
      ...(!nextNode && grantItem && { inspectingItemId: grantItem }),
    });
    if (nextNode) goToNode(nextNode);
    else saveGame();
  },

  interactVideoHotspot(hotspotId) {
    const {
      graph, phase, inventory, visitedNodes, sanity, maxSanity, wantedLevel, currency,
      getCurrentNode, getItemInfo, goToNode, saveGame,
    } = get();
    const node = getCurrentNode();
    if (phase !== 'interactive_video' || node?.type !== 'interactive_video') return;
    const hotspot = node.hotspots.find(({ id }) => id === hotspotId);
    if (!hotspot) return;
    const { requiredItem, grantItem, inspectItem, sanityDelta, wantedDelta, currencyDelta, openWardrobe, completeMission } = hotspot;
    const nextNode = inspectItem ? undefined : hotspot.nextNode;
    const inspectingItemId = inspectItem ?? (nextNode ? undefined : grantItem);
    if (requiredItem && !inventory.includes(requiredItem)) {
      set({ notification: hotspot.lockedHint ?? `需要 ${getItemInfo(requiredItem)?.name ?? requiredItem}` });
      return;
    }
    if (nextNode && !getNode(graph, nextNode)) return;

    const acquired = grantItem && !inventory.includes(grantItem) ? grantItem : undefined;
    const afterInspectNode = hotspot.afterInspectNode;
    const pendingAfterInspectNode = inspectingItemId && afterInspectNode &&
      !visitedNodes.includes(afterInspectNode) && getNode(graph, afterInspectNode) ? afterInspectNode : null;
    set({
      ...((!grantItem || acquired) && {
        sanity: clampSanity(sanity + (sanityDelta ?? 0), maxSanity),
        wantedLevel: clampWantedLevel(wantedLevel + (wantedDelta ?? 0)),
        currency: currency + (currencyDelta ?? 0),
      }),
      ...(acquired && {
        inventory: [...inventory, acquired],
        notification: `获得 ${getItemInfo(acquired)?.name ?? acquired}`,
      }),
      ...(inspectingItemId && { inspectingItemId, pendingAfterInspectNode }),
      ...(openWardrobe && { wardrobeOpen: true }),
      ...(completeMission && { activeMission: null, missionBanner: completeMission }),
    });
    platformBridge.hapticFeedback('medium');
    if (nextNode) goToNode(nextNode);
    else saveGame();
  },

  selectOutfit(outfitId) {
    const { phase, getCurrentNode, saveGame } = get();
    const node = getCurrentNode();
    if (phase !== 'interactive_video' || node?.type !== 'interactive_video') return;
    const outfit = node.outfits?.find(({ id }) => id === outfitId);
    if (!outfit || outfit.owned === false) return;
    set({ activeOutfitId: outfitId, notification: `已更换行装 · ${outfit.label}` });
    platformBridge.hapticFeedback('light');
    saveGame();
  },

  toggleWardrobe(open) {
    set(({ wardrobeOpen }) => ({ wardrobeOpen: open ?? !wardrobeOpen }));
  },

  dismissMissionBanner() {
    set({ missionBanner: null });
  },

  openInspect(itemId) {
    set({ inspectingItemId: itemId, pendingAfterInspectNode: null });
  },

  closeInspect() {
    const { pendingAfterInspectNode, goToNode } = get();
    if (pendingAfterInspectNode) {
      goToNode(pendingAfterInspectNode);
    } else {
      set({ inspectingItemId: null });
    }
  },

  adjustSanity(delta) {
    const { phase, sanity, maxSanity, saveGame } = get();
    if (!Number.isFinite(delta)) return;
    set({ sanity: clampSanity(sanity + delta, maxSanity) });
    if (phase !== 'title') saveGame();
  },

  clearNotification() {
    set({ notification: null });
  },
}));
