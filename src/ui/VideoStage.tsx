import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FastForward,
  Film,
  Lock,
  Play,
  ScrollText,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  InventoryItem,
  VideoChoice,
  VideoNode,
} from '../core/types';
import { assetPreloader } from '../core/AssetPreloader';
import { resolveAssetUrl } from '../scene/gltfLoader';
import { captureVideoFrame } from './InteractiveVideoStage';

/** 字幕同步节流：约 20Hz 读取 `video.currentTime`（原生 `timeupdate` 仅 4Hz，字幕最多滞后 250ms） */
const SUBTITLE_SYNC_INTERVAL_MS = 50;
/** 进度通知阈值：跨过 60% 时通知 App 静默预加载下一分支（每个节点只通知一次） */
const PRELOAD_NOTIFY_THRESHOLD = 0.6;
/** 锁定抉择被点击后的提示停留时长（与 HUD toast 的 3.6s 一致） */
const LOCKED_NOTICE_MS = 3600;

/** 判定抉择门禁所需的玩家状态（与 `StoryEngine.chooseOption` 读取的字段一一对应） */
export interface ChoiceGateState {
  inventory: string[];
  /** 灯火：与引擎的 `sanity` 同源同步（`minSanity` 沿用旧字段名，实际比较的是灯火） */
  flame: number;
  truth: number;
  flags: Record<string, boolean | string>;
}

export interface ChoiceLockState {
  /** 门禁未满足：按钮置灰加锁，点击仍透传给 StoryEngine 触发通知但不跳转 */
  isLocked: boolean;
  /** 锁定原因：与 StoryEngine `requirementHint` 弹出的通知逐字一致（优先 `choice.lockedHint`） */
  hint: string | null;
  /** 带 `requiredTruth` 的隐藏抉择；解锁后以暗金微光边框 + 「隐藏抉择」徽章呈现 */
  isHidden: boolean;
}

/**
 * 抉择门禁（纯函数）：判定顺序与兜底文案同 `StoryEngine.requirementHint` 完全一致，
 * 保证面板上的锁态与引擎实际放行/拦截的结果永不分歧。
 */
export function resolveChoiceLock(
  choice: VideoChoice,
  gate: ChoiceGateState,
  getItemInfo?: (id: string) => InventoryItem | undefined
): ChoiceLockState {
  let hint: string | null = null;
  if (choice.requiredItem && !gate.inventory.includes(choice.requiredItem)) {
    hint = `需要 ${getItemInfo?.(choice.requiredItem)?.name ?? choice.requiredItem}`;
  } else if (choice.minSanity !== undefined && gate.flame < choice.minSanity) {
    hint = '灯火不足，无法继续。';
  } else if (
    choice.requiredTruth !== undefined &&
    gate.truth < choice.requiredTruth
  ) {
    hint = '真相碎片不足，请继续调查。';
  } else if (choice.requiredFlag && !gate.flags[choice.requiredFlag]) {
    hint = '尚未发现关键线索，请继续调查。';
  }

  return {
    isLocked: hint !== null,
    hint: hint === null ? null : choice.lockedHint ?? hint,
    isHidden: choice.requiredTruth !== undefined,
  };
}

interface VideoStageProps {
  nodeId: string;
  node: VideoNode;
  /** 灯火（0..100） */
  flame: number;
  /** 真相碎片 */
  truth: number;
  /** 剧情标志 */
  flags: Record<string, boolean | string>;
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
  /** `lastFrameDataUrl`：抉择面板下定格的本段最后一帧，供 App 做零黑屏尾帧衔接 */
  onSelectChoice: (choiceId: string, lastFrameDataUrl?: string | null) => void;
}

