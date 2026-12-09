// 期限と在庫の計算。ローリングストック・期限管理（実装計画 20261208_1700）。
// 画面にもブラウザにも依存しない純粋な関数だけを置く。現在日時は引数で渡せる（テストを決定論にする）。

import type { ExpiryDate, Item, ItemLot } from './types';

/** 期限が近いとみなす日数の既定値。 */
export const DEFAULT_WARN_DAYS = 30;

export type ExpiryStatus = 'expired' | 'soon' | 'ok' | 'none';

const EXPIRY_PATTERN = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/;

/** YYYY-MM-DD（実在する日）か YYYY-MM（月が 01〜12）なら true。 */
export function isValidExpiryDate(exp: string): boolean {
  const m = EXPIRY_PATTERN.exec(exp);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return false;
  if (m[3] === undefined) return true;
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

/** 期限の最終日（ローカル日付の 0 時）。YYYY-MM はその月の末日。不正なら null。 */
export function parseExpiryEndDate(exp: string): Date | null {
  if (!isValidExpiryDate(exp)) return null;
  const m = EXPIRY_PATTERN.exec(exp)!;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (m[3] === undefined) {
    return new Date(year, month, 0);
  }
  return new Date(year, month - 1, Number(m[3]));
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** 期限の最終日までの日数。今日が最終日なら 0、過ぎていれば負。不正なら null。 */
export function daysUntilExpiry(exp: ExpiryDate, now: Date = new Date()): number | null {
  const end = parseExpiryEndDate(exp);
  if (!end) return null;
  return Math.round((startOfDay(end) - startOfDay(now)) / MS_PER_DAY);
}

function lotTime(lot: ItemLot): number {
  if (!lot.expiresAt) return Number.POSITIVE_INFINITY;
  const end = parseExpiryEndDate(lot.expiresAt);
  return end ? end.getTime() : Number.POSITIVE_INFINITY;
}

/** 期限の近い順。期限のないロットは末尾。元の配列は変えない。 */
export function sortLots(lots: readonly ItemLot[]): ItemLot[] {
  return lots
    .map((lot, index) => ({ lot, index }))
    .sort((a, b) => {
      const ta = lotTime(a.lot);
      const tb = lotTime(b.lot);
      if (ta === tb) return a.index - b.index;
      return ta < tb ? -1 : 1;
    })
    .map(e => e.lot);
}

/** いちばん近い期限。期限を持つロットがなければ null（数量付きロットがあるときは残数 0 の空ロットを除外）。 */
export function getEarliestExpiry(item: Item): ExpiryDate | null {
  if (!item.lots || item.lots.length === 0) return null;
  const checkPositiveQty = hasLotQty(item);
  for (const lot of sortLots(item.lots)) {
    if (checkPositiveQty && (lot.qty ?? 0) <= 0) continue;
    if (lot.expiresAt) return lot.expiresAt;
  }
  return null;
}

/** ロットのどれかが数量を持つか。 */
export function hasLotQty(item: Item): boolean {
  return !!item.lots && item.lots.some(l => typeof l.qty === 'number');
}

/**
 * 合計数量。ロットに数量があればその合計、なければ item.qty。
 * どちらもなければ、個数管理中は 0、そうでなければ null（数量なし）。
 */
export function getTotalQty(item: Item): number | null {
  if (hasLotQty(item)) {
    return item.lots!.reduce((sum, l) => sum + (l.qty ?? 0), 0);
  }
  if (typeof item.qty === 'number') return item.qty;
  return item.stock?.managed ? 0 : null;
}

/** 期限が近いとみなす日数。モノの上書き → 設定の既定値 → 組み込みの既定値。 */
export function getEffectiveWarnDays(item: Item, defaultWarnDays?: number): number {
  return item.warnDays ?? item.stock?.warnDays ?? defaultWarnDays ?? DEFAULT_WARN_DAYS;
}

export function getExpiryStatus(
  item: Item,
  defaultWarnDays?: number,
  now: Date = new Date(),
): ExpiryStatus {
  const earliest = getEarliestExpiry(item);
  if (!earliest) return 'none';
  const days = daysUntilExpiry(earliest, now);
  if (days === null) return 'none';
  if (days < 0) return 'expired';
  return days <= getEffectiveWarnDays(item, defaultWarnDays) ? 'soon' : 'ok';
}

/** 個数管理中で、合計が 0 か目標在庫数を下回っていれば true。 */
export function isStockLow(item: Item): boolean {
  if (!item.stock?.managed) return false;
  const total = getTotalQty(item) ?? 0;
  if (total === 0) return true;
  return typeof item.stock.targetQty === 'number' && total < item.stock.targetQty;
}

/** 表示用の期限。超過・今日まで・90 日以内は残り日数を添える。 */
export function formatExpiryLabel(exp: ExpiryDate, now: Date = new Date()): string {
  const days = daysUntilExpiry(exp, now);
  if (days === null) return exp;
  if (days < 0) return `${exp}（${-days}日超過）`;
  if (days === 0) return `${exp}（今日まで）`;
  if (days <= 90) return `${exp}（あと${days}日）`;
  return exp;
}

/** モバイル一覧など狭い幅向けの短縮期限ラベル。詳細日数はツールチップや詳細画面で確認する。 */
export function formatCompactExpiryLabel(exp: ExpiryDate, now: Date = new Date()): string {
  const days = daysUntilExpiry(exp, now);
  if (days === null) return exp;
  if (days < 0) return `${exp} 超過`;
  if (days === 0) return `${exp} 今日`;
  if (days <= 90) return `${exp} あと${days}日`;
  return exp;
}

export interface AttentionSummary {
  expired: number;
  soon: number;
  lowStock: number;
  total: number;
}

/** 期限切れ・間近・要補充の件数。クウカン一覧の気づきリンクに使う。 */
export function summarizeAttention(
  items: readonly Item[],
  defaultWarnDays?: number,
  now: Date = new Date(),
): AttentionSummary {
  let expired = 0;
  let soon = 0;
  let lowStock = 0;
  for (const item of items) {
    const status = getExpiryStatus(item, defaultWarnDays, now);
    if (status === 'expired') expired++;
    else if (status === 'soon') soon++;
    if (isStockLow(item)) lowStock++;
  }
  return { expired, soon, lowStock, total: expired + soon + lowStock };
}
