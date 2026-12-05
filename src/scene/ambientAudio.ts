import { resolveAssetUrl } from './gltfLoader';

/**
 * Unified Dark Fantasy Audio Engine:
 * - Plays the Suno-generated orchestral score (`public/audio/sanctuary_score.mp3`) with smooth
 *   volume ducking between exploration (0.38) and cinematic cutscenes (0.22).
 * - Gracefully falls back to a lightweight procedural cathedral drone if the MP3 is unavailable.
 */
class SanctuaryAmbientAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private scoreEl: HTMLAudioElement | null = null;
  private droneStarted = false;
  private scoreAvailable = true;
  private muted = false;
  private ducked = false;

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
      this.masterGain.gain.value = this.muted ? 0 : 0.14;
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

  private syncVolume(): void {
    if (this.scoreEl) {
      this.scoreEl.muted = this.muted;
      this.scoreEl.volume = this.muted ? 0 : this.ducked ? 0.22 : 0.38;
    }
    if (this.ctx && this.masterGain) {
      const target =
        this.muted || this.scoreAvailable ? 0 : this.ducked ? 0.08 : 0.16;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.18);
    }
  }

  start(): void {
    if (typeof window === 'undefined') return;

    if (this.scoreAvailable) {
      if (!this.scoreEl) {
        const audio = new Audio(resolveAssetUrl('/audio/sanctuary_score.mp3'));
        audio.loop = true;
        audio.preload = 'auto';
        audio.addEventListener('error', () => {
          this.scoreAvailable = false;
          this.startFallbackDrone();
          this.syncVolume();
        });
        this.scoreEl = audio;
      }
      this.syncVolume();
      void this.scoreEl.play().catch(() => {
        // Autoplay policy will unlock on first user click
      });
      return;
    }

    this.startFallbackDrone();
    this.syncVolume();
  }

  setDucked(ducked: boolean): void {
    this.ducked = ducked;
    this.syncVolume();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!muted && this.scoreEl && this.scoreEl.paused && this.scoreAvailable) {
      void this.scoreEl.play().catch(() => {});
    }
    this.syncVolume();
  }

  isMuted(): boolean {
    return this.muted;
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
