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
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { EnginePhase, InventoryItem } from '../core/types';
import { CH1_TRUTH_TOTAL, describeStance, displayTruth } from './storyMetrics';

/** 灯火低于此比例时，屏幕边缘的冷暗晕影开始浮现 */
const FLAME_DIM_THRESHOLD = 50;
/** 灯火低于此比例时，提灯读数进入「将熄」告警态 */
const FLAME_CRITICAL_THRESHOLD = 25;

interface DarkFantasyHUDProps {
  title: string;
  phase: EnginePhase;
  /** 灯火（0..maxFlame）：与引擎的 `sanity` 同源同步，HUD 只认灯火 */
  flame: number;
  maxFlame: number;
  /** 真相碎片（第一章共 CH1_TRUTH_TOTAL 枚） */
  truth: number;
  /** 立场倾向（-3..3，负 = 守封，正 = 救人） */
  stance: number;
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

/**
 * 灯火将熄的压迫感：灯火 ≤ 50 时屏幕边缘浮现冷暗晕影，越接近归零越浓。
 *
 * 独立于 HUD 渲染（过场播片时 HUD 整体隐藏，但晕影必须跨镜头延续），
 * 只驱动 `opacity`（纯合成器属性），`pointer-events: none` 不拦截任何交互。
 */
export const FlameVignette: React.FC<{ flame: number; maxFlame: number }> = ({
  flame,
  maxFlame,
}) => {
  const pct = maxFlame > 0 ? (flame / maxFlame) * 100 : 0;
  const dim =
    pct >= FLAME_DIM_THRESHOLD
      ? 0
      : Math.min(1, (FLAME_DIM_THRESHOLD - pct) / FLAME_DIM_THRESHOLD);

  return (
    <div
      className="df-flame-vignette"
      data-dim={dim.toFixed(2)}
      style={{ opacity: dim }}
      aria-hidden="true"
    />
  );
};

export const DarkFantasyHUD: React.FC<DarkFantasyHUDProps> = ({
  title,
  phase,
  flame,
  maxFlame,
  truth,
  stance,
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

  const flamePct = Math.max(0, Math.min(100, (flame / maxFlame) * 100));
  const flameState =
    flamePct <= FLAME_CRITICAL_THRESHOLD
      ? 'is-critical'
      : flamePct <= FLAME_DIM_THRESHOLD
      ? 'is-dimming'
      : '';
  const truthShown = displayTruth(truth);
  const stanceInfo = describeStance(stance);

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
                  ? 'INTERACTIVE CINEMA · 互动影游'
                  : phase === 'explore_3d'
                  ? 'SANCTUARY EXPLORATION · 3D'
                  : phase === 'transition'
                  ? 'ASH DISSOLVE'
                  : 'CINEMATIC SEQUENCE'}
              </span>
            </div>
            <h1 className="df-chapter-title">{title}</h1>
          </div>

          {/* 当前目标卡 —— 交互场景中与主线呼吸高亮配套：看目标 → 点高亮 */}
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
          {/* 调查进度：真相碎片 + 立场倾向（通缉度与货币已冻结移除） */}
          <div className="df-etched-panel df-vow-readout">
            <div
              className="df-vow-cell"
              aria-label={`真相碎片 ${truthShown} / ${CH1_TRUTH_TOTAL}`}
            >
              <span className="df-vow-label">真相</span>
              <strong className="df-vow-value">
                {truthShown}/{CH1_TRUTH_TOTAL}
              </strong>
              <span className="df-vow-pips" aria-hidden="true">
                {Array.from({ length: CH1_TRUTH_TOTAL }, (_, idx) => (
                  <i key={idx} className={idx < truthShown ? 'is-lit' : ''} />
                ))}
              </span>
            </div>
            <span className="df-vow-divider" aria-hidden="true" />
            <div
              className="df-vow-cell"
              aria-label={`立场倾向 ${stanceInfo.label} ${stanceInfo.value}`}
            >
              <span className="df-vow-label">立场</span>
              <strong className={`df-vow-value is-${stanceInfo.tone}`}>
                {stanceInfo.label} {stanceInfo.value}
              </strong>
            </div>
          </div>

          <div className="df-hud-top-right">
            <div
              className={`df-etched-panel df-flame-gauge ${flameState}`}
              role="meter"
              aria-label="灯火"
              aria-valuenow={flame}
              aria-valuemin={0}
              aria-valuemax={maxFlame}
            >
              <div className="df-flame-label">
                <Flame size={13} />
                <span>
                  灯火 <span className="df-flame-label-en">FLAME</span>
                </span>
                <strong>
                  {flame}/{maxFlame}
                </strong>
              </div>
              <div className="df-flame-bar">
                <div
                  className="df-flame-fill"
                  style={{ width: `${flamePct}%` }}
                />
              </div>
            </div>

            {hasWardrobe && (
              <button
                type="button"
                className={`df-etched-icon-btn ${wardrobeOpen ? 'is-active' : ''}`}
                title="打开/关闭行装衣柜"
                aria-label="打开/关闭行装衣柜"
                onClick={onToggleWardrobe}
              >
                <Shirt size={15} />
              </button>
            )}
            <button
              type="button"
              className="df-etched-icon-btn"
              title={audioMuted ? '开启圣堂环境音' : '静音圣堂环境音'}
              aria-label={audioMuted ? '开启圣堂环境音' : '静音圣堂环境音'}
              onClick={onToggleAudio}
            >
              {audioMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            <button
              type="button"
              className="df-etched-icon-btn"
              title="保存当前进度"
              aria-label="保存当前进度"
              onClick={onSave}
            >
              <Save size={15} />
            </button>
            <button
              type="button"
              className="df-etched-icon-btn"
              title="重新开始旅程"
              aria-label="重新开始旅程"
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

      {/* Bottom Bar: Reliquary Inventory */}
      <div className="df-hud-bottom">
        <div className="df-hud-bottom-left">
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
