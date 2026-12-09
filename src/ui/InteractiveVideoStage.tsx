import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, HelpCircle, Lock, MapPin, Shirt } from 'lucide-react';
import type { InteractiveVideoNode, VideoHotspot } from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { resolveAssetUrl } from '../scene/gltfLoader';

interface HotspotLadderState {
  /** `requiredItem` 尚未持有：锁定态，不参与主线高亮，点击仍透传给 StoryEngine 弹出 `lockedHint` */
  isLocked: boolean;
  /** `grantItem` 已持有：阶梯已完成（例如徽章热点在看完动机过场回来后恢复普通已收集态） */
  isCompleted: boolean;
  /** 当前场景唯一的「下一步主线」：isPrimary 且未锁定、未完成的 hotspots 中按配置顺序的第一顺位 */
  isActivePrimary: boolean;
}

/**
 * 主线阶梯状态机（纯函数）：
 * 1. requiredItem 未持有 → 锁定态（半透明暗灰 + 锁图标 + 「待查明线索」），绝不抢主线高亮；
 * 2. grantItem 已持有 → 已完成（已收集态），不再抢主线高亮；
 * 3. 其余 isPrimary 热点中的第一顺位 → 唯一主线呼吸高亮（古铜金光环 + 「主线」微标签）。
 */
export function resolveHotspotLadder(
  hotspots: VideoHotspot[],
  inventory: string[]
): Map<string, HotspotLadderState> {
  const states = new Map<string, HotspotLadderState>();
  let activePrimaryId: string | null = null;

  for (const hs of hotspots) {
    const isLocked = Boolean(
      hs.requiredItem && !inventory.includes(hs.requiredItem)
    );
    const isCompleted = Boolean(
      hs.grantItem && inventory.includes(hs.grantItem)
    );
    const isActivePrimary = Boolean(
      hs.isPrimary && !isLocked && !isCompleted && activePrimaryId === null
    );
    if (isActivePrimary) activePrimaryId = hs.id;
    states.set(hs.id, { isLocked, isCompleted, isActivePrimary });
  }

  return states;
}

interface InteractiveVideoStageProps {
  nodeId: string;
  node: InteractiveVideoNode;
  activeOutfitId: string | null;
  inventory: string[];
  wardrobeOpen: boolean;
  audioMuted: boolean;
  /** 影片音量（0..1），实时作用于两个 <video> 槽位 */
  videoVolume?: number;
  /** 系统菜单 / 3D 检视打开期间暂停互动循环视频 */
  paused?: boolean;
  onProgress: (progress01: number) => void;
  onInteractHotspot: (hotspotId: string) => void;
  onGamepadNav?: (action: 'up' | 'down' | 'confirm' | 'back') => void;
}

/**
 * Route B Double-Buffered A/B Zero-Blink Interactive Video Stage.
 * - Uses two ping-pong <video> slots so outfit switches and scene loops transition with 0ms black flash.
 * - Locks spatial hotspots (`?` / `📍` / `👗` / `🔍`) strictly to the rendered 16:9 video box across mobile & PC.
 * - Polls standard Gamepad API (`A`/`B`/`D-Pad`) for console-like control.
 */
