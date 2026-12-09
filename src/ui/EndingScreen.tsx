import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Flame, Lock, RotateCcw } from 'lucide-react';
import type { InventoryItem } from '../core/types';

export const CH1_ENDINGS = [
  {
    id: 'node_04b_abyss_hook',
    title: '结局 · 地底余火',
    subtitle:
      '以灰烬徽章开启沉没之门，持断剑踏入圣堂深渊。地底深处，另一盏早该熄灭的提灯忽然亮起——编号十三的姐姐，还在门后等着。',
  },
  {
    id: 'node_05_retreat_ending',
    title: '结局 · 带走断剑的人',
    subtitle: '合上沉寂的圣堂，携带符文断剑消失于暴雨长廊。',
  },
] as const;

/** App.tsx 写入 / 读取已解锁结局的 localStorage 键 */
const ENDINGS_STORAGE_KEY = 'df_ch1_unlocked_endings';

/**
 * 旧存档兼容：第一章真结局在加入尾钩节点后由 `node_04_below_ending`（现为普通过场）
 * 迁移到 `node_04b_abyss_hook`，老玩家图鉴里的旧 ID 统一归一到新 ID。
 */
const LEGACY_ENDING_ID_MAP: Record<string, string> = {
  node_04_below_ending: 'node_04b_abyss_hook',
};

const normalizeEndingId = (id: string): string =>
  LEGACY_ENDING_ID_MAP[id] ?? id;

const normalizeEndingList = (ids: readonly unknown[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const id = normalizeEndingId(raw);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
};

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, idx) => item === b[idx]);

function readStoredEndings(): string[] {
  try {
    const raw = localStorage.getItem(ENDINGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeEndingList(parsed) : [];
  } catch {
    return [];
  }
}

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
  unlockedEndings: unlockedEndingsProp = [],
  sanity,
  maxSanity,
  inventory,
  getItemInfo,
  onRestart,
}) => {
  // localStorage 里的已解锁结局（读取时即归一旧 ID）；与 App 传入的列表合并去重后用于图鉴展示
  const [storedEndings, setStoredEndings] = useState<string[]>(
    readStoredEndings
  );
  const unlockedEndings = useMemo(
    () => normalizeEndingList([...storedEndings, ...unlockedEndingsProp]),
    [storedEndings, unlockedEndingsProp]
  );

  // 归一 + 去重后回写 localStorage，保证老玩家图鉴不丢失、也不残留旧 ID。
  // 依赖 prop 变化重跑：App 在进入结局时会把新结局写回 localStorage（可能夹带旧 ID），这里随后再归一一次。
  useEffect(() => {
    const merged = normalizeEndingList([
      ...readStoredEndings(),
      ...unlockedEndingsProp,
    ]);
    setStoredEndings((prev) => (sameList(prev, merged) ? prev : merged));
    try {
      const raw = localStorage.getItem(ENDINGS_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      const current = Array.isArray(parsed) ? parsed : [];
      if (!sameList(current, merged)) {
        localStorage.setItem(ENDINGS_STORAGE_KEY, JSON.stringify(merged));
      }
    } catch {
      // ignore storage quota / privacy mode errors
    }
  }, [unlockedEndingsProp]);

  const resolvedEndingId = endingNodeId
    ? normalizeEndingId(endingNodeId)
    : undefined;
  const matchedEnding = CH1_ENDINGS.find((e) => e.id === resolvedEndingId);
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
            const isCurrent = item.id === resolvedEndingId;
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
