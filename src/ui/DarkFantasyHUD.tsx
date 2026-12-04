import React, { useEffect } from 'react';
import {
  Compass,
  Eye,
  Flame,
  RotateCcw,
  Save,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { EnginePhase, InventoryItem } from '../core/types';

interface DarkFantasyHUDProps {
  title: string;
  phase: EnginePhase;
  sanity: number;
  maxSanity: number;
  inventory: string[];
  getItemInfo: (id: string) => InventoryItem | undefined;
  notification: string | null;
  onInspectItem: (itemId: string) => void;
  onSave: () => void;
  onRestart: () => void;
  onClearNotification: () => void;
  audioMuted: boolean;
  onToggleAudio: () => void;
}

export const DarkFantasyHUD: React.FC<DarkFantasyHUDProps> = ({
  title,
  phase,
  sanity,
  maxSanity,
  inventory,
  getItemInfo,
  notification,
  onInspectItem,
  onSave,
  onRestart,
  onClearNotification,
  audioMuted,
  onToggleAudio,
}) => {
  useEffect(() => {
    if (!notification) return;
    const timer = window.setTimeout(onClearNotification, 3600);
    return () => window.clearTimeout(timer);
  }, [notification, onClearNotification]);

  const sanityPct = Math.max(0, Math.min(100, (sanity / maxSanity) * 100));
  const sanityState =
    sanityPct <= 35 ? 'is-critical' : sanityPct <= 65 ? 'is-unsteady' : '';

  return (
    <div className="df-hud" aria-label="游戏界面">
      {/* Top Bar */}
      <div className="df-hud-top">
        <div className="df-etched-panel df-chapter-plate">
          <div className="df-chapter-phase">
            <Compass size={13} />
            <span>
              {phase === 'explore_3d'
                ? 'SANCTUARY EXPLORATION · 3D'
                : phase === 'transition'
                ? 'ASH DISSOLVE'
                : 'CINEMATIC SEQUENCE'}
            </span>
          </div>
          <h1 className="df-chapter-title">{title}</h1>
        </div>

        <div className="df-hud-top-right">
          <div className={`df-etched-panel df-sanity-gauge ${sanityState}`}>
            <div className="df-sanity-label">
              <Flame size={13} />
              <span>理智 SAN</span>
              <strong>
                {sanity}/{maxSanity}
              </strong>
            </div>
            <div className="df-sanity-bar">
              <div
                className="df-sanity-fill"
                style={{ width: `${sanityPct}%` }}
              />
            </div>
          </div>

          <button
            type="button"
            className="df-etched-icon-btn"
            title={audioMuted ? '开启圣堂环境音' : '静音圣堂环境音'}
            onClick={onToggleAudio}
          >
            {audioMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          <button
            type="button"
            className="df-etched-icon-btn"
            title="保存当前进度"
            onClick={onSave}
          >
            <Save size={15} />
          </button>
          <button
            type="button"
            className="df-etched-icon-btn"
            title="重新开始旅程"
            onClick={onRestart}
          >
            <RotateCcw size={15} />
          </button>
        </div>
      </div>

      {/* Toast Notification */}
      {notification && (
        <div className="df-toast" role="status">
          <Sparkles size={14} />
          <span>{notification}</span>
        </div>
      )}

      {/* Bottom Reliquary / Inventory Bar */}
      <div className="df-hud-bottom">
        <div className="df-etched-panel df-inventory-bar">
          <span className="df-inventory-heading">圣物与线索</span>
          {inventory.length === 0 ? (
            <span className="df-inventory-empty">尚未拾取任何圣物</span>
          ) : (
            <div className="df-inventory-items">
              {inventory.map((itemId) => {
                const info = getItemInfo(itemId);
                return (
                  <button
                    key={itemId}
                    type="button"
                    className="df-item-chip"
                    onClick={() => onInspectItem(itemId)}
                  >
                    <Eye size={13} />
                    <span>{info?.name ?? itemId}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {phase === 'explore_3d' && (
          <div className="df-controls-hint">
            <span className="df-hint-desktop">
              拖拽旋转视角 · 滚轮缩放 · 点击符文菱标调查
            </span>
            <span className="df-hint-mobile">
              单指旋转 · 双指缩放 · 点击菱标调查
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
