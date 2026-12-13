import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useStoryStore } from './core/StoryEngine';
import { sanctuaryAudio } from './scene/ambientAudio';
import { AtmosphereOverlay } from './scene/AtmosphereOverlay';
import { DarkFantasyStage } from './scene/DarkFantasyStage';
import { DissolveOverlay } from './scene/DissolveOverlay';
import { ItemInspector3D } from './scene/ItemInspector3D';
import { DarkFantasyHUD, FlameVignette } from './ui/DarkFantasyHUD';
import {
  EndingScreen,
  normalizeEndingList,
  readUnlockedEndings,
  resolveEndingId,
  writeUnlockedEndings,
} from './ui/EndingScreen';
import {
  HOTSPOT_ZOOM_SCALE,
  InteractiveVideoStage,
  type HotspotBridge,
} from './ui/InteractiveVideoStage';
import { MissionCompleteBanner } from './ui/MissionCompleteBanner';
import { SystemMenuModal, type SystemMenuTab } from './ui/SystemMenuModal';
import { TitleScreen } from './ui/TitleScreen';
import { VideoStage } from './ui/VideoStage';
import { WardrobeDrawer } from './ui/WardrobeDrawer';

/** 尾帧衔接层：上一段视频的最后一帧覆盖在新视频之上，直到新视频首帧解码就绪 */
interface BridgeFrame {
  src: string;
  /** 新视频的几何：过场为全屏 `cover`，互动视频为 16:9 锁定画框 */
  fit: 'cover' | 'frame';
  /** 叠化起点（与热点推镜的 transform-origin 对齐） */
  originX: number;
  originY: number;
  /** 起始缩放：热点推镜切出时为 `HOTSPOT_ZOOM_SCALE`，普通切镜为 1 */
  fromScale: number;
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, idx) => item === b[idx]);

/** 新视频首帧迟迟未就绪时的兜底揭开时间 */
const BRIDGE_SAFETY_MS = 650;
/** 尾帧叠化时长（0.65s） */
const BRIDGE_DISSOLVE_MS = 650;
const BRIDGE_DISSOLVE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';
/** 叠化动画事件丢失时的兜底清理时间 */
const BRIDGE_CLEANUP_MS = 900;

