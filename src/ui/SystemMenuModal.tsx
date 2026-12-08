import React, { useMemo, useState } from 'react';
import {
  Award,
  Box,
  Clock,
  Eye,
  Film,
  Flame,
  FolderOpen,
  Gem,
  History,
  Lamp,
  MousePointerClick,
  Save,
  ScrollText,
  Sword,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { InventoryItem, SaveSlotSummary, StoryNode } from '../core/types';

export type SystemMenuTab = 'saves' | 'chapters' | 'reliquary' | 'audio';

export interface ChapterNodeSummary {
  id: string;
  title: string;
  type: StoryNode['type'];
  visited: boolean;
}

type IconComponent = React.ComponentType<{ size?: number }>;

interface SystemMenuModalProps {
  open: boolean;
  tab: SystemMenuTab;
  onTabChange: (tab: SystemMenuTab) => void;
  onClose: () => void;
  currentNodeId: string;
  currentNodeTitle: string;
  sanity: number;
  maxSanity: number;
  inventory: string[];
  items: Record<string, InventoryItem>;
  listSaveSlots: () => Array<SaveSlotSummary | null>;
  onSaveToSlot: (slotId: string) => boolean;
  onLoadFromSlot: (slotId: string) => boolean;
  onDeleteSlot: (slotId: string) => void;
  getAllChapterNodes: () => ChapterNodeSummary[];
  onJumpToNode: (nodeId: string) => void;
  onInspectItem: (itemId: string) => void;
  bgmVolume: number;
  videoVolume: number;
  onChangeBgmVolume: (volume: number) => void;
  onChangeVideoVolume: (volume: number) => void;
  audioMuted: boolean;
  onToggleAudio: () => void;
}

const TABS: Array<{
  id: SystemMenuTab;
  label: string;
  en: string;
  Icon: IconComponent;
}> = [
  { id: 'saves', label: '存档管理', en: 'RECORDS', Icon: Save },
  { id: 'chapters', label: '章节回溯', en: 'CHRONICLE', Icon: History },
  { id: 'reliquary', label: '圣物图鉴', en: 'RELIQUARY', Icon: Gem },
  { id: 'audio', label: '音频设置', en: 'ACOUSTICS', Icon: Volume2 },
];

/**
 * 手动存档槽 ID，与 `StoryEngine.ts` 中 `SAVE_SLOTS` 的顺序一一对应
 * （`listSaveSlots()` 按同一顺序返回各槽摘要，空槽为 null）。
 */
const SLOT_IDS = ['slot_1', 'slot_2', 'slot_3'] as const;

const NODE_TYPE_META: Record<
  StoryNode['type'],
  { label: string; Icon: IconComponent }
> = {
  video: { label: '过场影片', Icon: Film },
  interactive_video: { label: '互动场景', Icon: MousePointerClick },
  explore_3d: { label: '3D 探索', Icon: Box },
};

function getRelicIcon(itemId: string): IconComponent {
  if (itemId.includes('sword')) return Sword;
  if (itemId.includes('medallion')) return Award;
  if (itemId.includes('lantern')) return Lamp;
  if (itemId.includes('censer')) return Flame;
  return Gem;
}

function formatSavedAt(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
    return '时间未知';
  }
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function toPercent(volume: number): number {
  return Math.round(Math.max(0, Math.min(1, volume)) * 100);
}

/**
 * 「圣堂卷宗 / 系统菜单」：存档管理、章节回溯、圣物图鉴（3D Reliquary）与音频设置。
 * 纯展示组件，所有状态变更都经由 App 传入的 `useStoryStore` 回调完成。
 */
export const SystemMenuModal: React.FC<SystemMenuModalProps> = ({
  open,
  tab,
  onTabChange,
  onClose,
  currentNodeId,
  currentNodeTitle,
  sanity,
  maxSanity,
  inventory,
  items,
  listSaveSlots,
  onSaveToSlot,
  onLoadFromSlot,
  onDeleteSlot,
  getAllChapterNodes,
  onJumpToNode,
  onInspectItem,
  bgmVolume,
  videoVolume,
  onChangeBgmVolume,
  onChangeVideoVolume,
  audioMuted,
  onToggleAudio,
}) => {
  // 每次存档 / 删除后递增，触发槽位摘要重新读取
  const [refreshToken, setRefreshToken] = useState(0);
  const [feedback, setFeedback] = useState<{
    tone: 'ok' | 'warn';
    text: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const slots = useMemo(
    () => (open ? listSaveSlots() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, refreshToken, listSaveSlots]
  );
  const nodes = useMemo(
    () => (open ? getAllChapterNodes() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, refreshToken, getAllChapterNodes, currentNodeId]
  );
  const relics = useMemo(() => Object.values(items), [items]);

  if (!open) return null;

  const refreshSlots = () => setRefreshToken((prev) => prev + 1);
  const close = () => {
    setFeedback(null);
    setConfirmDeleteId(null);
    onClose();
  };
  const switchTab = (next: SystemMenuTab) => {
    setFeedback(null);
    setConfirmDeleteId(null);
    onTabChange(next);
  };

  const handleSave = (slotId: string, label: string) => {
    const ok = onSaveToSlot(slotId);
    setConfirmDeleteId(null);
    refreshSlots();
    setFeedback(
      ok
        ? { tone: 'ok', text: `已将当前进度铭刻至「${label}」` }
        : { tone: 'warn', text: '保存失败：浏览器存储不可用' }
    );
  };

  const handleLoad = (slotId: string, label: string) => {
    const ok = onLoadFromSlot(slotId);
    if (!ok) {
      refreshSlots();
      setFeedback({
        tone: 'warn',
        text: `「${label}」的卷宗已损坏或不存在`,
      });
      return;
    }
    close();
  };

  const handleDelete = (slotId: string, label: string) => {
    if (confirmDeleteId !== slotId) {
      setConfirmDeleteId(slotId);
      setFeedback({ tone: 'warn', text: `再次点击以抹去「${label}」` });
      return;
    }
    onDeleteSlot(slotId);
    setConfirmDeleteId(null);
    refreshSlots();
    setFeedback({ tone: 'ok', text: `已抹去「${label}」` });
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = TABS.findIndex(({ id }) => id === tab);
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = TABS[(index + step + TABS.length) % TABS.length];
    switchTab(next.id);
  };

  const bgmPct = toPercent(bgmVolume);
  const videoPct = toPercent(videoVolume);
  const visitedCount = nodes.filter((node) => node.visited).length;

  return (
    <div
      className="df-system-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="df-system-modal"
        role="dialog"
        aria-modal="true"
        aria-label="圣堂卷宗 / 系统菜单"
      >
        <header className="df-system-header">
          <div className="df-system-title-group">
            <span className="df-kicker">SANCTUARY ARCHIVES · 圣堂卷宗</span>
            <h2>系统菜单</h2>
          </div>
          <button
            type="button"
            className="df-icon-btn"
            onClick={close}
            aria-label="关闭系统菜单"
          >
            <X size={18} />
          </button>
        </header>

        <div
          className="df-system-tabs"
          role="tablist"
          aria-label="系统菜单页签"
          onKeyDown={handleTabKeyDown}
        >
          {TABS.map(({ id, label, en, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`df-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`df-panel-${id}`}
              className={`df-system-tab ${tab === id ? 'is-active' : ''}`}
              onClick={() => switchTab(id)}
            >
              <Icon size={15} />
              <span>{label}</span>
              <small>{en}</small>
            </button>
          ))}
        </div>

        <div
          className="df-system-body"
          role="tabpanel"
          id={`df-panel-${tab}`}
          aria-labelledby={`df-tab-${tab}`}
        >
          {tab === 'saves' && (
            <div className="df-slot-list">
              {SLOT_IDS.map((slotId, index) => {
                const summary = slots[index] ?? null;
                const label = summary?.label ?? `存档 ${index + 1}`;
                const confirming = confirmDeleteId === slotId;
                return (
                  <article
                    key={slotId}
                    className={`df-slot-card ${
                      summary ? 'is-filled' : 'is-empty'
                    }`}
                  >
                    <div className="df-slot-info">
                      <span className="df-slot-label">{label}</span>
                      {summary ? (
                        <>
                          <strong className="df-slot-node">
                            {summary.nodeTitle}
                          </strong>
                          <span className="df-slot-meta">
                            <span>
                              <Clock size={12} />
                              {formatSavedAt(summary.savedAt)}
                            </span>
                            <span>
                              <Flame size={12} />
                              理智 {summary.sanity}
                            </span>
                            <span>
                              <Gem size={12} />
                              圣物 {summary.inventoryCount}
                            </span>
                          </span>
                        </>
                      ) : (
                        <span className="df-slot-empty">
                          空卷宗 · 尚未铭刻任何进度
                        </span>
                      )}
                    </div>
                    <div className="df-slot-actions">
                      <button
                        type="button"
                        className="df-slot-btn"
                        onClick={() => handleSave(slotId, label)}
                      >
                        <Save size={13} />
                        <span>保存</span>
                      </button>
                      <button
                        type="button"
                        className="df-slot-btn"
                        disabled={!summary}
                        onClick={() => handleLoad(slotId, label)}
                      >
                        <FolderOpen size={13} />
                        <span>读取</span>
                      </button>
                      <button
                        type="button"
                        className={`df-slot-btn is-danger ${
                          confirming ? 'is-confirming' : ''
                        }`}
                        disabled={!summary}
                        onClick={() => handleDelete(slotId, label)}
                      >
                        <Trash2 size={13} />
                        <span>{confirming ? '确认删除' : '删除'}</span>
                      </button>
                    </div>
                  </article>
                );
              })}
              <p className="df-system-note">
                手动存档与自动存档相互独立；读取后将从该节点重新完整播放。
              </p>
            </div>
          )}

          {tab === 'chapters' && (
            <div className="df-chapter-panel">
              <p className="df-system-note">
                第一章 · 已到达 {visitedCount} / {nodes.length} 个节点。点击任意节点即可直接回溯体验（未到达的节点同样可进入），当前节点会从头重播。
              </p>
              <ol className="df-timeline">
                {nodes.map((node, index) => {
                  const isCurrent = node.id === currentNodeId;
                  const { label, Icon } = NODE_TYPE_META[node.type];
                  return (
                    <li
                      key={node.id}
                      className={`df-timeline-item ${
                        node.visited ? 'is-visited' : 'is-unvisited'
                      } ${isCurrent ? 'is-current' : ''}`}
                    >
                      <button
                        type="button"
                        className="df-timeline-btn"
                        aria-current={isCurrent ? 'step' : undefined}
                        onClick={() => onJumpToNode(node.id)}
                      >
                        <span className="df-timeline-index">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span className="df-timeline-dot" aria-hidden="true" />
                        <span className="df-timeline-main">
                          <strong>{node.title}</strong>
                          <small>
                            <Icon size={12} />
                            {label}
                          </small>
                        </span>
                        <span className="df-timeline-status">
                          {isCurrent ? (
                            <>
                              <Undo2 size={12} />
                              当前节点 · 重播
                            </>
                          ) : node.visited ? (
                            '已到达'
                          ) : (
                            '未到达'
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {tab === 'reliquary' && (
            <div className="df-relic-grid">
              {relics.map((relic) => {
                const collected = inventory.includes(relic.id);
                const Icon = getRelicIcon(relic.id);
                return (
                  <article
                    key={relic.id}
                    className={`df-relic-card ${
                      collected ? 'is-collected' : ''
                    }`}
                  >
                    <div className="df-relic-card-head">
                      <span className="df-relic-glyph" aria-hidden="true">
                        <Icon size={18} />
                      </span>
                      <div className="df-relic-card-title">
                        <h3>{relic.name}</h3>
                        <span
                          className={`df-relic-status ${
                            collected ? 'is-collected' : ''
                          }`}
                        >
                          {collected ? '已收入囊中' : '尚未寻获'}
                        </span>
                      </div>
                    </div>
                    <p className="df-relic-desc">{relic.description}</p>
                    {relic.lore && (
                      <blockquote className="df-relic-lore">
                        “{relic.lore}”
                      </blockquote>
                    )}
                    <button
                      type="button"
                      className="df-brass-btn df-relic-inspect-btn"
                      onClick={() => onInspectItem(relic.id)}
                    >
                      <Eye size={14} />
                      <span>360° 检视</span>
                    </button>
                  </article>
                );
              })}
            </div>
          )}

          {tab === 'audio' && (
            <div className="df-audio-panel">
              <label className="df-audio-row">
                <span className="df-audio-label">
                  <Volume2 size={16} />
                  <span>
                    <strong>圣堂配乐 · BGM</strong>
                    <small>探索与互动场景的环境配乐（过场影片期间自动闪避）</small>
                  </span>
                </span>
                <input
                  type="range"
                  className="df-brass-slider"
                  min={0}
                  max={100}
                  step={1}
                  value={bgmPct}
                  aria-label="圣堂配乐音量"
                  style={{ '--df-fill': `${bgmPct}%` } as React.CSSProperties}
                  onChange={(event) =>
                    onChangeBgmVolume(Number(event.target.value) / 100)
                  }
                />
                <output className="df-audio-value">{bgmPct}%</output>
              </label>

              <label className="df-audio-row">
                <span className="df-audio-label">
                  <Film size={16} />
                  <span>
                    <strong>影片音量</strong>
                    <small>过场与互动影片的对白、音效与内嵌配乐</small>
                  </span>
                </span>
                <input
                  type="range"
                  className="df-brass-slider"
                  min={0}
                  max={100}
                  step={1}
                  value={videoPct}
                  aria-label="影片音量"
                  style={{ '--df-fill': `${videoPct}%` } as React.CSSProperties}
                  onChange={(event) =>
                    onChangeVideoVolume(Number(event.target.value) / 100)
                  }
                />
                <output className="df-audio-value">{videoPct}%</output>
              </label>

              <div className="df-audio-master">
                <button
                  type="button"
                  className={`df-ghost-btn ${audioMuted ? 'is-muted' : ''}`}
                  aria-pressed={audioMuted}
                  onClick={onToggleAudio}
                >
                  {audioMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                  <span>
                    {audioMuted ? '已全部静音 · 点击恢复' : '静音总开关'}
                  </span>
                </button>
                <span className="df-system-note">
                  静音总开关同时作用于配乐与影片；滑块调节会实时生效并自动记忆。
                </span>
              </div>
            </div>
          )}
        </div>

        <footer className="df-system-footer">
          <span className="df-system-feedback" role="status">
            {feedback ? (
              <span className={feedback.tone === 'warn' ? 'is-warn' : 'is-ok'}>
                {feedback.text}
              </span>
            ) : (
              <>
                <ScrollText size={13} />
                按 Esc 关闭 · 点击卷宗外侧亦可关闭
              </>
            )}
          </span>
          <span className="df-system-status">
            {currentNodeTitle} · 理智 {sanity}/{maxSanity} · 圣物{' '}
            {inventory.length}
          </span>
        </footer>
      </div>
    </div>
  );
};
