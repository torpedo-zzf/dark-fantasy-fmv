export type RuntimePlatform = 'web' | 'tauri' | 'capacitor';

type HapticStyle = 'light' | 'medium' | 'heavy';

interface NativeWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
  Capacitor?: {
    Plugins?: {
      Haptics?: {
        impact(options: { style: Uppercase<HapticStyle> }): Promise<void>;
      };
    };
  };
}

function getNativeWindow(): NativeWindow | undefined {
  return typeof window === 'undefined' ? undefined : window as NativeWindow;
}

export function detectPlatform(): RuntimePlatform {
  const nativeWindow = getNativeWindow();
  if (nativeWindow?.__TAURI_INTERNALS__) return 'tauri';
  if (nativeWindow?.Capacitor) return 'capacitor';
  return 'web';
}

const hapticSettings = {
  light: { impact: 'LIGHT', duration: 10 },
  medium: { impact: 'MEDIUM', duration: 25 },
  heavy: { impact: 'HEAVY', duration: 50 },
} as const;

function vibrate(duration: number): void {
  try {
    globalThis.navigator?.vibrate?.(duration);
  } catch {
    // Vibration can be unavailable in managed WebViews.
  }
}

export const platformBridge = {
  get platform(): RuntimePlatform {
    return detectPlatform();
  },

  readStorage(key: string): string | null {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },

  writeStorage(key: string, value: string): void {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // Storage may be denied or full.
    }
  },

  removeStorage(key: string): void {
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      // Storage may be denied.
    }
  },

  hapticFeedback(style: HapticStyle = 'medium'): void {
    const { impact, duration } = hapticSettings[style];
    try {
      const haptics = getNativeWindow()?.Capacitor?.Plugins?.Haptics;
      if (haptics?.impact) {
        void Promise.resolve(haptics.impact({ style: impact })).catch(() => vibrate(duration));
        return;
      }
    } catch {
      // Fall back to browser vibration if the native call fails synchronously.
    }
    vibrate(duration);
  },

  isNativeClient(): boolean {
    return detectPlatform() !== 'web';
  },
};
