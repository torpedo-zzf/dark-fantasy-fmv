import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FastForward,
  Film,
  Lock,
  Play,
  ScrollText,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { InventoryItem, VideoNode } from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { resolveAssetUrl } from '../scene/gltfLoader';

interface VideoStageProps {
  nodeId: string;
  node: VideoNode;
  sanity: number;
  inventory: string[];
  audioMuted?: boolean;
  /** 影片音量（0..1），实时作用于 <video> 元素的 volume */
  videoVolume?: number;
  /** 系统菜单打开期间暂停播片 */
  paused?: boolean;
  onToggleAudio?: () => void;
  onOpenMenu?: () => void;
  getItemInfo?: (id: string) => InventoryItem | undefined;
  /** 新节点首帧解码就绪（`loadeddata` / `playing`）：App 据此揭开尾帧衔接层 */
  onFirstFrameReady?: () => void;
  onProgress: (progress01: number) => void;
  onEnded: (lastFrameDataUrl?: string | null) => void;
  onSelectChoice: (choiceId: string) => void;
}

export const VideoStage: React.FC<VideoStageProps> = ({
  nodeId,
  node,
  sanity,
  inventory,
  audioMuted = false,
  videoVolume = 1,
  paused = false,
  onToggleAudio,
  onOpenMenu,
  getItemInfo,
  onFirstFrameReady,
  onProgress,
  onEnded,
  onSelectChoice,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoError, setVideoError] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [showChoices, setShowChoices] = useState(false);
  const [needsManualPlay, setNeedsManualPlay] = useState(false);
  const firstFrameReportedRef = useRef(false);

  // 每个节点只上报一次首帧就绪（loadeddata 与 playing 谁先到谁触发）
  const reportFirstFrame = useCallback(() => {
    if (firstFrameReportedRef.current) return;
    firstFrameReportedRef.current = true;
    onFirstFrameReady?.();
  }, [onFirstFrameReady]);

  // Lock the resolved source per nodeId so late-arriving preloader blob URLs never restart playback mid-video
  const resolvedSrc = useMemo(
    () => resolveAssetUrl(assetPreloader.getPreloadedVideoUrl(node.videoSrc)),
    [nodeId, node.videoSrc]
  );

  // Reset state whenever node changes
  useEffect(() => {
    setVideoError(false);
    setProgress(0);
    setCurrentTime(0);
    setShowChoices(false);
    setNeedsManualPlay(false);
  }, [nodeId]);

  const captureCurrentFrame = useCallback((): string | null => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.92);
    } catch {
      return null;
    }
  }, []);

  const handleFinish = useCallback(() => {
    if (node.choices && node.choices.length > 0) {
      setShowChoices(true);
      return;
    }
    const frame = captureCurrentFrame();
    onEnded(frame);
  }, [captureCurrentFrame, node.choices, onEnded]);

  /**
   * 请求播放；只有当 play() 被拒且视频确实仍停在暂停态时才弹出「手动播放闸门」。
   * （StrictMode 开发态会「挂载 → 清理 pause() → 再挂载」，首个 play() 会因 pause() 被拒，
   *   但随后的 play() 已成功——若直接弹闸门，会在开发模式下遮暗每一段过场。）
   */
  const requestPlay = useCallback((video: HTMLVideoElement) => {
    const playPromise = video.play();
    playPromise?.catch(() => {
      window.setTimeout(() => {
        if (videoRef.current === video && video.paused && !video.ended) {
          setNeedsManualPlay(true);
        }
      }, 0);
    });
  }, []);

  // Autoplay attempt for real video (runs once per node mount)
  useEffect(() => {
    if (videoError) return;
    const video = videoRef.current;
    if (!video) return;

    video.currentTime = 0;
    requestPlay(video);
    return () => {
      video.pause();
    };
  }, [nodeId, resolvedSrc, videoError, requestPlay]);

  // Keep <video> volume / mute in sync with the audio settings (also covers browsers that ignore
  // the muted attribute when it only changes after the element has started playing)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = Math.max(0, Math.min(1, videoVolume));
    video.muted = audioMuted;
  }, [audioMuted, videoVolume, resolvedSrc, videoError]);

  // Pause while the system menu is open, resume afterwards
  useEffect(() => {
    const video = videoRef.current;
    if (!video || videoError || showChoices) return;
    if (paused) {
      video.pause();
      return;
    }
    if (video.paused) {
      requestPlay(video);
    }
  }, [paused, videoError, showChoices, resolvedSrc, requestPlay]);

  // Simulated cinema reel fallback when `.mp4` hasn't been placed in `public/videos/` yet
  useEffect(() => {
    if (!videoError || showChoices) return;

    const totalMs = 5500;
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const p = Math.min((now - start) / totalMs, 1);
      setProgress(p);
      onProgress(p);
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      } else if (node.choices && node.choices.length > 0) {
        setShowChoices(true);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [videoError, showChoices, node.choices, onProgress]);

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !video.duration || Number.isNaN(video.duration)) return;
    setCurrentTime(video.currentTime);
    const p = video.currentTime / video.duration;
    setProgress(p);
    onProgress(p);
  };

  const activeSubtitle = node.subtitles?.find(
    (cue) => currentTime >= cue.start && currentTime <= cue.end
  );

  const parsedSubtitle = (() => {
    if (!activeSubtitle) return null;
    const sepIdx = activeSubtitle.text.indexOf('：');
    if (sepIdx > 0 && sepIdx <= 10) {
      return {
        speaker: activeSubtitle.text.slice(0, sepIdx + 1),
        body: activeSubtitle.text.slice(sepIdx + 1),
      };
    }
    return { speaker: '', body: activeSubtitle.text };
  })();

  return (
    <div className="df-video-stage">
      {!videoError ? (
        <video
          key={nodeId}
          ref={videoRef}
          src={resolvedSrc}
          className="df-video-element"
          muted={audioMuted}
          playsInline
          crossOrigin="anonymous"
          onTimeUpdate={handleTimeUpdate}
          onEnded={handleFinish}
          onLoadedData={reportFirstFrame}
          onPlaying={reportFirstFrame}
          onError={() => setVideoError(true)}
        />
      ) : (
        <div className="df-video-placeholder">
          <div className="df-placeholder-mist" />
          <div className="df-placeholder-card">
            <div className="df-placeholder-badge">
              <Film size={15} />
              <span>CINEMATIC REEL PLACEHOLDER</span>
            </div>
            <h2 className="df-placeholder-title">{node.title}</h2>
            {node.subtitle && (
              <p className="df-placeholder-subtitle">{node.subtitle}</p>
            )}
            <p className="df-placeholder-path">
              待放入预渲染视频：<code>public{node.videoSrc}</code>
            </p>
            <div className="df-progress-track">
              <div
                className="df-progress-fill"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
            <div className="df-placeholder-meta">
              <span>
                {progress >= 0.6
                  ? '✦ 已触发 60% 后台静默预加载'
                  : '正在模拟播片进度...'}
              </span>
              <span>{Math.round(progress * 100)}%</span>
            </div>
            {!showChoices && (
              <button
                type="button"
                className="df-brass-btn"
                onClick={handleFinish}
              >
                <FastForward size={15} />
                <span>
                  {node.choices && node.choices.length > 0
                    ? '进入命运抉择'
                    : '触发 GLSL 尾帧溶解 → 进入下一幕'}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Manual play fallback if browser blocks autoplay with audio */}
      {!videoError && needsManualPlay && (
        <div className="df-autoplay-gate">
          <button
            type="button"
            className="df-brass-btn"
            onClick={() => {
              videoRef.current?.play();
              setNeedsManualPlay(false);
            }}
          >
            <Play size={16} />
            <span>开启有声影游播片</span>
          </button>
        </div>
      )}

      {/* Pure Cinema Letterbox + Timed Subtitles + Discreet Skip when real video is playing */}
      {!videoError && !showChoices && (
        <>
          <div className="df-cinema-letterbox-top" aria-hidden="true" />
          <div className="df-cinema-letterbox-bottom" aria-hidden="true" />

          <div className="df-cinema-topbar">
            <div className="df-video-caption">
              <span className="df-kicker">CINEMATIC CUTSCENE</span>
              <strong>{node.title}</strong>
            </div>
            <div className="df-cinema-actions">
              {onToggleAudio && (
                <button
                  type="button"
                  className="df-ghost-btn"
                  onClick={onToggleAudio}
                  title={audioMuted ? '取消静音' : '静音'}
                >
                  {audioMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </button>
              )}
              {onOpenMenu && (
                <button
                  type="button"
                  className="df-ghost-btn"
                  onClick={onOpenMenu}
                  title="圣堂卷宗 / 系统菜单 (Esc)"
                >
                  <ScrollText size={14} />
                  <span>卷宗</span>
                </button>
              )}
              <button
                type="button"
                className="df-ghost-btn"
                onClick={handleFinish}
              >
                <FastForward size={14} />
                <span>跳过</span>
              </button>
            </div>
          </div>

          {parsedSubtitle && activeSubtitle && (
            <div
              key={`${nodeId}-${activeSubtitle.start}`}
              className="df-cinema-subtitle"
              role="status"
            >
              {parsedSubtitle.speaker && (
                <span className="df-sub-speaker">{parsedSubtitle.speaker}</span>
              )}
              <span className="df-sub-body">{parsedSubtitle.body}</span>
            </div>
          )}
        </>
      )}

      {/* Branching Choices Overlay */}
      {showChoices && node.choices && node.choices.length > 0 && (
        <div className="df-choices-overlay">
          <div className="df-choices-panel">
            <span className="df-kicker">FATE BRANCH · 命运抉择</span>
            <h3>{node.title}</h3>
            <div className="df-choices-list">
              {node.choices.map((choice) => {
                const missingItem = Boolean(
                  choice.requiredItem && !inventory.includes(choice.requiredItem)
                );
                const lowSanity = Boolean(
                  choice.minSanity !== undefined && sanity < choice.minSanity
                );
                const disabled = missingItem || lowSanity;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    disabled={disabled}
                    className={`df-choice-btn ${disabled ? 'is-disabled' : ''}`}
                    onClick={() => onSelectChoice(choice.id)}
                  >
                    <span className="df-choice-text">{choice.label}</span>
                    {missingItem && (
                      <span className="df-choice-req">
                        <Lock size={12} /> 需圣物:{' '}
                        {getItemInfo?.(choice.requiredItem!)?.name ??
                          choice.requiredItem}
                      </span>
                    )}
                    {lowSanity && (
                      <span className="df-choice-req">
                        <Lock size={12} /> 需理智 ≥ {choice.minSanity}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
