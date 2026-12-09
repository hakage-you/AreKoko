import { describe, expect, it } from 'vitest';
import {
  daysUntilExpiry,
  formatCompactExpiryLabel,
  formatExpiryLabel,
  getEarliestExpiry,
  getExpiryStatus,
  getTotalQty,
  isStockLow,
  isValidExpiryDate,
  parseExpiryEndDate,
  sortLots,
  summarizeAttention,
} from '../../src/core/stock';
import {
  addItem,
  addItemLot,
  adjustItemQty,
  removeItemLot,
  updateItem,
} from '../../src/core/ops/items';
import { validateDocument } from '../../src/core/validate';
import { createBaseDoc, createTestContext, deepFreeze } from '../helpers/ctx';
import type { Item } from '../../src/core/types';
import { NIL_ID } from '../../src/core/constants';

describe('core/stock', () => {
  it('isValidExpiryDate / parseExpiryEndDate: YYYY-MM（月末・うるう年）と YYYY-MM-DD を判定する', () => {
    expect(isValidExpiryDate('2026-02')).toBe(true);
    expect(isValidExpiryDate('2024-02')).toBe(true);
    expect(isValidExpiryDate('2026-02-28')).toBe(true);
    expect(isValidExpiryDate('2024-02-29')).toBe(true);

    // 不正日付・不正形式
    expect(isValidExpiryDate('2026-02-30')).toBe(false);
    expect(isValidExpiryDate('2025-02-29')).toBe(false);
    expect(isValidExpiryDate('2026-13')).toBe(false);
    expect(isValidExpiryDate('2026-00')).toBe(false);
    expect(isValidExpiryDate('2026/05/01')).toBe(false);

    const feb2026 = parseExpiryEndDate('2026-02');
    expect(feb2026?.getFullYear()).toBe(2026);
    expect(feb2026?.getMonth()).toBe(1);
    expect(feb2026?.getDate()).toBe(28);

    const feb2024 = parseExpiryEndDate('2024-02');
    expect(feb2024?.getDate()).toBe(29);
  });

  it('daysUntilExpiry / getExpiryStatus / formatExpiryLabel: 既定30日と個別上書きで判定する', () => {
    const now = new Date(2026, 11, 8, 12, 0, 0); // 2026-12-08

    expect(daysUntilExpiry('2026-12-08', now)).toBe(0);
    expect(daysUntilExpiry('2026-12-07', now)).toBe(-1);
    expect(daysUntilExpiry('2026-12', now)).toBe(23); // 12/31 まで 23日

    expect(formatExpiryLabel('2026-12-07', now)).toBe('2026-12-07（1日超過）');
    expect(formatExpiryLabel('2026-12-08', now)).toBe('2026-12-08（今日まで）');
    expect(formatExpiryLabel('2026-12', now)).toBe('2026-12（あと23日）');
    expect(formatExpiryLabel('2027-06-01', now)).toBe('2027-06-01');

    expect(formatCompactExpiryLabel('2026-12-07', now)).toBe('2026-12-07 超過');
    expect(formatCompactExpiryLabel('2026-12-08', now)).toBe('2026-12-08 今日');
    expect(formatCompactExpiryLabel('2026-12', now)).toBe('2026-12 あと23日');
    expect(formatCompactExpiryLabel('2027-06-01', now)).toBe('2027-06-01');
    expect(formatCompactExpiryLabel('invalid', now)).toBe('invalid');

    const itemDefault: Item = {
      id: 'i1',
      name: '缶詰',
      place: NIL_ID,
      category: null,
      tags: [],
      lots: [{ expiresAt: '2027-01-20', qty: 2 }], // 43日後
    };
    expect(getExpiryStatus(itemDefault, 30, now)).toBe('ok');
    expect(getExpiryStatus({ ...itemDefault, warnDays: 60 }, 30, now)).toBe('soon');
    expect(getExpiryStatus({ ...itemDefault, lots: [{ expiresAt: '2026-12-07' }] }, 30, now)).toBe(
      'expired',
    );
  });

  it('sortLots / getEarliestExpiry / getTotalQty / isStockLow / summarizeAttention', () => {
    const now = new Date(2026, 11, 8, 12, 0, 0);
    const sorted = sortLots([
      { expiresAt: '2027-05', qty: 3 },
      {},
      { expiresAt: '2026-12-10', qty: 2 },
    ]);
    expect(sorted.map(l => l.expiresAt)).toEqual(['2026-12-10', '2027-05', undefined]);

    const water: Item = {
      id: 'i1',
      name: '保存水',
      place: NIL_ID,
      category: null,
      tags: [],
      lots: sorted,
      stock: { managed: true, targetQty: 10 },
    };
    expect(getEarliestExpiry(water)).toBe('2026-12-10');
    expect(getTotalQty(water)).toBe(5);
    expect(isStockLow(water)).toBe(true);

    const tissue: Item = {
      id: 'i2',
      name: 'ティッシュ',
      place: NIL_ID,
      category: null,
      tags: [],
      qty: 5,
      stock: { managed: true, targetQty: 5 },
    };
    expect(isStockLow(tissue)).toBe(false);

    const zeroManaged: Item = {
      id: 'i3',
      name: '洗剤',
      place: NIL_ID,
      category: null,
      tags: [],
      stock: { managed: true },
    };
    expect(getTotalQty(zeroManaged)).toBe(0);
    expect(isStockLow(zeroManaged)).toBe(true);

    const summary = summarizeAttention([water, tissue, zeroManaged], 30, now);
    expect(summary).toEqual({ expired: 0, soon: 1, lowStock: 2, total: 3 });
  });

  it('adjustItemQty / addItemLot / removeItemLot: 最古消費・0自動削除・最後0残存・validateDocument通過', () => {
    const ctx = createTestContext({ now: '2026-12-08T10:00:00.000Z', startCount: 1 });
    const base = deepFreeze(createBaseDoc());

    // 1. 複数ロット＋消耗品を追加
    const res1 = addItem(
      base,
      {
        name: 'サバ缶',
        lots: [
          { expiresAt: '2027-06', qty: 3 },
          { expiresAt: '2026-12-20', qty: 2 },
        ],
        stock: { managed: true, targetQty: 6 },
      },
      ctx,
    );
    const id = res1.created[0]!;
    expect(res1.doc.membership.items[0]!.lots?.map(l => l.expiresAt)).toEqual([
      '2026-12-20',
      '2027-06',
    ]);
    expect(res1.doc.membership.items[0]!.qty).toBeUndefined();
    expect(validateDocument(res1.doc)).toEqual([]);

    // 2. 同一期限のロットを追加すると数量が合算される
    const res2 = addItemLot(res1.doc, id, { expiresAt: '2026-12-20', qty: 1 }, ctx);
    expect(res2.doc.membership.items[0]!.lots).toEqual([
      { expiresAt: '2026-12-20', qty: 3 },
      { expiresAt: '2027-06', qty: 3 },
    ]);

    // 3. 最古ロットから4個消費 → 2026-12-20（3個）は消え、2027-06 が残り2個になる
    const res3 = adjustItemQty(res2.doc, id, -4, undefined, ctx);
    expect(res3.doc.membership.items[0]!.lots).toEqual([{ expiresAt: '2027-06', qty: 2 }]);

    // 4. 最後の2個も消費 → ロットは消え、モノ自体は qty: 0（要補充）として残る
    const res4 = adjustItemQty(res3.doc, id, -5, undefined, ctx);
    const item4 = res4.doc.membership.items[0]!;
    expect(item4.lots).toBeUndefined();
    expect(item4.qty).toBe(0);
    expect(isStockLow(item4)).toBe(true);
    expect(validateDocument(res4.doc)).toEqual([]);

    // 5. 新たに別期限を追加して removeItemLot で削除すると qty: 0 に戻る
    const res5 = addItemLot(res4.doc, id, { expiresAt: '2028-01', qty: 4 }, ctx);
    expect(res5.doc.membership.items[0]!.qty).toBeUndefined();
    const res6 = removeItemLot(res5.doc, id, 0, ctx);
    expect(res6.doc.membership.items[0]!.lots).toBeUndefined();
    expect(res6.doc.membership.items[0]!.qty).toBe(0);

    // 6. updateItem で個別警告日数を設定・解除（互換 stock.warnDays も同時に掃除される）
    const res7 = updateItem(res6.doc, id, { warnDays: 90 }, ctx);
    expect(res7.doc.membership.items[0]!.warnDays).toBe(90);
    expect(validateDocument(res7.doc)).toEqual([]);

    const withLegacyStockWarn = updateItem(
      res7.doc,
      id,
      { stock: { managed: true, targetQty: 6, warnDays: 90 } },
      ctx,
    );
    const clearedWarn = updateItem(withLegacyStockWarn.doc, id, { warnDays: null }, ctx);
    expect(clearedWarn.doc.membership.items[0]!.warnDays).toBeUndefined();
    expect(clearedWarn.doc.membership.items[0]!.stock?.warnDays).toBeUndefined();

    // 7. qty: 0 の空ロットは getEarliestExpiry から除外される
    const zeroLotItem: Item = {
      id: 'i-zero-lot',
      name: '空ロット混在',
      place: NIL_ID,
      category: null,
      tags: [],
      lots: [
        { expiresAt: '2025-01', qty: 0 },
        { expiresAt: '2028-04', qty: 3 },
      ],
    };
    expect(getEarliestExpiry(zeroLotItem)).toBe('2028-04');

    // 8. 未ソート lots でも removeItemLot はソート後インデックスで削除する
    const unsortedDoc = {
      ...base,
      membership: {
        ...base.membership,
        items: [
          {
            id: 'unsorted-1',
            name: '未ソート品',
            place: NIL_ID,
            category: null,
            tags: [],
            lots: [
              { expiresAt: '2028-05', qty: 2 },
              { expiresAt: '2026-12-10', qty: 1 },
            ],
            stock: { managed: true, targetQty: 3 },
          },
        ],
      },
    };
    const afterRemoveFirst = removeItemLot(unsortedDoc, 'unsorted-1', 0, ctx);
    expect(afterRemoveFirst.doc.membership.items[0]!.lots).toEqual([
      { expiresAt: '2028-05', qty: 2 },
    ]);

    // 9. 数量省略ロット＋消耗品 ON でも adjustItemQty がロット側を更新し、updateItem で qty 共存を防ぐ
    const noQtyLotDoc = addItem(
      base,
      {
        name: '数量省略ロット品',
        lots: [{ expiresAt: '2028-01' }],
        stock: { managed: true, targetQty: 2 },
      },
      ctx,
    );
    const noQtyId = noQtyLotDoc.created[0]!;
    const bumped = adjustItemQty(noQtyLotDoc.doc, noQtyId, 2, { lotIndex: 0 }, ctx);
    expect(bumped.doc.membership.items[0]!.lots).toEqual([{ expiresAt: '2028-01', qty: 2 }]);
    expect(bumped.doc.membership.items[0]!.qty).toBeUndefined();
    const forcedExcl = updateItem(bumped.doc, noQtyId, { qty: 9 }, ctx);
    expect(forcedExcl.doc.membership.items[0]!.qty).toBeUndefined();
    expect(validateDocument(forcedExcl.doc)).toEqual([]);
  });
});
