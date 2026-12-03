import React, { useEffect, useState } from 'react';
import { useStoryStore } from './core/StoryEngine';
import { sanctuaryAudio } from './scene/ambientAudio';
import { DarkFantasyStage } from './scene/DarkFantasyStage';
import { DissolveOverlay } from './scene/DissolveOverlay';
import { ItemInspector3D } from './scene/ItemInspector3D';
import { DarkFantasyHUD } from './ui/DarkFantasyHUD';
import { EndingScreen } from './ui/EndingScreen';
import { TitleScreen } from './ui/TitleScreen';
import { VideoStage } from './ui/VideoStage';

export default function App() {
  const {
    graph,
    currentNodeId,
    phase,
    inventory,
    sanity,
    maxSanity,
    inspectingItemId,
    lastVideoFrameDataUrl,
    hasSave,
    notification,
    startNewGame,
    loadGame,
    saveGame,
    getCurrentNode,
    getItemInfo,
    onVideoProgress,
    onVideoEnded,
    selectVideoChoice,
    completeTransition,
    interactHotspot,
    openInspect,
    closeInspect,
    clearNotification,
  } = useStoryStore();

  const [audioMuted, setAudioMuted] = useState(false);

  // Sync procedural sanctuary ambient drone: active in 3D exploration/transition, paused during video playback
  useEffect(() => {
    if (phase === 'explore_3d' || phase === 'transition') {
      sanctuaryAudio.start();
      sanctuaryAudio.setMuted(audioMuted);
    } else {
      sanctuaryAudio.setMuted(true);
    }
  }, [phase, audioMuted]);

  const currentNode = getCurrentNode();
  const initialNode = graph.nodes[graph.initialNode];
  const inspectedItem = inspectingItemId
    ? getItemInfo(inspectingItemId) ?? {
        id: inspectingItemId,
        name: inspectingItemId,
        description: '一件散发着微弱灰烬气息的古老圣物。',
      }
    : null;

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

  return (
    <main className="df-root">
      {/* Live 3D Exploration Stage (mounted beneath DissolveOverlay during transition) */}
      {show3DStage && (
        <DarkFantasyStage
          nodeId={currentNodeId}
          node={currentNode}
          sanity={sanity}
          inventory={inventory}
          onInteractHotspot={interactHotspot}
        />
      )}

      {/* Pre-rendered FMV Video Stage */}
      {currentNode.type === 'video' && phase === 'video' && (
        <VideoStage
          nodeId={currentNodeId}
          node={currentNode}
          sanity={sanity}
          inventory={inventory}
          onProgress={onVideoProgress}
          onEnded={onVideoEnded}
          onSelectChoice={selectVideoChoice}
        />
      )}

      {/* Seamless GLSL Video Last-Frame -> 3D Dissolve Shader Overlay */}
      {phase === 'transition' && (
        <DissolveOverlay
          frameDataUrl={lastVideoFrameDataUrl}
          onComplete={completeTransition}
        />
      )}

      {/* Etched Parchment & Brass Dark-Fantasy HUD */}
      <DarkFantasyHUD
        title={currentNode.title}
        phase={phase}
        sanity={sanity}
        maxSanity={maxSanity}
        inventory={inventory}
        getItemInfo={getItemInfo}
        notification={notification}
        onInspectItem={openInspect}
        onSave={saveGame}
        onRestart={startNewGame}
        onClearNotification={clearNotification}
        audioMuted={audioMuted}
        onToggleAudio={() => setAudioMuted((prev) => !prev)}
      />

      {/* 360° 3D Reliquary Item Inspector */}
      {inspectedItem && (
        <ItemInspector3D item={inspectedItem} onClose={closeInspect} />
      )}
    </main>
  );
}
