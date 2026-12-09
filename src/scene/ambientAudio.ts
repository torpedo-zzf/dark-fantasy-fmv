import type { BgmTrackId } from '../core/types';
import { resolveAssetUrl } from './gltfLoader';

/** 探索 / 互动场景下的配乐基准音量（再乘以玩家设置的 `bgmVolume` 倍率） */
const SCORE_BASE_VOLUME = 0.36;
/** MP3 不可用时程序化圣堂低鸣的基准增益（同样乘以 `bgmVolume` 倍率） */
const DRONE_BASE_GAIN = 0.16;
/** 过场（`phase === 'video'`）期间的氛围铺底比例：过场已不再硬烧 BGM，只需闪避而非静音 */
const CUTSCENE_BED_RATIO = 0.42;
/** 情绪轨切换时双通道交叉淡入淡出时长 */
const CROSSFADE_MS = 1600;
/** 情绪轨 MP3 加载失败时的统一回退配乐 */
const FALLBACK_BGM_SRC = '/audio/sanctuary_score.mp3';

/** 三条分情绪 BGM（缺失 / 加载失败时回退到 `sanctuary_score.mp3`） */
const BGM_SOURCES: Record<BgmTrackId, string> = {
  explore: '/audio/bgm_explore.mp3',
  confrontation: '/audio/bgm_confrontation.mp3',
  abyss: '/audio/bgm_abyss.mp3',
};

export type SfxKind = 'transition' | 'hotspot_zoom' | 'relic_open';

/** 专属暗黑奇幻音效（声桥 / 推镜 / 圣物检视） */
const SFX_SOURCES: Record<SfxKind, string> = {
  transition: '/audio/sfx/transition_bell_whoosh.mp3',
  hotspot_zoom: '/audio/sfx/hotspot_zoom_chime.mp3',
  relic_open: '/audio/sfx/relic_inspect_open.mp3',
};

/** 各类音效的基准音量（再乘以玩家设置的 `videoVolume` 倍率），整体克制、不抢对白 */
const SFX_BASE_VOLUME: Record<SfxKind, number> = {
  transition: 0.45,
  hotspot_zoom: 0.5,
  relic_open: 0.55,
};

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

const easeInOut = (t: number): number =>
  t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

interface Tween {
  rafId: number;
  from: number;
  to: number;
  start: number;
  duration: number;
}

/** 通用 rAF 数值补间：把 `apply` 从 `from` 平滑推到 `to`，返回的句柄可被下一次调用打断 */
function startTween(
  prev: Tween | null,
  from: number,
  to: number,
  durationMs: number,
  apply: (value: number) => void
): Tween | null {
  if (prev?.rafId) cancelAnimationFrame(prev.rafId);
  if (durationMs <= 0 || Math.abs(from - to) < 0.004) {
    apply(to);
    return null;
  }
  const tween: Tween = {
    rafId: 0,
    from,
    to,
    start: performance.now(),
    duration: durationMs,
  };
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - tween.start) / tween.duration));
    apply(tween.from + (tween.to - tween.from) * easeInOut(t));
    tween.rafId = t < 1 ? requestAnimationFrame(step) : 0;
  };
  tween.rafId = requestAnimationFrame(step);
  return tween;
}

/** `idle` = 已淡出并暂停，可随时被新轨道复用；`loading` = 已装载但尚未起播；`playing` = 正在发声 */
type SlotPhase = 'idle' | 'loading' | 'playing';

interface BgmSlot {
  el: HTMLAudioElement;
  /** 当前装载的逻辑路径（主轨或回退轨），用于判定「可闻内容是否相同」 */
  src: string;
  track: BgmTrackId;
  phase: SlotPhase;
  /** 交叉淡入淡出位置 0..1 */
  mix: number;
  mixTween: Tween | null;
  /** 每次重新装载递增，用于丢弃过期的 `playing` / `error` 事件 */
  generation: number;
  detachError: (() => void) | null;
}

/**
 * Unified Dark Fantasy Audio Engine:
 * - **Cross-node never-interrupt multi-track BGM**: three mood tracks (`explore` / `confrontation` /
 *   `abyss`) on two ping-pong `<audio>` slots. `setTrack()` with the track that is already sounding
 *   is a strict no-op (no seek, no restart); a real track change crossfades over 1.6s, and the
 *   outgoing track only starts fading once the incoming one is actually playing.
 * - **Cutscene auto-ducking (no more muting)**: cutscenes no longer carry baked-in BGM, so
 *   `phase === 'video'` ducks the score to a 42% atmosphere bed instead of 0.
 * - **SFX sound bridges**: `playSfx()` plays restrained transition / hotspot-zoom / relic-open
 *   one-shots governed by the global mute + video volume, failing silently when a file is missing.
 * - Gracefully falls back to `sanctuary_score.mp3`, then to a procedural cathedral drone.
 */
class SanctuaryAmbientAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private slots: [BgmSlot | null, BgmSlot | null] = [null, null];
  private activeIndex = 0;
  private desiredTrack: BgmTrackId = 'explore';
  /** 主轨加载失败的轨道：永久回退到 `sanctuary_score.mp3` */
  private failedTracks = new Set<BgmTrackId>();
  private scoreAvailable = true;
  private started = false;
  private unlockBound = false;
  private droneStarted = false;
  private muted = false;
  private ducked = false;
  private bgmVolume = 1;
  private videoVolume = 1;
  /** 静音 / 过场闪避 / BGM 倍率的综合系数（0..1），与各槽位 `mix` 相乘后写入 `volume` */
  private level = 0;
  private levelTween: Tween | null = null;
  private sfxEls = new Map<SfxKind, HTMLAudioElement>();
  private sfxFailed = new Set<SfxKind>();

  // ---------------------------------------------------------------------
  // BGM slots
  // ---------------------------------------------------------------------

  private applyVolumes(): void {
    const level = this.level * SCORE_BASE_VOLUME;
    for (const slot of this.slots) {
      if (slot) slot.el.volume = clamp01(slot.mix * level);
    }
  }

  private ensureSlot(index: number): BgmSlot {
    const existing = this.slots[index];
    if (existing) return existing;
    const el = new Audio();
    el.loop = true;
    el.preload = 'auto';
    el.volume = 0;
    el.addEventListener('playing', () => this.handleSlotPlaying(index));
    const slot: BgmSlot = {
      el,
      src: '',
      track: this.desiredTrack,
      phase: 'idle',
      mix: 0,
      mixTween: null,
      generation: 0,
      detachError: null,
    };
    this.slots[index] = slot;
    return slot;
  }

  private tryPlay(slot: BgmSlot): void {
    try {
      const playPromise = slot.el.play();
      if (playPromise) {
        playPromise.catch(() => {
          // 自动播放策略会在首次用户手势时由 unlock 监听器补播；加载失败由 error 事件处理
        });
      }
    } catch {
      // 忽略：极少数环境下 play() 可能同步抛错
    }
  }

  private retireSlot(slot: BgmSlot): void {
    slot.phase = 'idle';
    try {
      slot.el.pause();
    } catch {
      // ignore
    }
  }

  /** 槽位交叉淡入（to = 1）/ 淡出（to = 0）；淡出完毕后暂停并标记为空闲 */
  private fadeSlot(index: number, to: 0 | 1, durationMs: number): void {
    const slot = this.slots[index];
    if (!slot) return;
    if (slot.mixTween?.rafId) cancelAnimationFrame(slot.mixTween.rafId);
    const from = slot.mix;
    const finish = () => {
      slot.mix = to;
      slot.mixTween = null;
      this.applyVolumes();
      if (to === 0) this.retireSlot(slot);
    };
    if (durationMs <= 0 || Math.abs(from - to) < 0.004) {
      finish();
      return;
    }
    const tween: Tween = {
      rafId: 0,
      from,
      to,
      start: performance.now(),
      duration: durationMs,
    };
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - tween.start) / tween.duration));
      // 等功率曲线（sin / cos）：两条互不相关的配乐用线性淡变会在中点凹陷约 3dB
      slot.mix =
        to === 1 ? Math.sin((t * Math.PI) / 2) : from * Math.cos((t * Math.PI) / 2);
      this.applyVolumes();
      if (t < 1) {
        tween.rafId = requestAnimationFrame(step);
        return;
      }
      finish();
    };
    tween.rafId = requestAnimationFrame(step);
    slot.mixTween = tween;
  }

  private resolvedSrc(track: BgmTrackId): string {
    return this.failedTracks.has(track) ? FALLBACK_BGM_SRC : BGM_SOURCES[track];
  }

  private loadSlot(index: number, src: string, track: BgmTrackId): void {
    const slot = this.ensureSlot(index);
    slot.detachError?.();
    slot.detachError = null;
    slot.generation += 1;
    const generation = slot.generation;
    slot.src = src;
    slot.track = track;
    slot.phase = 'loading';
    slot.mix = 0;
    if (slot.mixTween?.rafId) cancelAnimationFrame(slot.mixTween.rafId);
    slot.mixTween = null;
    this.applyVolumes();

    const onError = () => {
      if (slot.generation !== generation) return;
      this.handleSlotError(index);
    };
    slot.el.addEventListener('error', onError);
    slot.detachError = () => slot.el.removeEventListener('error', onError);

    slot.el.src = resolveAssetUrl(src);
    this.tryPlay(slot);
  }

  private handleSlotPlaying(index: number): void {
    const slot = this.slots[index];
    if (!slot || slot.phase !== 'loading') return;
    if (slot.src !== this.resolvedSrc(this.desiredTrack)) {
      // 加载期间剧情已切到别的情绪轨：丢弃本次起播，重新装载最新目标
      this.retireSlot(slot);
      this.syncTrack();
      return;
    }
    slot.phase = 'playing';
    this.activeIndex = index;
    this.fadeSlot(index, 1, CROSSFADE_MS);
    this.fadeSlot(index === 0 ? 1 : 0, 0, CROSSFADE_MS);
  }

  private handleSlotError(index: number): void {
    const slot = this.slots[index];
    if (!slot) return;
    const { src, track } = slot;
    this.retireSlot(slot);
    if (src === FALLBACK_BGM_SRC) {
      // 连回退配乐也不可用：彻底关闭 MP3 通道，改用程序化圣堂低鸣
      this.scoreAvailable = false;
      this.startFallbackDrone();
      this.syncLevel();
      return;
    }
    this.failedTracks.add(track);
    this.syncTrack();
  }

  /** 让双槽位收敛到 `desiredTrack`；可闻内容不变时绝不打断当前播放 */
  private syncTrack(): void {
    if (!this.started || !this.scoreAvailable) return;
    const track = this.desiredTrack;
    const src = this.resolvedSrc(track);
    const currentIndex = this.activeIndex;
    const otherIndex = currentIndex === 0 ? 1 : 0;
    const current = this.slots[currentIndex];
    const other = this.slots[otherIndex];

    // 1) 活跃槽位已是目标轨道（或正在装载它）：什么都不做，不重置进度、不断音
    if (current && current.src === src && current.phase !== 'idle') return;

    // 2) 上一轨仍在淡出、且目标正是它：撤销淡出把它拉回来，而不是重新起播
    if (other && other.src === src && other.phase === 'playing') {
      this.activeIndex = otherIndex;
      this.fadeSlot(otherIndex, 1, CROSSFADE_MS);
      this.fadeSlot(currentIndex, 0, CROSSFADE_MS);
      return;
    }

    // 3) 否则挑一个最「安静」的槽位装载新轨道：空闲 < 加载中（静音）< 发声中 mix 更小者
    const loudness = (slot: BgmSlot | null): number =>
      !slot || slot.phase === 'idle'
        ? 0
        : slot.phase === 'loading'
        ? 0.5
        : 1 + slot.mix;
    const victimIndex =
      loudness(current) <= loudness(other) ? currentIndex : otherIndex;
    this.loadSlot(victimIndex, src, track);
    this.activeIndex = victimIndex;
  }

  // ---------------------------------------------------------------------
  // Level (mute / cutscene ducking / BGM multiplier)
  // ---------------------------------------------------------------------

  private targetLevel(): number {
    if (this.muted || !this.started) return 0;
    return (this.ducked ? CUTSCENE_BED_RATIO : 1) * this.bgmVolume;
  }

  /**
   * 把当前状态（静音 / 过场闪避 / BGM 倍率）换算成目标音量并平滑过渡。
   * `overrideMs` 用于音量滑块这类需要更短过渡的实时调节。
   */
  private syncLevel(overrideMs?: number): void {
    const target = this.targetLevel();
    const durationMs =
      overrideMs ?? (this.muted ? 120 : this.ducked ? 420 : 680);
    this.levelTween = startTween(
      this.levelTween,
      this.level,
      target,
      durationMs,
      (value) => {
        this.level = value;
        this.applyVolumes();
      }
    );
    if (this.ctx && this.masterGain) {
      const droneTarget =
        this.muted || this.scoreAvailable
          ? 0
          : DRONE_BASE_GAIN *
            this.bgmVolume *
            (this.ducked ? CUTSCENE_BED_RATIO : 1);
      this.masterGain.gain.setTargetAtTime(
        droneTarget,
        this.ctx.currentTime,
        overrideMs !== undefined ? 0.06 : 0.22
      );
    }
  }

  // ---------------------------------------------------------------------
  // Procedural fallback drone
  // ---------------------------------------------------------------------

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : DRONE_BASE_GAIN;
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private startFallbackDrone(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    if (this.droneStarted) return;
    this.droneStarted = true;

    const freqs = [36.71, 55.0, 73.42];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      osc.type = idx === 0 ? 'sine' : 'triangle';
      osc.frequency.value = freq;
      filter.type = 'lowpass';
      filter.frequency.value = 180 + idx * 45;
      gain.gain.value = idx === 0 ? 0.35 : 0.12;

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain!);
      osc.start();
    });
  }

  /** 自动播放策略兜底：任意用户手势后补播尚未发声的槽位 */
  private resumePlayback(): void {
    if (!this.started) return;
    for (const slot of this.slots) {
      if (slot && slot.phase !== 'idle' && slot.el.paused) this.tryPlay(slot);
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  // ---------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------

  /** 幂等：首次调用装载当前情绪轨并淡入，之后只保证活跃槽位处于播放状态 */
  start(): void {
    if (typeof window === 'undefined' || this.started) return;
    this.started = true;

    if (!this.unlockBound) {
      this.unlockBound = true;
      const unlock = () => this.resumePlayback();
      window.addEventListener('pointerdown', unlock, { passive: true });
      window.addEventListener('keydown', unlock);
    }

    if (this.scoreAvailable) this.syncTrack();
    else this.startFallbackDrone();
    this.syncLevel(this.muted ? undefined : 1200);
  }

  /**
   * 切换情绪轨：
   * - 与当前活跃轨道相同 → 绝对不重置播放进度、不断音；
   * - 轨道不同 → 双 `<audio>` 槽位 1.6s 等功率交叉淡入淡出（旧轨在新轨真正起播后才开始淡出）。
   */
  setTrack(track: BgmTrackId): void {
    if (track === this.desiredTrack) return;
    this.desiredTrack = track;
    this.syncTrack();
  }

  /** 过场自动闪避：`true` → 42% 氛围铺底，`false` → 100% */
  setDucked(ducked: boolean): void {
    if (ducked === this.ducked) return;
    this.ducked = ducked;
    this.syncLevel();
  }

  setMuted(muted: boolean): void {
    if (muted === this.muted) return;
    this.muted = muted;
    if (muted) {
      for (const el of this.sfxEls.values()) {
        try {
          el.pause();
        } catch {
          // ignore
        }
      }
    } else {
      this.resumePlayback();
    }
    this.syncLevel(muted ? 120 : this.level === 0 ? 1200 : 300);
  }

  /** BGM 音量倍率（0..1），实时作用于淡入淡出与过场闪避后的最终目标音量 */
  setBgmVolume(volume: number): void {
    const clamped = Number.isFinite(volume) ? clamp01(volume) : 1;
    if (clamped === this.bgmVolume) return;
    this.bgmVolume = clamped;
    this.syncLevel(160);
  }

  /** 影片音量倍率（0..1），作用于 SFX 声桥 */
  setVideoVolume(volume: number): void {
    this.videoVolume = Number.isFinite(volume) ? clamp01(volume) : 1;
  }

  isMuted(): boolean {
    return this.muted;
  }

  /**
   * 播放专属音效：
   * - `transition`：切入新过场 / 跨节点时的 J-Cut 声桥；
   * - `hotspot_zoom`：点击推进热点触发推镜；
   * - `relic_open`：打开 3D 圣物检视器。
   * 受全局静音与影片音量控制；文件缺失或播放被拒时静默忽略。
   */
  playSfx(kind: SfxKind): void {
    if (this.muted || typeof window === 'undefined' || typeof Audio === 'undefined') {
      return;
    }
    const volume = clamp01(SFX_BASE_VOLUME[kind] * this.videoVolume);
    if (volume <= 0) return;

    let el = this.sfxEls.get(kind);
    if (!el) {
      if (this.sfxFailed.has(kind)) return;
      try {
        el = new Audio(resolveAssetUrl(SFX_SOURCES[kind]));
      } catch {
        return;
      }
      el.preload = 'auto';
      const failedEl = el;
      el.addEventListener('error', () => {
        this.sfxFailed.add(kind);
        if (this.sfxEls.get(kind) === failedEl) this.sfxEls.delete(kind);
      });
      this.sfxEls.set(kind, el);
    }

    try {
      el.volume = volume;
      el.currentTime = 0;
      const playPromise = el.play();
      if (playPromise) playPromise.catch(() => {});
    } catch {
      // 静默忽略
    }
  }

  playRelicChime(): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.exponentialRampToValueAtTime(440, now + 0.45);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.72);
  }
}

export const sanctuaryAudio = new SanctuaryAmbientAudio();

/** 播放专属音效（`transition` 声桥 / `hotspot_zoom` 推镜 / `relic_open` 圣物检视） */
export const playSfx = (kind: SfxKind): void => sanctuaryAudio.playSfx(kind);
