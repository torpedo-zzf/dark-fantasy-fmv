/**
 * v3 定稿剧本的 HUD / 结局页共用读数。
 *
 * 纯展示工具：不持有状态，也不读写 store；HUD、抉择面板与结局结算页据此保持同一套措辞。
 */

/** 第一章可收集的真相碎片总数：守夜人名录墙 / 灰烬徽章 / 断剑刻痕 */
export const CH1_TRUTH_TOTAL = 3;

export type StanceTone = 'seal' | 'balanced' | 'rescue';

export interface StanceReadout {
  /** 立场倾向：负 = 守封，正 = 救人，0 = 均衡 */
  label: '守封' | '均衡' | '救人';
  tone: StanceTone;
  /** 带符号的数值（排版减号 U+2212） */
  value: string;
}

/** 把 `stance`（-3..3）翻译成 HUD 与结算页共用的「立场倾向」读数 */
export function describeStance(stance: number): StanceReadout {
  const value = Number.isFinite(stance) ? Math.round(stance) : 0;
  if (value < 0) return { label: '守封', tone: 'seal', value: `−${Math.abs(value)}` };
  if (value > 0) return { label: '救人', tone: 'rescue', value: `+${value}` };
  return { label: '均衡', tone: 'balanced', value: '0' };
}

/** 第一章图鉴里展示的真相碎片数（封顶到本章总数，避免出现 `4/3`） */
export function displayTruth(truth: number): number {
  if (!Number.isFinite(truth)) return 0;
  return Math.min(CH1_TRUTH_TOTAL, Math.max(0, Math.round(truth)));
}