export const VideoStage: React.FC<VideoStageProps> = ({
  nodeId,
  node,
  flame,
  truth,
  flags,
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
  /** 模拟胶片占位进度（真实视频播放期间不更新，避免无意义的整组件重渲染） */
  const [progress, setProgress] = useState(0);
  /** 当前命中的字幕下标（-1 = 无字幕）；仅在命中下标变化时 setState */
  const [activeCueIndex, setActiveCueIndex] = useState(-1);
  const [showChoices, setShowChoices] = useState(false);
  const [needsManualPlay, setNeedsManualPlay] = useState(false);
  /** 锁定抉择被点击后的就地提示（过场阶段 HUD 整体隐藏，引擎写入的通知无人承载） */
  const [lockedNotice, setLockedNotice] = useState<string | null>(null);

  const firstFrameReportedRef = useRef(false);
  /** 自动起播每个节点实例只执行一次 */
  const hasStartedRef = useRef(false);
  /** `onEnded` / 跳过按钮在同一视频实例内最多触发一次 */
  const hasFinishedRef = useRef(false);
  /** 视频定格在抉择面板下时的尾帧；抉择切出时交给 App 做零黑屏衔接 */
  const finishedFrameRef = useRef<string | null>(null);
  /** 上一次生效的 `paused`：只有真正的「暂停 → 恢复」跳变才允许续播 */
  const wasPausedRef = useRef(paused);
  /** 供自动起播副作用读取的 `paused` 快照（不进入依赖，避免起播副作用重跑） */
  const pausedRef = useRef(paused);
  const activeCueIndexRef = useRef(-1);
  const progressNotifiedRef = useRef(false);
  const syncRafRef = useRef(0);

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

  // 节点切换时复位全部状态与一次性锁（App 以 key={stageKey} 整体重挂载，此处为兜底）。
  // 以 nodeId 判重：StrictMode 开发态的二次挂载不得把一次性锁清零（否则起播会跑两遍）。
  const initializedNodeRef = useRef(nodeId);
  useEffect(() => {
    if (initializedNodeRef.current === nodeId) return;
    initializedNodeRef.current = nodeId;
    setVideoError(false);
    setProgress(0);
    setActiveCueIndex(-1);
    setShowChoices(false);
    setNeedsManualPlay(false);
    setLockedNotice(null);
    firstFrameReportedRef.current = false;
    hasStartedRef.current = false;
    hasFinishedRef.current = false;
    finishedFrameRef.current = null;
    activeCueIndexRef.current = -1;
    progressNotifiedRef.current = false;
  }, [nodeId]);

  const stopSubtitleSync = useCallback(() => {
    if (!syncRafRef.current) return;
    cancelAnimationFrame(syncRafRef.current);
    syncRafRef.current = 0;
  }, []);

  /**
   * 读取播放头并只在「字幕下标变化」或「首次跨过 60%」时才产生副作用：
   * 字幕贴合语音帧率，同时避免每秒多次整组件重渲染。
   */
  const syncPlayback = useCallback(
    (video: HTMLVideoElement) => {
      const time = video.currentTime;
      const cues = node.subtitles;
      let cueIndex = -1;
      if (cues) {
        for (let i = 0; i < cues.length; i += 1) {
          if (time >= cues[i].start && time <= cues[i].end) {
            cueIndex = i;
            break;
          }
        }
      }
      if (cueIndex !== activeCueIndexRef.current) {
        activeCueIndexRef.current = cueIndex;
        setActiveCueIndex(cueIndex);
      }

      const duration = video.duration;
      if (
        !progressNotifiedRef.current &&
        Number.isFinite(duration) &&
        duration > 0 &&
        time / duration >= PRELOAD_NOTIFY_THRESHOLD
      ) {
        progressNotifiedRef.current = true;
        onProgress(time / duration);
      }
    },
    [node.subtitles, onProgress]
  );

  /** 播放期间以约 20Hz 轮询播放头；暂停 / 播完 / 卸载时自动停止 */
  const startSubtitleSync = useCallback(() => {
    if (syncRafRef.current) return;
    let lastSample = -Infinity;
    const tick = (now: number) => {
      const video = videoRef.current;
      if (!video || video.paused || video.ended) {
        syncRafRef.current = 0;
        return;
      }
      if (now - lastSample >= SUBTITLE_SYNC_INTERVAL_MS) {
        lastSample = now;
        syncPlayback(video);
      }
      syncRafRef.current = requestAnimationFrame(tick);
    };
    syncRafRef.current = requestAnimationFrame(tick);
  }, [syncPlayback]);

  useEffect(() => stopSubtitleSync, [stopSubtitleSync]);

  useEffect(() => {
    if (!lockedNotice) return;
    const timer = window.setTimeout(() => setLockedNotice(null), LOCKED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [lockedNotice]);

  /** 抉择门禁快照：仅在 inventory / 灯火 / 真相 / flags 变化时重算 */
  const choiceGate = useMemo<ChoiceGateState>(
    () => ({ inventory, flame, truth, flags }),
    [inventory, flame, truth, flags]
  );

  /**
   * 抉择点击入口：锁定选项也照常透传给 StoryEngine（`chooseOption` 触发通知但不跳转），
   * 同时在抉择面板上就地提示锁定原因。
   */
  const handleChoiceClick = useCallback(
    (choiceId: string, lock: ChoiceLockState) => {
      if (lock.isLocked) setLockedNotice(lock.hint);
      onSelectChoice(choiceId, finishedFrameRef.current);
    },
    [onSelectChoice]
  );

  const handleFinish = useCallback(() => {
    if (hasFinishedRef.current) return;
    hasFinishedRef.current = true;
    stopSubtitleSync();
    const video = videoRef.current;
    const frame = captureVideoFrame(video);
    finishedFrameRef.current = frame;
    if (node.choices && node.choices.length > 0) {
      // 定格在最后一帧：抉择面板出现后不再继续播，抉择切出时的衔接帧与面板下的画面完全一致
      video?.pause();
      setShowChoices(true);
      return;
    }
    onEnded(frame);
  }, [node.choices, onEnded, stopSubtitleSync]);

  /**
   * 请求播放；只有当 play() 被拒且视频确实仍停在「非菜单暂停、未播完」的暂停态时才弹出「手动播放闸门」。
   * （StrictMode 开发态会「挂载 → 清理 → 再挂载」，若清理里 pause() 打断首个 play()，
   *   闸门不得因此遮暗每一段过场。）
   */
  const requestPlay = useCallback((video: HTMLVideoElement) => {
    const playPromise = video.play();
    playPromise?.catch(() => {
      window.setTimeout(() => {
        if (
          videoRef.current === video &&
          video.paused &&
          !video.ended &&
          !hasFinishedRef.current &&
          !pausedRef.current
        ) {
          setNeedsManualPlay(true);
        }
      }, 0);
    });
  }, []);

  // 自动起播：每个节点实例只跑一次，绝不在播放中途重设 currentTime 或重复 play()
  useEffect(() => {
    if (videoError || hasStartedRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    hasStartedRef.current = true;
    // 挂载时系统菜单已打开：保持暂停，交给「暂停 → 恢复」逻辑起播
    if (pausedRef.current) return;
    video.currentTime = 0;
    requestPlay(video);
    return () => {
      // 元素真正移出文档后再暂停：StrictMode 开发态的「假卸载」不会打断起播；
      // 真实卸载时浏览器也会自行暂停，这里只是显式兜底。
      window.setTimeout(() => {
        if (!video.isConnected) video.pause();
      }, 0);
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

  // 系统菜单打开期间暂停；只有 `paused` 真正从 true 变为 false 且视频尚未播完时才续播
  useEffect(() => {
    const wasPaused = wasPausedRef.current;
    wasPausedRef.current = paused;
    pausedRef.current = paused;

    const video = videoRef.current;
    if (!video || videoError) return;
    if (paused) {
      video.pause();
      return;
    }
    if (!wasPaused) return;
    if (video.ended || showChoices || hasFinishedRef.current) return;
    requestPlay(video);
  }, [paused, videoError, showChoices, requestPlay]);

  // Simulated cinema reel fallback when `.mp4` hasn't been placed in `public/videos/` yet
  useEffect(() => {
    if (!videoError || showChoices) return;

    const totalMs = 5500;
    const start = performance.now();
    let rafId = 0;
    let lastCommit = -Infinity;
    let notified = false;

    const tick = (now: number) => {
      const p = Math.min((now - start) / totalMs, 1);
      // 进度条按 10Hz 提交即可（原先每帧 setState）
      if (now - lastCommit >= 100 || p >= 1) {
        lastCommit = now;
        setProgress(p);
      }
      if (!notified && p >= PRELOAD_NOTIFY_THRESHOLD) {
        notified = true;
        onProgress(p);
      }
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      } else if (node.choices && node.choices.length > 0) {
        setShowChoices(true);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [videoError, showChoices, node.choices, onProgress]);

  // 原生 timeupdate（4Hz）仅作兜底：rAF 被节流或后台标签页时字幕仍能跟上
  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (video) syncPlayback(video);
  }, [syncPlayback]);

  const handlePlaying = useCallback(() => {
    reportFirstFrame();
    setNeedsManualPlay(false);
    startSubtitleSync();
  }, [reportFirstFrame, startSubtitleSync]);

  const activeSubtitle =
    activeCueIndex >= 0 ? node.subtitles?.[activeCueIndex] : undefined;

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
          onPlaying={handlePlaying}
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
              const video = videoRef.current;
              if (!video) return;
              setNeedsManualPlay(false);
              requestPlay(video);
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
                const lock = resolveChoiceLock(choice, choiceGate, getItemInfo);
                const isHiddenUnlocked = lock.isHidden && !lock.isLocked;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    data-choice-id={choice.id}
                    aria-disabled={lock.isLocked}
                    className={`df-choice-btn ${
                      lock.isLocked ? 'is-locked' : ''
                    } ${isHiddenUnlocked ? 'is-hidden-choice' : ''}`}
                    onClick={() => handleChoiceClick(choice.id, lock)}
                  >
                    <span className="df-choice-main">
                      <span className="df-choice-text">{choice.label}</span>
                      {isHiddenUnlocked && (
                        <span className="df-choice-hidden-tag">
                          <Sparkles size={11} />
                          隐藏抉择
                        </span>
                      )}
                    </span>
                    {lock.isLocked && (
                      <span className="df-choice-req">
                        <Lock size={12} />
                        <span>{lock.hint}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          {lockedNotice && (
            <div className="df-toast df-choice-toast" role="status">
              <Lock size={14} />
              <span>{lockedNotice}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