export default function App() {
  const {
    graph,
    currentNodeId,
    nodeEntryVersion,
    phase,
    inventory,
    sanity,
    maxSanity,
    flame,
    truth,
    stance,
    triggeredHotspots,
    flags,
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
  const [unlockedEndings, setUnlockedEndings] = useState<string[]>(
    readUnlockedEndings
  );

  // 尾帧衔接（零黑屏）：bridgeFrame 覆盖新视频 → 首帧就绪后 0.65s 叠化揭开
  const [bridgeFrame, setBridgeFrame] = useState<BridgeFrame | null>(null);
  const [bridgeDissolving, setBridgeDissolving] = useState(false);
  const bridgeTimerRef = useRef(0);
  const bridgePendingRef = useRef(false);
  const bridgeImgRef = useRef<HTMLImageElement | null>(null);
  // 黑幕只在「无尾帧衔接」的入口重播；有衔接时保持旧 key，避免叠化之上再闪暗场
  const [curtainKey, setCurtainKey] = useState('curtain-init');
  const lastEntryRef = useRef<string | null>(null);

  const openMenu = useCallback((tab: SystemMenuTab = 'saves') => {
    setMenuTab(tab);
    setMenuOpen(true);
  }, []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const toggleAudio = useCallback(() => setAudioMuted((prev) => !prev), []);

  /** 灯火归零坏结局标志（E4）：与玩家归零时所在的节点无关 */
  const flameExtinguished = flags.flame_extinguished === true;
  const endingId = resolveEndingId(currentNodeId, flameExtinguished);

  // Record reached Chapter 1 endings for the ending gallery
  // （写入前过滤旧版废弃结局 ID：归一后的列表再回写 localStorage）
  useEffect(() => {
    if (phase !== 'ending' || !endingId) return;
    setUnlockedEndings((prev) => {
      const next = normalizeEndingList([...prev, endingId]);
      if (sameList(prev, next)) return prev;
      writeUnlockedEndings(next);
      return next;
    });
  }, [phase, endingId]);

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

  const currentNode = getCurrentNode();

  // 情绪轨：节点切换时 1.6s 交叉淡入淡出；与当前活跃轨道相同则绝不重置进度、不断音
  // （声明在 start() 之前：首次进入时直接装载本节点的情绪轨，不会先起 explore 再切）
  useEffect(() => {
    sanctuaryAudio.setTrack(currentNode?.bgmTrack ?? 'explore');
  }, [currentNodeId, currentNode?.bgmTrack]);

  // BGM 音量倍率：实时作用于环境配乐的淡入淡出与过场闪避
  useEffect(() => {
    sanctuaryAudio.setBgmVolume(bgmVolume);
  }, [bgmVolume]);

  // 影片音量倍率：同时作用于 SFX 声桥
  useEffect(() => {
    sanctuaryAudio.setVideoVolume(videoVolume);
  }, [videoVolume]);

  // 跨节点永不断音的多轨 BGM：过场（phase === 'video'）只闪避到 42% 氛围铺底，绝不静音
  useEffect(() => {
    if (phase === 'title') {
      sanctuaryAudio.setMuted(true);
      return;
    }
    sanctuaryAudio.setDucked(phase === 'video');
    sanctuaryAudio.start();
    sanctuaryAudio.setMuted(audioMuted);
  }, [phase, audioMuted]);

  // 打开 3D 圣物检视器
  useEffect(() => {
    if (inspectingItemId) sanctuaryAudio.playSfx('relic_open');
  }, [inspectingItemId]);

  // 切入新过场 / 跨节点：轻柔播放一次 transition 声桥，把两段画面焊在一起
  // （声明在静音同步之后：首次从标题进入时引擎已解除静音，声桥不会被吞掉）
  useEffect(() => {
    if (phase === 'title') return;
    sanctuaryAudio.playSfx('transition');
  }, [currentNodeId, nodeEntryVersion]);

  const clearBridgeTimer = useCallback(() => {
    if (!bridgeTimerRef.current) return;
    window.clearTimeout(bridgeTimerRef.current);
    bridgeTimerRef.current = 0;
  }, []);

  const dismissBridge = useCallback(() => {
    clearBridgeTimer();
    bridgePendingRef.current = false;
    setBridgeFrame(null);
    setBridgeDissolving(false);
  }, [clearBridgeTimer]);

  /** 新视频首帧就绪（或兜底定时器到点）：把尾帧以 0.65s 电影叠化揭开 */
  const revealBridge = useCallback(() => {
    if (!bridgePendingRef.current) return;
    bridgePendingRef.current = false;
    clearBridgeTimer();
    setBridgeDissolving(true);
    bridgeTimerRef.current = window.setTimeout(dismissBridge, BRIDGE_CLEANUP_MS);
  }, [clearBridgeTimer, dismissBridge]);

  /** 进入新视频节点：用上一段最后一帧覆盖新视频，并启动 650ms 兜底揭开定时器 */
  const coverWithBridge = useCallback(
    (frame: BridgeFrame) => {
      clearBridgeTimer();
      bridgePendingRef.current = true;
      setBridgeFrame(frame);
      setBridgeDissolving(false);
      bridgeTimerRef.current = window.setTimeout(revealBridge, BRIDGE_SAFETY_MS);
    },
    [clearBridgeTimer, revealBridge]
  );

  useEffect(() => clearBridgeTimer, [clearBridgeTimer]);

  /**
   * 尾帧叠化：只驱动 `opacity` + `transform`（纯合成器属性，Web Animations 在合成线程执行）。
   * 刻意不走 CSS 关键帧里的 `filter: blur()`——整屏滤镜动画会让转场在主线程 / 合成线程上掉帧。
   */
  useEffect(() => {
    if (!bridgeDissolving) return;
    const img = bridgeImgRef.current;
    if (!img) return;
    const fromScale = bridgeFrame?.fromScale ?? 1;
    const toScale = fromScale > 1 ? 1.19 : 1.03;
    const animation = img.animate(
      [
        { opacity: 1, transform: `scale(${fromScale})` },
        { opacity: 0, transform: `scale(${toScale})` },
      ],
      {
        duration: BRIDGE_DISSOLVE_MS,
        easing: BRIDGE_DISSOLVE_EASING,
        fill: 'forwards',
      }
    );
    animation.onfinish = dismissBridge;
    return () => {
      animation.onfinish = null;
      animation.cancel();
    };
  }, [bridgeDissolving, bridgeFrame, dismissBridge]);

  // 节点 / 阶段入口（在浏览器绘制前执行）：决定走「尾帧衔接」还是「黑幕揭幕」
  useLayoutEffect(() => {
    const entryKey = `${currentNodeId}-${nodeEntryVersion}-${phase}`;
    if (lastEntryRef.current === entryKey) return;
    lastEntryRef.current = entryKey;

    const isVideoPhase = phase === 'video' || phase === 'interactive_video';
    // 过场 / 互动视频自然播完或抉择切出：StoryEngine 已带回上一段最后一帧
    if (isVideoPhase && lastVideoFrameDataUrl) {
      coverWithBridge({
        src: lastVideoFrameDataUrl,
        fit: phase === 'video' ? 'cover' : 'frame',
        originX: 50,
        originY: 50,
        fromScale: 1,
      });
    }
    // 互动视频经热点推镜切出：桥帧已在同一批次写入（bridgePendingRef），同样不再重播黑幕
    if (!isVideoPhase || (!lastVideoFrameDataUrl && !bridgePendingRef.current)) {
      setCurtainKey(`curtain-${entryKey}`);
    }
  }, [
    currentNodeId,
    nodeEntryVersion,
    phase,
    lastVideoFrameDataUrl,
    coverWithBridge,
  ]);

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

  /**
   * 互动视频热点：
   * - 推进热点（带 `nextNode`）由 InteractiveVideoStage 先做 0.35s 推镜，结束瞬间把最后一帧交到这里，
   *   同一批次内切入目标节点并用该帧覆盖新视频（缩放 / 原点与推镜终点对齐，零黑屏、零回弹）；
   * - 推镜 / 圣物检视的音效由舞台与 `inspectingItemId` 副作用负责，这里只保留行装提示音。
   */
  const handleInteractVideoHotspot = useCallback(
    (hotspotId: string, bridge?: HotspotBridge) => {
      if (menuOpen || inspectingItemId) return;
      const hotspot =
        currentNode?.type === 'interactive_video'
          ? currentNode.hotspots.find(({ id }) => id === hotspotId)
          : undefined;
      if (hotspot?.openWardrobe) sanctuaryAudio.playRelicChime();

      const nextType = hotspot?.nextNode
        ? graph.nodes[hotspot.nextNode]?.type
        : undefined;
      if (
        bridge?.frame &&
        (nextType === 'video' || nextType === 'interactive_video')
      ) {
        coverWithBridge({
          src: bridge.frame,
          fit: nextType === 'video' ? 'cover' : 'frame',
          originX: bridge.originX,
          originY: bridge.originY,
          fromScale: HOTSPOT_ZOOM_SCALE,
        });
      }
      interactVideoHotspot(hotspotId);
    },
    [
      menuOpen,
      inspectingItemId,
      currentNode,
      graph,
      coverWithBridge,
      interactVideoHotspot,
    ]
  );

  /**
   * 抉择切出：VideoStage 不会走 `onEnded`，所以先把抉择面板下定格的本段最后一帧写入 store，
   * `selectVideoChoice → goToNode` 才能带上正确的尾帧衔接帧；
   * 否则会沿用「上一段」视频的旧帧，切镜瞬间闪回旧画面（观感上像重复播放）。
   */
  const handleSelectChoice = useCallback(
    (choiceId: string, lastFrameDataUrl?: string | null) => {
      if (lastFrameDataUrl) {
        useStoryStore.setState({ lastVideoFrameDataUrl: lastFrameDataUrl });
      }
      selectVideoChoice(choiceId);
    },
    [selectVideoChoice]
  );

  let content: ReactNode;
  if (phase === 'title') {
    content = (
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
  } else if (phase === 'ending' || !currentNode) {
    content = (
      <EndingScreen
        endingNodeId={currentNodeId}
        endingTitle={currentNode?.title}
        unlockedEndings={unlockedEndings}
        flame={flame}
        maxFlame={maxSanity}
        truth={truth}
        stance={stance}
        flameExtinguished={flameExtinguished}
        inventory={inventory}
        getItemInfo={getItemInfo}
        onRestart={startNewGame}
      />
    );
  } else {
    const show3DStage =
      currentNode.type === 'explore_3d' &&
      (phase === 'explore_3d' || phase === 'transition');
    // 节点进入版本号参与 key：读档 / 回溯到同一节点时也能完整重播
    const stageKey = `${currentNodeId}-${nodeEntryVersion}`;
    const interactivePaused = menuOpen || Boolean(inspectingItemId);

    content = (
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
              truth={truth}
              flags={flags}
              triggeredHotspots={triggeredHotspots}
              wardrobeOpen={wardrobeOpen}
              audioMuted={audioMuted}
              videoVolume={videoVolume}
              paused={interactivePaused}
              onFirstFrameReady={revealBridge}
              onProgress={onVideoProgress}
              onInteractHotspot={handleInteractVideoHotspot}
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
            flame={flame}
            truth={truth}
            flags={flags}
            inventory={inventory}
            audioMuted={audioMuted}
            videoVolume={videoVolume}
            paused={menuOpen}
            onToggleAudio={toggleAudio}
            onOpenMenu={() => openMenu()}
            getItemInfo={getItemInfo}
            onFirstFrameReady={revealBridge}
            onProgress={onVideoProgress}
            onEnded={onVideoEnded}
            onSelectChoice={handleSelectChoice}
          />
        )}

        {/* Zero-black-frame bridge: last frame of the previous video covers the new one until its
            first frame is decoded, then dissolves out over 0.65s (opacity 1 -> 0 + slight scale) */}
        {bridgeFrame && (
          <img
            ref={bridgeImgRef}
            className={`df-bridge-frame is-${bridgeFrame.fit}`}
            src={bridgeFrame.src}
            alt=""
            aria-hidden="true"
            draggable={false}
            style={{
              transformOrigin: `${bridgeFrame.originX}% ${bridgeFrame.originY}%`,
              transform: `scale(${bridgeFrame.fromScale})`,
              // 叠化只走 opacity / transform：内联覆盖 CSS 里的 filter: blur()，并提前提升为独立合成层
              filter: 'none',
              willChange: 'opacity, transform',
            }}
          />
        )}

        {/* Subtle cinema crossfade curtain — only replayed on entries without a tail-frame bridge */}
        <div
          key={curtainKey}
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

        {/* 灯火将熄的冷暗晕影：灯火 ≤ 50 时自屏幕边缘浮现，跨过场 / 互动场景持续存在 */}
        <FlameVignette flame={flame} maxFlame={maxSanity} />

        {/* 3A Game HUD — auto-hidden during pure cinema cutscenes (`phase === 'video'`) */}
        {phase !== 'video' && (
          <DarkFantasyHUD
            title={currentNode.title}
            phase={phase}
            flame={flame}
            maxFlame={maxSanity}
            truth={truth}
            stance={stance}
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

  return (
    <>
      {content}
      {/* 常驻连续前景氛围层：跨切点不卸载重建，始终位于所有视频舞台之上、HUD 之下 */}
      <AtmosphereOverlay track={currentNode?.bgmTrack ?? 'explore'} />
    </>
  );
}
