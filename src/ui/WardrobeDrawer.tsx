import React from 'react';
import { Check, Shirt, X } from 'lucide-react';
import type { OutfitOption } from '../core/types';

interface WardrobeDrawerProps {
  outfits: OutfitOption[];
  activeOutfitId: string | null;
  onSelectOutfit: (outfitId: string) => void;
  onClose: () => void;
}

/**
 * GTA6-inspired translucent left-hand Wardrobe menu.
 * Selecting any outfit swaps the live looping video via the A/B double buffer with zero black flash.
 */
export const WardrobeDrawer: React.FC<WardrobeDrawerProps> = ({
  outfits,
  activeOutfitId,
  onSelectOutfit,
  onClose,
}) => {
  const activeIdx = Math.max(
    0,
    outfits.findIndex((o) => o.id === activeOutfitId)
  );

  return (
    <aside className="df-wardrobe-drawer" aria-label="行装切换菜单">
      <div className="df-wardrobe-header">
        <div>
          <span className="df-wardrobe-kicker">WARDROBE · 行装切换</span>
          <div className="df-wardrobe-tabs">
            <span className="df-wardrobe-key">LB</span>
            <span className="df-wardrobe-tab is-active">OUTFITS</span>
            <span className="df-wardrobe-tab">CLOAKS</span>
            <span className="df-wardrobe-tab">RELICS</span>
            <span className="df-wardrobe-key">RB</span>
          </div>
        </div>
        <button
          type="button"
          className="df-icon-btn"
          onClick={onClose}
          aria-label="关闭衣柜"
        >
          <X size={16} />
        </button>
      </div>

      <div className="df-wardrobe-list">
        {outfits.map((outfit) => {
          const isActive = outfit.id === activeOutfitId;
          return (
            <button
              key={outfit.id}
              type="button"
              className={`df-wardrobe-row ${isActive ? 'is-active' : ''}`}
              onClick={() => onSelectOutfit(outfit.id)}
            >
              <span className="df-wardrobe-code">{outfit.code}</span>
              <span className="df-wardrobe-name">{outfit.label}</span>
              <span className="df-wardrobe-meta">
                {isActive ? <Check size={14} /> : <Shirt size={13} />}
              </span>
            </button>
          );
        })}
      </div>

      <div className="df-wardrobe-footer">
        <span className="df-wardrobe-count">
          {activeIdx + 1} / {outfits.length}
        </span>
        <div className="df-wardrobe-prompts">
          <span>
            SELECT <b>A</b>
          </span>
          <button type="button" className="df-wardrobe-exit" onClick={onClose}>
            EXIT <b>B</b>
          </button>
        </div>
      </div>
    </aside>
  );
};
