import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, HelpCircle, Lock, MapPin, Shirt } from 'lucide-react';
import type { InteractiveVideoNode, VideoHotspot } from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { playSfx } from '../scene/ambientAudio';
import { resolveAssetUrl } from '../scene/gltfLoader';

/** 热点动势推镜时长（ms），与 `index.css` 中 `.df-ivideo-frame` 的过渡时长一致 */
const HOTSPOT_ZOOM_MS = 350;
/** 推镜终点缩放：App 的尾帧衔接层从同一缩放与原点接续叠化，避免切镜瞬间回弹 */
export const HOTSPOT_ZOOM_SCALE = 1.15;
/** 推镜结束后等待 React 提交节点切换的拍数；若未切走（目标无效）则复位推镜 */
const ZOOM_SETTLE_MS = 80;

/** 尾帧衔接帧的最大宽度：1080p → 960×540 */
const BRIDGE_FRAME_MAX_WIDTH = 960;
/** 尾帧衔接帧的 JPEG 质量（叠化层上屏 ≤ 1s，无需全高清） */
const BRIDGE_FRAME_JPEG_QUALITY = 0.72;

/**
 * 抓取 `<video>` 当前画面为 JPEG dataURL（零黑屏尾帧衔接用）。
 *
 * 性能：直接对 1920×1080 全高清画面同步 `toDataURL('image/jpeg', 0.92)` 会卡主线程 50~120ms，
 * 正好砸在切镜瞬间。这里按比例降采样到最大宽度 960px + JPEG 0.72，编码耗时压到几毫秒；
 * 衔接帧只在叠化层上停留不到 1 秒，轻微的画质损失不可见。
 */
