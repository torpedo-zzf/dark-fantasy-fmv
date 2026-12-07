import React from 'react';
import { CheckCircle2, Flame, Lock, RotateCcw } from 'lucide-react';
import type { InventoryItem } from '../core/types';

export const CH1_ENDINGS = [
  {
    id: 'node_04_below_ending',
    title: '结局 · 地底余火',
    subtitle: '以灰烬徽章开启沉没之门，持断剑踏入圣堂深渊。',
  },
  {
    id: 'node_05_retreat_ending',
    title: '结局 · 带走断剑的人',
    subtitle: '合上沉寂的圣堂，携带符文断剑消失于暴雨长廊。',
  },
] as const;

interface EndingScreenProps {
  endingNodeId?: string;
  endingTitle?: string;
  unlockedEndings?: string[];
  sanity: number;
  maxSanity: number;
  inventory: string[];
  getItemInfo: (id: string) => InventoryItem | undefined;
  onRestart: () => void;
}

export const EndingScreen: React.FC<EndingScreenProps> = ({
  endingNodeId,
  endingTitle,
  unlockedEndings = [],
  sanity,
  maxSanity,
  inventory,
  getItemInfo,
  onRestart,
}) => {
  const matchedEnding = CH1_ENDINGS.find((e) => e.id === endingNodeId);
  const displayTitle = matchedEnding?.title ?? endingTitle ?? '沉没圣堂的回响';
  const displayTagline =
    matchedEnding?.subtitle ??
    (sanity >= 60
      ? '你在灰烬与低语之间守住了理智，圣堂深处的密门向守夜人敞开。'
      : '理智在古老符文的低语中濒临溃散，但你仍携带着残存的圣物走出了深渊。');

  const unlockedCount = CH1_ENDINGS.filter((e) =>
    unlockedEndings.includes(e.id)
  ).length;

  return (
    <div className="df-title-screen">
      <div className="df-title-vignette" />
      <div className="df-title-content df-ending-card">
        <div className="df-crest">
          <Flame size={22} />
        </div>
        <p className="df-kicker">CHAPTER I COMPLETE · 第一章终幕</p>
        <h1 className="df-main-title">{displayTitle}</h1>
        <p className="df-title-tagline">{displayTagline}</p>

        <div className="df-ending-stats">
          <div className="df-stat-box">
            <span>剩余理智</span>
            <strong>
              {sanity} / {maxSanity}
            </strong>
          </div>
          <div className="df-stat-box">
            <span>已收集圣物</span>
            <strong>{inventory.length}</strong>
          </div>
          <div className="df-stat-box">
            <span>第一章结局</span>
            <strong>
              {unlockedCount} / {CH1_ENDINGS.length}
            </strong>
          </div>
        </div>

        <div className="df-ending-gallery">
          {CH1_ENDINGS.map((item) => {
            const isUnlocked = unlockedEndings.includes(item.id);
            const isCurrent = item.id === endingNodeId;
            return (
              <div
                key={item.id}
                className={`df-ending-badge ${isUnlocked ? 'is-unlocked' : ''} ${
                  isCurrent ? 'is-current' : ''
                }`}
              >
                {isUnlocked ? <CheckCircle2 size={14} /> : <Lock size={14} />}
                <span>{isUnlocked ? item.title : '未解锁结局'}</span>
              </div>
            );
          })}
        </div>

        {inventory.length > 0 && (
          <div className="df-ending-relics">
            {inventory.map((id) => (
              <span key={id} className="df-item-chip">
                {getItemInfo(id)?.name ?? id}
              </span>
            ))}
          </div>
        )}

        <div className="df-title-actions">
          <button
            type="button"
            className="df-brass-btn df-brass-btn-lg"
            onClick={onRestart}
          >
            <RotateCcw size={16} />
            <span>重返圣堂 · 探索另一分支</span>
          </button>
        </div>
      </div>
    </div>
  );
};
