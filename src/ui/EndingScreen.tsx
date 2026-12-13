import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Flame, Lock, RotateCcw } from 'lucide-react';
import type { InventoryItem } from '../core/types';
import { CH1_TRUTH_TOTAL, describeStance, displayTruth } from './storyMetrics';

export interface Ch1Ending {
  id: string;
  /** 分支路线 */
  route: 'A' | 'B' | 'C';
  title: string;
  /** 结语 */
  tagline: string;
  /** 章末钩子指向的第二章 */
  next: string;
  /** 隐藏路线（需集齐真相碎片才可开启） */
  hidden?: boolean;
}

/** 第一章三条分支路线（v3 定稿）：图鉴计数 `X / 3` 只统计这三条 */
export const CH1_ENDINGS: readonly Ch1Ending[] = [
  {
    id: 'node_04a_sister_hook',
    route: 'A',
    title: 'A 线 · 门后的灯',
    tagline:
      '你无视遗言，拔出了断剑。封印松动，门后那盏早该熄灭的灯，亮了——第二盏灯。',
    next: '待续 · 第二章「门内」',
  },
  {
    id: 'node_04b_fourteen_badge',
    route: 'B',
    title: 'B 线 · 第十四枚徽章',
    tagline:
      '你接过权杖，成为第十四任守夜人。徽章背面的编号，三年前就已铸好。',
    next: '待续 · 第二章「门外」',
  },
  {
    id: 'node_04c_turn',
    route: 'C',
    title: 'C 线 · 视角翻转（隐藏）',
    tagline: '你以灯换剑，把提灯放上祭坛。门后，十三号睁开了眼。',
    next: '待续 · 第二章「姐姐线」',
    hidden: true,
  },
] as const;

/** 坏结局 E4（灯火归零）：不计入 `X / 3` 的分支图鉴，达成后单独点亮 */
export const E4_ENDING = {
  id: 'e4_shadow',
  title: '坏结局 E4 · 影子',
  tagline: '灯火归零。你的影子接过了提灯，替你走进雨里。',
} as const;

/** App.tsx 写入 / 读取已解锁结局的 localStorage 键 */
export const ENDINGS_STORAGE_KEY = 'df_ch1_unlocked_endings';

/** 当前版本仍然有效的结局 ID；旧版废弃 ID（地底余火 / 带走断剑的人等）一律过滤 */
const VALID_ENDING_IDS: readonly string[] = [
  ...CH1_ENDINGS.map(({ id }) => id),
  E4_ENDING.id,
];

/**
 * 归一图鉴列表：丢弃非字符串与已废弃的旧结局 ID、去重，并按当前版本的固定顺序输出
 * （A → B → C → E4），使 localStorage 的内容与版本无关、可直接比对。
 */
export function normalizeEndingList(ids: readonly unknown[]): string[] {
  const present = new Set(
    ids.filter(
      (id): id is string => typeof id === 'string' && VALID_ENDING_IDS.includes(id)
    )
  );
  return VALID_ENDING_IDS.filter((id) => present.has(id));
}