export function captureVideoFrame(video: HTMLVideoElement | null): string | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  try {
    const ratio = Math.min(1, BRIDGE_FRAME_MAX_WIDTH / video.videoWidth);
    const width = Math.max(1, Math.round(video.videoWidth * ratio));
    const height = Math.max(1, Math.round(video.videoHeight * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', BRIDGE_FRAME_JPEG_QUALITY);
  } catch {
    return null;
  }
}

/** 推进热点推镜结束时交给 App 的尾帧衔接信息 */
export interface HotspotBridge {
  /** 推镜结束瞬间抓取的当前帧（dataURL）；抓取失败为 `null` */
  frame: string | null;
  /** 推镜原点（热点在 16:9 画框内的百分比） */
  originX: number;
  originY: number;
}

/** 判定热点门禁所需的玩家状态（与 `StoryEngine.interactVideoHotspot` 读取的字段一一对应） */
export interface HotspotGateState {
  inventory: string[];
  truth: number;
  flags: Record<string, boolean | string>;
  triggeredHotspots: string[];
}

interface HotspotLadderState {
  /** `requiredItem` / `requiredTruth` / `requiredFlag` 任一不满足：锁定态，不参与主线高亮，点击仍透传给 StoryEngine 弹出 `lockedHint` */
  isLocked: boolean;
  /** `once` 热点已触发过，或 `grantItem` 已持有：已完成（「已查明」态），不再抢主线高亮 */
  isCompleted: boolean;
  /** 当前场景唯一的「下一步主线」：isPrimary 且未锁定、未完成的 hotspots 中按配置顺序的第一顺位 */
  isActivePrimary: boolean;
}

/**
 * 热点门禁（纯函数）：与 `StoryEngine.requirementHint` 的判定顺序和条件完全一致，
 * 保证 UI 的锁态与引擎实际放行/拦截的结果永不分歧。
 */
export function isHotspotLocked(
  hs: VideoHotspot,
  gate: HotspotGateState
): boolean {
  return Boolean(
    (hs.requiredItem && !gate.inventory.includes(hs.requiredItem)) ||
      (hs.requiredTruth !== undefined && gate.truth < hs.requiredTruth) ||
      (hs.requiredFlag && !gate.flags[hs.requiredFlag])
  );
}

/**
 * 主线阶梯状态机（纯函数）：
 * 1. requiredItem / requiredTruth / requiredFlag 任一不满足 → 锁定态（半透明暗灰 + 锁图标 + 「待查明线索」），绝不抢主线高亮；
 * 2. once 热点已触发过，或 grantItem 已持有 → 已完成（低调「已查明」态），不再抢主线高亮，但仍可点击复看 3D 检视 / 重读 OS；
 * 3. 其余 isPrimary 热点中的第一顺位 → 唯一主线呼吸高亮（古铜金光环 + 「主线」微标签）。
 */
export function resolveHotspotLadder(
  hotspots: VideoHotspot[],
  gate: HotspotGateState
): Map<string, HotspotLadderState> {
  const states = new Map<string, HotspotLadderState>();
  let activePrimaryId: string | null = null;

  for (const hs of hotspots) {
    const isLocked = isHotspotLocked(hs, gate);
    const isCompleted = Boolean(
      (hs.once && gate.triggeredHotspots.includes(hs.id)) ||
        (hs.grantItem && gate.inventory.includes(hs.grantItem))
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
  /** 真相碎片：用于 `requiredTruth` 热点门禁 */
  truth: number;
  /** 剧情标志：用于 `requiredFlag` 热点门禁 */
  flags: Record<string, boolean | string>;
  /** 已触发过的热点 ID：用于 `once` 热点的「已查明」判定 */
  triggeredHotspots: string[];
  wardrobeOpen: boolean;
  audioMuted: boolean;
  /** 影片音量（0..1），实时作用于两个 <video> 槽位 */
  videoVolume?: number;
  /** 系统菜单 / 3D 检视打开期间暂停互动循环视频 */
  paused?: boolean;
  /** 新节点首帧解码就绪（`loadeddata` / `playing`）：App 据此揭开尾帧衔接层 */
  onFirstFrameReady?: () => void;
  onProgress: (progress01: number) => void;
  /** `bridge` 仅在「推进热点推镜」结束时附带：把最后一帧交给 App 做零黑屏衔接 */
  onInteractHotspot: (hotspotId: string, bridge?: HotspotBridge) => void;
  onGamepadNav?: (action: 'up' | 'down' | 'confirm' | 'back') => void;
}

/**
 * Route B Double-Buffered A/B Zero-Blink Interactive Video Stage.
 * - Uses two ping-pong <video> slots so outfit switches and scene loops transition with 0ms black flash.
 * - Locks spatial hotspots (`?` / `📍` / `👗` / `🔍`) strictly to the rendered 16:9 video box across mobile & PC.
 * - Clicking an unlocked hotspot that carries `nextNode` performs a 0.35s kinetic zoom-in toward the
 *   hotspot (with `hotspot_zoom` SFX), grabs the last frame, then hands over to the next node.
 * - Polls standard Gamepad API (`A`/`B`/`D-Pad`) for console-like control.
 */
export const InteractiveVideoStage: React.FC<InteractiveVideoStageProps> = ({
  nodeId,
  node,
  activeOutfitId,
  inventory,
  truth,
  flags,
  triggeredHotspots,
  wardrobeOpen,
  audioMuted,
  videoVolume = 1,
  paused = false,
  onFirstFrameReady,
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

  // 热点动势推镜：以热点为 transform-origin 把 16:9 画框推到 HOTSPOT_ZOOM_SCALE
  const [zoomOrigin, setZoomOrigin] = useState<{ x: number; y: number } | null>(
    null
  );
  const zoomOriginRef = useRef<{ x: number; y: number } | null>(null);
  const zoomTimerRef = useRef(0);
  const mountedRef = useRef(true);
  const firstFrameReportedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      window.clearTimeout(zoomTimerRef.current);
    };
  }, []);

  // 每个节点只上报一次首帧就绪（loadeddata 与 playing 谁先到谁触发）
  const reportFirstFrame = useCallback(() => {
    if (firstFrameReportedRef.current) return;
    firstFrameReportedRef.current = true;
    onFirstFrameReady?.();
  }, [onFirstFrameReady]);

  /** 抓取当前活跃槽位的画面，作为尾帧衔接帧交给 App */
  const captureActiveFrame = useCallback((): string | null => {
    return captureVideoFrame(
      activeSlot === 'A' ? videoARef.current : videoBRef.current
    );
  }, [activeSlot]);

  /**
   * 热点点击入口：
   * - 带 `nextNode` 且未锁定 → 播放 `hotspot_zoom` 音效 + 0.35s 推镜，结束瞬间抓帧并切入目标节点；
   * - 其余热点（检视 / 行装 / 锁定提示）→ 立即透传给 StoryEngine。
   */
  const triggerHotspot = useCallback(
    (hs: VideoHotspot, isLocked: boolean) => {
      if (zoomOriginRef.current) return; // 推镜进行中，忽略重复触发
      if (!hs.nextNode || hs.inspectItem || isLocked) {
        onInteractHotspot(hs.id);
        return;
      }

      const origin = { x: hs.x, y: hs.y };
      zoomOriginRef.current = origin;
      setZoomOrigin(origin);
      playSfx('hotspot_zoom');

      window.clearTimeout(zoomTimerRef.current);
      zoomTimerRef.current = window.setTimeout(() => {
        const frame = captureActiveFrame();
        onInteractHotspot(hs.id, {
          frame,
          originX: origin.x,
          originY: origin.y,
        });
        // 目标节点无效等原因导致未切走时，下一拍复位推镜
        window.setTimeout(() => {
          if (!mountedRef.current) return;
          zoomOriginRef.current = null;
          setZoomOrigin(null);
        }, ZOOM_SETTLE_MS);
      }, HOTSPOT_ZOOM_MS);
    },
    [captureActiveFrame, onInteractHotspot]
  );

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
    () =>
      resolveHotspotLadder(visibleHotspots, {
        inventory,
        truth,
        flags,
        triggeredHotspots,
      }),
    [visibleHotspots, inventory, truth, flags, triggeredHotspots]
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
            if (target) {
              triggerHotspot(
                target,
                Boolean(hotspotLadder.get(target.id)?.isLocked)
              );
            }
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
    triggerHotspot,
    hotspotLadder,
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
      <div
        className={`df-ivideo-frame ${zoomOrigin ? 'is-zoom-push' : ''}`}
        style={
          zoomOrigin
            ? { transformOrigin: `${zoomOrigin.x}% ${zoomOrigin.y}%` }
            : undefined
        }
      >
        <video
          ref={videoARef}
          src={slotSrcs.A || undefined}
          className={`df-ivideo-slot ${activeSlot === 'A' ? 'is-active' : ''}`}
          autoPlay
          muted={audioMuted || activeSlot !== 'A'}
          loop={node.loop ?? true}
          playsInline
          onTimeUpdate={() => handleTimeUpdate('A')}
          onLoadedData={reportFirstFrame}
          onPlaying={reportFirstFrame}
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
                  data-hotspot-id={hs.id}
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
                      : isCompleted
                      ? `已查明 · ${hs.label}（可复看）`
                      : undefined
                  }
                  aria-label={
                    isLocked
                      ? `${hs.label}（待查明线索）`
                      : isActivePrimary
                      ? `主线：${hs.label}`
                      : isCompleted
                      ? `${hs.label}（已查明）`
                      : hs.label
                  }
                  onClick={() => triggerHotspot(hs, isLocked)}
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
                  {!isLocked && isCompleted && (
                    <span
                      className="df-spatial-hint is-done"
                      aria-hidden="true"
                    >
                      已查明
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
