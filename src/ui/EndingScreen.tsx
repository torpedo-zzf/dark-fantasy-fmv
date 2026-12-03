import React from 'react';
import { Flame, RotateCcw } from 'lucide-react';
import type { InventoryItem } from '../core/types';

interface EndingScreenProps {
  sanity: number;
  maxSanity: number;
  inventory: string[];
  getItemInfo: (id: string) => InventoryItem | undefined;
  onRestart: () => void;
}

export const EndingScreen: React.FC<EndingScreenProps> = ({
  sanity,
  maxSanity,
  inventory,
  getItemInfo,
  onRestart,
}) => {
  return (
    <div className="df-title-screen">
      <div className="df-title-vignette" />
      <div className="df-title-content df-ending-card">
        <div className="df-crest">
          <Flame size={22} />
        </div>
        <p className="df-kicker">CHRONICLE COMPLETE · 终章</p>
        <h1 className="df-main-title">沉没圣堂的回响</h1>
        <p className="df-title-tagline">
          {sanity >= 60
            ? '你在灰烬与低语之间守住了理智，圣堂深处的密门向守夜人敞开。'
            : '理智在古老符文的低语中濒临溃散，但你仍携带着残存的圣物走出了深渊。'}
        </p>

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
            <span>重返圣堂 · 再次启程</span>
          </button>
        </div>
      </div>
    </div>
  );
};