/** 读取 localStorage 图鉴（读取时即过滤旧 ID） */
export function readUnlockedEndings(): string[] {
  try {
    const raw = localStorage.getItem(ENDINGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeEndingList(parsed) : [];
  } catch {
    return [];
  }
}

/** 回写 localStorage 图鉴（隐私模式 / 配额错误时静默忽略） */
export function writeUnlockedEndings(ids: readonly string[]): void {
  try {
    localStorage.setItem(ENDINGS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

/**
 * 结局 ID 解析：灯火归零（`flags.flame_extinguished === true`）一律落到 E4，
 * 与玩家归零时所在的节点无关；否则沿用章末分支节点 ID。
 */
export function resolveEndingId(
  endingNodeId: string | undefined,
  flameExtinguished: boolean
): string | undefined {
  return flameExtinguished ? E4_ENDING.id : endingNodeId;
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, idx) => item === b[idx]);

interface EndingScreenProps {
  endingNodeId?: string;
  endingTitle?: string;
  unlockedEndings?: string[];
  /** 灯火（0..maxFlame） */
  flame: number;
  maxFlame: number;
  /** 真相碎片 */
  truth: number;
  /** 立场倾向（-3..3，负 = 守封，正 = 救人） */
  stance: number;
  /** 灯火归零坏结局标志（`flags.flame_extinguished === true`） */
  flameExtinguished?: boolean;
  inventory: string[];
  getItemInfo: (id: string) => InventoryItem | undefined;
  onRestart: () => void;
}

export const EndingScreen: React.FC<EndingScreenProps> = ({
  endingNodeId,
  endingTitle,
  unlockedEndings: unlockedEndingsProp = [],
  flame,
  maxFlame,
  truth,
  stance,
  flameExtinguished = false,
  inventory,
  getItemInfo,
  onRestart,
}) => {
  // localStorage 里的已解锁结局（读取时即过滤旧 ID）；与 App 传入的列表合并去重后用于图鉴展示
  const [storedEndings, setStoredEndings] = useState<string[]>(
    readUnlockedEndings
  );
  const unlockedEndings = useMemo(
    () => normalizeEndingList([...storedEndings, ...unlockedEndingsProp]),
    [storedEndings, unlockedEndingsProp]
  );

  // 归一 + 去重后回写 localStorage：老玩家图鉴里的废弃结局 ID 在此被清除。
  // 依赖 prop 变化重跑：App 在进入结局时会把新结局写回 localStorage，这里随后再归一一次。
  useEffect(() => {
    const merged = normalizeEndingList([
      ...readUnlockedEndings(),
      ...unlockedEndingsProp,
    ]);
    setStoredEndings((prev) => (sameList(prev, merged) ? prev : merged));
    try {
      const raw = localStorage.getItem(ENDINGS_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      const current = Array.isArray(parsed) ? parsed : [];
      if (!sameList(current, merged)) {
        writeUnlockedEndings(merged);
      }
    } catch {
      // ignore storage quota / privacy mode errors
    }
  }, [unlockedEndingsProp]);

  const resolvedEndingId = resolveEndingId(endingNodeId, flameExtinguished);
  const matchedEnding = CH1_ENDINGS.find((e) => e.id === resolvedEndingId);
  const isBadEnding = resolvedEndingId === E4_ENDING.id;
  const displayTitle =
    matchedEnding?.title ??
    (isBadEnding ? E4_ENDING.title : endingTitle ?? '沉没圣堂的回响');
  const displayTagline =
    matchedEnding?.tagline ??
    (isBadEnding
      ? E4_ENDING.tagline
      : '你在灰烬与低语之间走到了章末，圣堂深处的密门仍等待下一位守夜人。');

  const unlockedCount = CH1_ENDINGS.filter((e) =>
    unlockedEndings.includes(e.id)
  ).length;
  const isE4Unlocked = unlockedEndings.includes(E4_ENDING.id);
  const truthShown = displayTruth(truth);
  const stanceInfo = describeStance(stance);

  return (
    <div
      className={`df-title-screen ${isBadEnding ? 'is-bad-ending' : ''}`}
      data-ending-id={resolvedEndingId ?? ''}
    >
      <div className="df-title-vignette" />
      <div className="df-title-content df-ending-card">
        <div className="df-crest">
          <Flame size={22} />
        </div>
        <p className="df-kicker">
          {isBadEnding
            ? 'BAD ENDING · 灯火归零'
            : 'CHAPTER I COMPLETE · 第一章终幕'}
        </p>
        <h1 className="df-main-title">{displayTitle}</h1>
        <p className="df-title-tagline">{displayTagline}</p>
        {matchedEnding && (
          <p className="df-ending-next">{matchedEnding.next}</p>
        )}

        <div className="df-ending-stats">
          <div className="df-stat-box">
            <span>灯火</span>
            <strong>
              {flame} / {maxFlame}
            </strong>
          </div>
          <div className="df-stat-box">
            <span>真相碎片</span>
            <strong>
              {truthShown} / {CH1_TRUTH_TOTAL}
            </strong>
          </div>
          <div className="df-stat-box">
            <span>立场</span>
            <strong className={`is-${stanceInfo.tone}`}>
              {stanceInfo.label} {stanceInfo.value}
            </strong>
          </div>
        </div>

        <p className="df-ending-gallery-title">
          第一章分支图鉴{' '}
          <strong>
            {unlockedCount} / {CH1_ENDINGS.length}
          </strong>
        </p>
        <div className="df-ending-gallery">
          {CH1_ENDINGS.map((item) => {
            const isUnlocked = unlockedEndings.includes(item.id);
            const isCurrent = item.id === resolvedEndingId;
            return (
              <div
                key={item.id}
                data-ending-badge={item.id}
                className={`df-ending-badge ${isUnlocked ? 'is-unlocked' : ''} ${
                  isCurrent ? 'is-current' : ''
                }`}
              >
                {isUnlocked ? <CheckCircle2 size={14} /> : <Lock size={14} />}
                <span>{isUnlocked ? item.title : '未解锁结局'}</span>
              </div>
            );
          })}
          {isE4Unlocked && (
            <div
              data-ending-badge={E4_ENDING.id}
              className={`df-ending-badge is-bad ${
                isBadEnding ? 'is-current' : ''
              }`}
            >
              <Flame size={14} />
              <span>{E4_ENDING.title}</span>
            </div>
          )}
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
