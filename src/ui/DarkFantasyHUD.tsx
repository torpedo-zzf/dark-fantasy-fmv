import React, { useEffect } from 'react';
import {
  Compass,
  Eye,
  Flame,
  RotateCcw,
  Save,
  ScrollText,
  Shirt,
  Sparkles,
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { EnginePhase, InventoryItem } from '../core/types';

interface DarkFantasyHUDProps {
  title: string;
  phase: EnginePhase;
  sanity: number;
  maxSanity: number;
  wantedLevel: number;
  currency: number;
  activeMission: { title: string; objective: string } | null;
  hasWardrobe: boolean;
  wardrobeOpen: boolean;
  inventory: string[];
  getItemInfo: (id: string) => InventoryItem | undefined;
  notification: string | null;
  onInspectItem: (itemId: string) => void;
  onToggleWardrobe: () => void;
  onSave: () => void;
  onRestart: () => void;
  onClearNotification: () => void;
  audioMuted: boolean;
  onToggleAudio: () => void;
  onOpenMenu: () => void;
}

export const DarkFantasyHUD: React.FC<DarkFantasyHUDProps> = ({
  title,
  phase,
  sanity,
  maxSanity,
  wantedLevel,
  currency,
  activeMission,
  hasWardrobe,
  wardrobeOpen,
  inventory,
  getItemInfo,
  notification,
  onInspectItem,
  onToggleWardrobe,
  onSave,
  onRestart,
  onClearNotification,
  audioMuted,
  onToggleAudio,
  onOpenMenu,
}) => {
  useEffect(() => {
    if (!notification) return;
    const timer = window.setTimeout(onClearNotification, 3600);
    return () => window.clearTimeout(timer);
  }, [notification, onClearNotification]);

  const sanityPct = Math.max(0, Math.min(100, (sanity / maxSanity) * 100));
  const sanityState =
    sanityPct <= 35 ? 'is-critical' : sanityPct <= 65 ? 'is-unsteady' : '';
  const formattedCurrency = `$${String(Math.max(0, Math.floor(currency))).padStart(8, '0')}`;

  return (
    <div className="df-hud" aria-label="游戏界面">
      {/* Top Bar */}
      <div className="df-hud-top">
        <div className="df-hud-top-left">
          <div className="df-etched-panel df-chapter-plate">
            <div className="df-chapter-phase">
              <Compass size={13} />
              <span>
                {phase === 'interactive_video'
                  ? 'INTERACTIVE CINEMA · ROUTE B'
                  : phase === 'explore_3d'
                  ? 'SANCTUARY EXPLORATION · 3D'
                  : phase === 'transition'
                  ? 'ASH DISSOLVE'
                  : 'CINEMATIC SEQUENCE'}
              </span>
            </div>
            <h1 className="df-chapter-title">{title}</h1>
          </div>

          {/* GTA-style Mission Objective Card —— 交互场景中与主线呼吸高亮配套：看目标 → 点高亮 */}
          {activeMission && !wardrobeOpen && (
            <div
              className={`df-mission-card ${
                phase === 'interactive_video' ? 'is-interactive' : ''
              }`}
            >
              <div className="df-mission-card-tag">★ 当前目标</div>
              <div className="df-mission-card-title">{activeMission.title}</div>
              <div className="df-mission-card-obj">
                <span className="df-mission-card-bullet" aria-hidden="true" />
                <span>{activeMission.objective}</span>
              </div>
            </div>
          )}
        </div>

        <div className="df-hud-top-right-stack">
          {/* GTA-style Currency + 5-Star Alert / Wanted Rating */}
          <div className="df-gta-status">
            <div className="df-currency-readout">{formattedCurrency}</div>
            <div
              className={`df-wanted-stars ${wantedLevel >= 3 ? 'is-high' : ''}`}
              aria-label={`警戒星级 ${wantedLevel}/5`}
            >
              {[1, 2, 3, 4, 5].map((starIdx) => (
                <Star
                  key={starIdx}
                  size={15}
                  className={starIdx <= wantedLevel ? 'is-lit' : ''}
                  fill={starIdx <= wantedLevel ? 'currentColor' : 'none'}
                />
              ))}
            </div>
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

            {hasWardrobe && (
              <button
                type="button"
                className={`df-etched-icon-btn ${wardrobeOpen ? 'is-active' : ''}`}
                title="打开/关闭行装衣柜"
                onClick={onToggleWardrobe}
              >
                <Shirt size={15} />
              </button>
            )}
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
            <button
              type="button"
              className="df-etched-icon-btn df-menu-entry-btn"
              title="圣堂卷宗 / 系统菜单 (Esc)"
              aria-label="打开圣堂卷宗 / 系统菜单"
              onClick={onOpenMenu}
            >
              <ScrollText size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* Toast Notification */}
      {notification && (
        <div className="df-toast" role="status">
          <Sparkles size={14} />
          <span>{notification}</span>
        </div>
      )}

      {/* Bottom Bar: Stylized Radar Minimap + Reliquary Inventory */}
      <div className="df-hud-bottom">
        <div className="df-hud-bottom-left">
          {/* GTA-style Circular Radar Minimap */}
          {phase === 'interactive_video' && !wardrobeOpen && (
            <div className="df-radar-wrap" aria-hidden="true">
              <div className="df-radar-circle">
                <svg viewBox="0 0 100 100" className="df-radar-svg">
                  <circle cx="50" cy="50" r="48" fill="#12161f" />
                  <path
                    d="M15 28 L85 20 M20 62 L88 54 M44 8 L58 92 M28 84 L74 16"
                    stroke="rgba(165, 178, 198, 0.28)"
                    strokeWidth="4"
                    fill="none"
                  />
                  {/* Mission GPS Route */}
                  <path
                    d="M50 56 L58 36 L78 44"
                    stroke="#f2c14e"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                  <circle cx="78" cy="44" r="4" fill="#e5484d" />
                  {/* Player Arrow */}
                  <polygon points="50,48 44,62 50,58 56,62" fill="#ffffff" />
                </svg>
                <span className="df-radar-north">N</span>
              </div>
              <div className="df-radar-bars">
                <div className="df-rbar">
                  <span style={{ width: '92%', background: '#46c26b' }} />
                </div>
                <div className="df-rbar">
                  <span style={{ width: `${sanityPct}%`, background: '#4b9ce2' }} />
                </div>
                <div className="df-rbar">
                  <span
                    style={{
                      width: `${Math.min(100, 35 + wantedLevel * 13)}%`,
                      background: '#f2b749',
                    }}
                  />
                </div>
              </div>
            </div>
          )}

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
        {phase === 'interactive_video' && !wardrobeOpen && (
          <div className="df-controls-hint">
            跟随左上目标与金色呼吸光圈的「主线」图标推进 · 其余图标可自由调查 · 支持手柄 A/B 操作
          </div>
        )}
      </div>
    </div>
  );
};
