import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStoryStore } from './core/StoryEngine';
import { sanctuaryAudio } from './scene/ambientAudio';
import { DarkFantasyStage } from './scene/DarkFantasyStage';
import { DissolveOverlay } from './scene/DissolveOverlay';
import { ItemInspector3D } from './scene/ItemInspector3D';
import { DarkFantasyHUD } from './ui/DarkFantasyHUD';
import { EndingScreen } from './ui/EndingScreen';
import { InteractiveVideoStage } from './ui/InteractiveVideoStage';
import { MissionCompleteBanner } from './ui/MissionCompleteBanner';
import { SystemMenuModal, type SystemMenuTab } from './ui/SystemMenuModal';
import { TitleScreen } from './ui/TitleScreen';
import { VideoStage } from './ui/VideoStage';
import { WardrobeDrawer } from './ui/WardrobeDrawer';

export default function App() {
  const {
    graph,
    currentNodeId,
    nodeEntryVersion,
    phase,
    inventory,
    sanity,
    maxSanity,
    wantedLevel,
    currency,
    activeMission,
    missionBanner,
    activeOutfitId,
    wardrobeOpen,
    inspectingItemId,
    lastVideoFrameDataUrl,
    hasSave,
    bgmVolume,
    videoVolume,
    notification,
    startNewGame,
    loadGame,
    saveGame,
    saveToSlot,
    loadFromSlot,
    deleteSlot,
    listSaveSlots,
    jumpToNode,
    getAllChapterNodes,
    setBgmVolume,
    setVideoVolume,
    getCurrentNode,
    getItemInfo,
    onVideoProgress,
    onVideoEnded,
    selectVideoChoice,
    completeTransition,
    interactHotspot,
    interactVideoHotspot,
    selectOutfit,
    toggleWardrobe,
    dismissMissionBanner,
    openInspect,
    closeInspect,
    clearNotification,
  } = useStoryStore();

  const [audioMuted, setAudioMuted] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuTab, setMenuTab] = useState<SystemMenuTab>('saves');
  const [unlockedEndings, setUnlockedEndings] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('df_ch1_unlocked_endings');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const openMenu = useCallback((tab: SystemMenuTab = 'saves') => {
    setMenuTab(tab);
    setMenuOpen(true);
  }, []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const toggleAudio = useCallback(() => setAudioMuted((prev) => !prev), []);

  // Record reached Chapter 1 endings for the ending gallery
  useEffect(() => {
    if (phase === 'ending' && currentNodeId) {
      setUnlockedEndings((prev) => {
        if (prev.includes(currentNodeId)) return prev;
        const next = [...prev, currentNodeId];
        try {
          localStorage.setItem('df_ch1_unlocked_endings', JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    }
  }, [phase, currentNodeId]);

  // Esc：优先关闭 3D 检视器 → 其次关闭系统菜单 / 行装衣柜 → 否则呼出系统菜单
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat) return;
      if (inspectingItemId) {
        event.preventDefault();
        closeInspect();
        return;
      }
      if (menuOpen) {
        event.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (phase === 'title' || phase === 'ending') return;
      event.preventDefault();
      if (wardrobeOpen) {
        toggleWardrobe(false);
        return;
      }
      openMenu();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    phase,
    menuOpen,
    wardrobeOpen,
    inspectingItemId,
    closeInspect,
    toggleWardrobe,
    openMenu,
  ]);

  // BGM 音量倍率：实时作用于环境配乐的淡入淡出与过场闪避
  useEffect(() => {
    sanctuaryAudio.setBgmVolume(bgmVolume);
  }, [bgmVolume]);

  // Sync Suno orchestral BGM across gameplay & cutscenes (smoothly fades to 0 during cutscenes that carry baked-in BGM)
  useEffect(() => {
    if (phase === 'title') {
      sanctuaryAudio.setMuted(true);
      return;
    }
    // 先设置闪避状态再启动：过场影片自带 BGM，环境配乐从 0 开始就不会先淡入再闪避
    sanctuaryAudio.setDucked(phase === 'video');
    sanctuaryAudio.start();
    sanctuaryAudio.setMuted(audioMuted);
  }, [phase, audioMuted]);

  const currentNode = getCurrentNode();
  const initialNode = graph.nodes[graph.initialNode];
  const items = useMemo(() => graph.items ?? {}, [graph]);
  const inspectedItem = inspectingItemId
    ? getItemInfo(inspectingItemId) ?? {
        id: inspectingItemId,
        name: inspectingItemId,
        description: '一件散发着微弱灰烬气息的古老圣物。',
      }
    : null;

  const outfits =
    currentNode?.type === 'interactive_video' ? currentNode.outfits ?? [] : [];

  const handleWardrobeGamepad = useCallback(
    (action: 'up' | 'down' | 'confirm' | 'back') => {
      if (menuOpen) return;
      if (action === 'back') {
        toggleWardrobe(false);
        return;
      }
      if (outfits.length === 0) return;
      const curIdx = Math.max(
        0,
        outfits.findIndex((o) => o.id === activeOutfitId)
      );
      if (action === 'up') {
        const next = outfits[(curIdx - 1 + outfits.length) % outfits.length];
        if (next) selectOutfit(next.id);
      } else if (action === 'down') {
        const next = outfits[(curIdx + 1) % outfits.length];
        if (next) selectOutfit(next.id);
      } else if (action === 'confirm') {
        sanctuaryAudio.playRelicChime();
        toggleWardrobe(false);
      }
    },
    [menuOpen, outfits, activeOutfitId, selectOutfit, toggleWardrobe]
  );

  if (phase === 'title') {
    return (
      <TitleScreen
        title={initialNode?.title ?? '沉没圣堂的守夜人'}
        hasSave={hasSave}
        onStartNew={startNewGame}
        onContinue={() => {
          const ok = loadGame();
          if (!ok) startNewGame();
        }}
      />
    );
  }

  if (phase === 'ending' || !currentNode) {
    return (
      <EndingScreen
        endingNodeId={currentNodeId}
        endingTitle={currentNode?.title}
        unlockedEndings={unlockedEndings}
        sanity={sanity}
        maxSanity={maxSanity}
        inventory={inventory}
        getItemInfo={getItemInfo}
        onRestart={startNewGame}
      />
    );
  }

  const show3DStage =
    currentNode.type === 'explore_3d' &&
    (phase === 'explore_3d' || phase === 'transition');
  // 节点进入版本号参与 key：读档 / 回溯到同一节点时也能完整重播
  const stageKey = `${currentNodeId}-${nodeEntryVersion}`;
  const interactivePaused = menuOpen || Boolean(inspectingItemId);

  return (
    <main className="df-root">
      {/* Route B: Double-Buffered Interactive Video Stage with 16:9-locked Spatial Hotspots */}
      {currentNode.type === 'interactive_video' &&
        phase === 'interactive_video' && (
          <InteractiveVideoStage
            key={stageKey}
            nodeId={currentNodeId}
            node={currentNode}
            activeOutfitId={activeOutfitId}
            inventory={inventory}
            wardrobeOpen={wardrobeOpen}
            audioMuted={audioMuted}
            videoVolume={videoVolume}
            paused={interactivePaused}
            onProgress={onVideoProgress}
            onInteractHotspot={(id) => {
              if (menuOpen || inspectingItemId) return;
              sanctuaryAudio.playRelicChime();
              interactVideoHotspot(id);
            }}
            onGamepadNav={handleWardrobeGamepad}
          />
        )}

      {/* Optional 3D Close-Up Inspection Stage */}
      {show3DStage && (
        <DarkFantasyStage
          key={stageKey}
          nodeId={currentNodeId}
          node={currentNode}
          sanity={sanity}
          inventory={inventory}
          onInteractHotspot={interactHotspot}
        />
      )}

      {/* Pre-rendered FMV Cutscene Stage */}
      {currentNode.type === 'video' && phase === 'video' && (
        <VideoStage
          key={stageKey}
          nodeId={currentNodeId}
          node={currentNode}
          sanity={sanity}
          inventory={inventory}
          audioMuted={audioMuted}
          videoVolume={videoVolume}
          paused={menuOpen}
          onToggleAudio={toggleAudio}
          onOpenMenu={() => openMenu()}
          getItemInfo={getItemInfo}
          onProgress={onVideoProgress}
          onEnded={onVideoEnded}
          onSelectChoice={selectVideoChoice}
        />
      )}

      {/* Subtle cinema crossfade curtain on node/phase changes */}
      <div
        key={`curtain-${stageKey}-${phase}`}
        className="df-stage-curtain"
        aria-hidden="true"
      />

      {/* Seamless GLSL Video Last-Frame -> 3D Dissolve Shader Overlay */}
      {phase === 'transition' && (
        <DissolveOverlay
          frameDataUrl={lastVideoFrameDataUrl}
          onComplete={completeTransition}
        />
      )}

      {/* GTA-style Translucent Wardrobe Drawer */}
      {wardrobeOpen && outfits.length > 0 && (
        <WardrobeDrawer
          outfits={outfits}
          activeOutfitId={activeOutfitId}
          onSelectOutfit={(id) => {
            sanctuaryAudio.playRelicChime();
            selectOutfit(id);
          }}
          onClose={() => toggleWardrobe(false)}
        />
      )}

      {/* Cinematic Gold "任务完成" Banner */}
      {missionBanner && (
        <MissionCompleteBanner
          title={missionBanner}
          onDismiss={dismissMissionBanner}
        />
      )}

      {/* 3A Game HUD — auto-hidden during pure cinema cutscenes (`phase === 'video'`) */}
      {phase !== 'video' && (
        <DarkFantasyHUD
          title={currentNode.title}
          phase={phase}
          sanity={sanity}
          maxSanity={maxSanity}
          wantedLevel={wantedLevel}
          currency={currency}
          activeMission={activeMission}
          hasWardrobe={outfits.length > 0}
          wardrobeOpen={wardrobeOpen}
          inventory={inventory}
          getItemInfo={getItemInfo}
          notification={notification}
          onInspectItem={openInspect}
          onToggleWardrobe={() => toggleWardrobe()}
          onSave={saveGame}
          onRestart={startNewGame}
          onClearNotification={clearNotification}
          audioMuted={audioMuted}
          onToggleAudio={toggleAudio}
          onOpenMenu={() => openMenu()}
        />
      )}

      {/* 360° 3D Reliquary Item Inspector */}
      {inspectedItem && (
        <ItemInspector3D
          item={inspectedItem}
          onClose={closeInspect}
          onOpenReliquary={() => openMenu('reliquary')}
        />
      )}

      {/* Sanctuary Archives / System Menu (saves · chapter rewind · 3D reliquary · audio) */}
      <SystemMenuModal
        open={menuOpen}
        tab={menuTab}
        onTabChange={setMenuTab}
        onClose={closeMenu}
        currentNodeId={currentNodeId}
        currentNodeTitle={currentNode.title}
        sanity={sanity}
        maxSanity={maxSanity}
        inventory={inventory}
        items={items}
        listSaveSlots={listSaveSlots}
        onSaveToSlot={saveToSlot}
        onLoadFromSlot={loadFromSlot}
        onDeleteSlot={deleteSlot}
        getAllChapterNodes={getAllChapterNodes}
        onJumpToNode={(nodeId) => {
          sanctuaryAudio.playRelicChime();
          jumpToNode(nodeId);
          closeMenu();
        }}
        onInspectItem={(itemId) => {
          closeMenu();
          openInspect(itemId);
        }}
        bgmVolume={bgmVolume}
        videoVolume={videoVolume}
        onChangeBgmVolume={setBgmVolume}
        onChangeVideoVolume={setVideoVolume}
        audioMuted={audioMuted}
        onToggleAudio={toggleAudio}
      />
    </main>
  );
}