export const InteractiveVideoStage: React.FC<InteractiveVideoStageProps> = ({
  nodeId,
  node,
  activeOutfitId,
  inventory,
  wardrobeOpen,
  audioMuted,
  videoVolume = 1,
  paused = false,
  onProgress,
  onInteractHotspot,
  onGamepadNav,
}) => {
  const activeOutfit = useMemo(
    () => node.outfits?.find((o) => o.id === activeOutfitId) ?? null,
    [node.outfits, activeOutfitId]
  );

  const desiredRawSrc = activeOutfit?.videoSrc ?? node.videoSrc;
  const desiredSrc = useMemo(
    () => resolveAssetUrl(assetPreloader.getPreloadedVideoUrl(desiredRawSrc)),
    [desiredRawSrc]
  );

  // Double-buffer A/B slots
  const [activeSlot, setActiveSlot] = useState<'A' | 'B'>('A');
  const [slotSrcs, setSlotSrcs] = useState<{ A: string; B: string }>({
    A: desiredSrc,
    B: '',
  });
  const [currentTime, setCurrentTime] = useState(0);
  const [focusedHotspotIdx, setFocusedHotspotIdx] = useState(0);

  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);

  // Preload outfit videos in background for instant Wardrobe switching
  useEffect(() => {
    node.outfits?.forEach((outfit) => {
      void assetPreloader.preloadVideoUrl(outfit.videoSrc, nodeId);
    });
  }, [node.outfits, nodeId]);

  // Swap into the standby video slot whenever desiredSrc changes -> zero black blink!
  useEffect(() => {
    const currentVisibleSrc = activeSlot === 'A' ? slotSrcs.A : slotSrcs.B;
    if (desiredSrc === currentVisibleSrc) return;

    const standbySlot = activeSlot === 'A' ? 'B' : 'A';
    setSlotSrcs((prev) => ({ ...prev, [standbySlot]: desiredSrc }));

    const standbyEl =
      standbySlot === 'A' ? videoARef.current : videoBRef.current;
    if (!standbyEl) {
      setActiveSlot(standbySlot);
      return;
    }

    let settled = false;
    const commitSwap = () => {
      if (settled) return;
      settled = true;
      standbyEl.currentTime = 0;
      void standbyEl.play().catch(() => {});
      setActiveSlot(standbySlot);
    };

    standbyEl.addEventListener('canplay', commitSwap, { once: true });
    standbyEl.load();
    const fallbackTimer = window.setTimeout(commitSwap, 260);

    return () => {
      window.clearTimeout(fallbackTimer);
      standbyEl.removeEventListener('canplay', commitSwap);
    };
  }, [desiredSrc, activeSlot, slotSrcs.A, slotSrcs.B]);

  // Keep both <video> slots' volume in sync with the audio settings
  useEffect(() => {
    for (const el of [videoARef.current, videoBRef.current]) {
      if (el) el.volume = Math.max(0, Math.min(1, videoVolume));
    }
  }, [videoVolume, slotSrcs.A, slotSrcs.B]);

  // Ensure active slot is playing (unless paused by the system menu / 3D inspector)
  useEffect(() => {
    const activeEl = activeSlot === 'A' ? videoARef.current : videoBRef.current;
    if (!activeEl) return;
    if (paused) {
      activeEl.pause();
      return;
    }
    void activeEl.play().catch(() => {});
  }, [activeSlot, nodeId, paused]);

  // Freeze the standby slot too while paused so a wardrobe swap cannot restart playback underneath
  useEffect(() => {
    if (!paused) return;
    const standbyEl = activeSlot === 'A' ? videoBRef.current : videoARef.current;
    standbyEl?.pause();
  }, [paused, activeSlot]);

  const handleTimeUpdate = useCallback(
    (slot: 'A' | 'B') => {
      if (slot !== activeSlot) return;
      const el = slot === 'A' ? videoARef.current : videoBRef.current;
      if (!el || !el.duration || Number.isNaN(el.duration)) return;
      setCurrentTime(el.currentTime);
      onProgress(el.currentTime / el.duration);
    },
    [activeSlot, onProgress]
  );

  // Filter hotspots by optional [startTime, endTime] window
  const visibleHotspots = useMemo(
    () =>
      node.hotspots.filter((hs) => {
        if (hs.startTime !== undefined && currentTime < hs.startTime) return false;
        if (hs.endTime !== undefined && currentTime > hs.endTime) return false;
        return true;
      }),
    [node.hotspots, currentTime]
  );

  // 当前阶梯：锁定 / 已完成 / 唯一主线高亮（仅在可见热点中选取，避免给尚未出现的热点预高亮）
  const hotspotLadder = useMemo(
    () => resolveHotspotLadder(visibleHotspots, inventory),
    [visibleHotspots, inventory]
  );

  // Gamepad API polling (A = button 0, B = button 1, D-Pad Up/Down = 12/13)
  useEffect(() => {
    let rafId = 0;
    let lastPress = 0;

    const pollGamepad = (now: number) => {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = pads[0];
      if (pad && now - lastPress > 220) {
        const up = pad.buttons[12]?.pressed || (pad.axes[1] ?? 0) < -0.6;
        const down = pad.buttons[13]?.pressed || (pad.axes[1] ?? 0) > 0.6;
        const confirm = pad.buttons[0]?.pressed;
        const back = pad.buttons[1]?.pressed;

        if (wardrobeOpen && onGamepadNav) {
          if (up) {
            lastPress = now;
            onGamepadNav('up');
          } else if (down) {
            lastPress = now;
            onGamepadNav('down');
          } else if (confirm) {
            lastPress = now;
            onGamepadNav('confirm');
          } else if (back) {
            lastPress = now;
            onGamepadNav('back');
          }
        } else if (!wardrobeOpen && visibleHotspots.length > 0) {
          if (up) {
            lastPress = now;
            setFocusedHotspotIdx(
              (idx) => (idx - 1 + visibleHotspots.length) % visibleHotspots.length
            );
          } else if (down) {
            lastPress = now;
            setFocusedHotspotIdx((idx) => (idx + 1) % visibleHotspots.length);
          } else if (confirm) {
            lastPress = now;
            const target = visibleHotspots[focusedHotspotIdx];
            if (target) onInteractHotspot(target.id);
          }
        }
      }
      rafId = requestAnimationFrame(pollGamepad);
    };

    rafId = requestAnimationFrame(pollGamepad);
    return () => cancelAnimationFrame(rafId);
  }, [
    wardrobeOpen,
    onGamepadNav,
    visibleHotspots,
    focusedHotspotIdx,
    onInteractHotspot,
  ]);

  const renderIcon = (hs: VideoHotspot) => {
    switch (hs.icon) {
      case 'question':
        return <HelpCircle size={17} />;
      case 'pin':
        return <MapPin size={17} />;
      case 'wardrobe':
        return <Shirt size={16} />;
      default:
        return <Eye size={16} />;
    }
  };

  return (
    <div className="df-ivideo-stage">
      {/* Aspect-locked 16:9 cinema viewport so spatial hotspots NEVER drift across phone/PC ratios */}
      <div className="df-ivideo-frame">
        <video
          ref={videoARef}
          src={slotSrcs.A || undefined}
          className={`df-ivideo-slot ${activeSlot === 'A' ? 'is-active' : ''}`}
          autoPlay
          muted={audioMuted || activeSlot !== 'A'}
          loop={node.loop ?? true}
          playsInline
          onTimeUpdate={() => handleTimeUpdate('A')}
        />
        <video
          ref={videoBRef}
          src={slotSrcs.B || undefined}
          className={`df-ivideo-slot ${activeSlot === 'B' ? 'is-active' : ''}`}
          autoPlay
          muted={audioMuted || activeSlot !== 'B'}
          loop={node.loop ?? true}
          playsInline
          onTimeUpdate={() => handleTimeUpdate('B')}
        />

        {/* Subtle AAA Film Vignette */}
        <div className="df-ivideo-vignette" />

        {/* 16:9-Locked Spatial Hotspots (`?` / `📍` / `👗` / `🔍`) */}
        {!wardrobeOpen && (
          <div className="df-spatial-layer">
            {visibleHotspots.map((hs, idx) => {
              const { isLocked, isCompleted, isActivePrimary } =
                hotspotLadder.get(hs.id) ?? {
                  isLocked: false,
                  isCompleted: false,
                  isActivePrimary: false,
                };
              const isFocused = idx === focusedHotspotIdx;

              return (
                <button
                  key={hs.id}
                  type="button"
                  style={{ left: `${hs.x}%`, top: `${hs.y}%` }}
                  className={`df-spatial-marker icon-${hs.icon ?? 'inspect'} ${
                    isLocked ? 'is-locked' : ''
                  } ${isCompleted ? 'is-collected' : ''} ${
                    isActivePrimary ? 'is-primary-active' : ''
                  } ${isFocused ? 'is-focused' : ''}`}
                  title={
                    isLocked
                      ? hs.lockedHint ?? '待查明线索'
                      : isActivePrimary
                      ? `主线 · ${hs.label}`
                      : undefined
                  }
                  aria-label={
                    isLocked
                      ? `${hs.label}（待查明线索）`
                      : isActivePrimary
                      ? `主线：${hs.label}`
                      : hs.label
                  }
                  onClick={() => onInteractHotspot(hs.id)}
                >
                  {isActivePrimary && (
                    <span className="df-spatial-halo" aria-hidden="true" />
                  )}
                  <span className="df-spatial-badge">
                    {isLocked ? <Lock size={14} /> : renderIcon(hs)}
                  </span>
                  <span className="df-spatial-label">{hs.label}</span>
                  {isLocked && (
                    <span className="df-spatial-hint" aria-hidden="true">
                      待查明线索
                    </span>
                  )}
                  {isActivePrimary && (
                    <span className="df-spatial-tag" aria-hidden="true">
                      主线
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
