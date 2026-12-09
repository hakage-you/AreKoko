import { describe, expect, it } from 'vitest';
import { sampleDocument } from '../../../src/core/sample';
import { NIL_ID } from '../../../src/core/constants';
import { addSavedSearch, deleteSavedSearch } from '../../../src/core/ops/savedSearches';
import { deleteTag } from '../../../src/core/ops/tags';
import { deleteCategory } from '../../../src/core/ops/categories';
import { deleteKuukan } from '../../../src/core/ops/kuukans';
import { deleteLine } from '../../../src/core/ops/areas';
import { removeStorage } from '../../../src/core/ops/storage';
import { validateDocument } from '../../../src/core/validate';
import { serializeDocument } from '../../../src/core/serialize';
import { analyzeDocument } from '../../../src/core/load';
import { createTestContext } from '../../helpers/ctx';

describe('core/ops/savedSearches', () => {
  it('保存・書き出し往復・削除ができ、不変条件を満たす', () => {
    const ctx = createTestContext();
    const doc0 = sampleDocument(new Date(2026, 11, 9));
    const tag = doc0.membership.tags.find((t) => t.name === '防災')!;
    const cat = doc0.membership.categories.find((c) => c.name === '食品・備蓄')!;
    const room = doc0.membership.kuukans.find((k) => k.name === 'Room A')!;

    const r1 = addSavedSearch(
      doc0,
      {
        name: '  防災食品  ',
        query: {
          tags: { mode: 'all', ids: [tag.id, tag.id] },
          category: cat.id,
          place: room.id,
          expiry: 'expired-or-soon',
          sort: 'expiry-asc',
        },
      },
      ctx,
    );
    expect(r1.created).toHaveLength(1);
    expect(r1.doc.savedSearches).toHaveLength(1);
    expect(r1.doc.savedSearches![0]!.name).toBe('防災食品');
    expect(r1.doc.savedSearches![0]!.query.tags?.ids).toEqual([tag.id]);
    expect(validateDocument(r1.doc)).toEqual([]);

    // 書き出し→読み込み往復で修復なし（kind: 'ok'）
    const json = serializeDocument(r1.doc);
    const loaded = analyzeDocument(json, ctx);
    expect(loaded.kind).toBe('ok');
    if (loaded.kind === 'ok') {
      expect(loaded.doc.savedSearches).toEqual(r1.doc.savedSearches);
    }

    // 削除すると savedSearches 自体が整理される
    const r2 = deleteSavedSearch(r1.doc, r1.created[0]!);
    expect(r2.doc.savedSearches).toBeUndefined();
    expect(validateDocument(r2.doc)).toEqual([]);
  });

  it('タグ・カテゴリ・クウカン・収納・仕切りを削除すると savedSearches 内の参照も自動除去され、項目は残る', () => {
    const ctx = createTestContext();
    const base = sampleDocument(new Date(2026, 11, 9));
    const tag = base.membership.tags.find((t) => t.name === '防災')!;
    const cat = base.membership.categories.find((c) => c.name === '食品・備蓄')!;
    const storeroom = base.membership.kuukans.find((k) => k.name === '物置')!;
    const roomA = base.membership.kuukans.find((k) => k.name === 'Room A')!;
    const roomAArea = base.membership.areas.find((a) => a.kuukan === roomA.id && a.name === 'デスク周り')!;
    const clock = base.membership.items.find((i) => i.name === 'デジタル時計')!;
    const clockKuukan = base.membership.kuukans.find((k) => k.owner === clock.id)!;

    let doc = base;
    doc = addSavedSearch(doc, { name: 'タグ条件', query: { tags: { mode: 'all', ids: [tag.id] } } }, ctx).doc;
    doc = addSavedSearch(doc, { name: 'カテゴリ条件', query: { category: cat.id } }, ctx).doc;
    doc = addSavedSearch(doc, { name: '物置条件', query: { place: storeroom.id } }, ctx).doc;
    doc = addSavedSearch(doc, { name: 'エリア条件', query: { place: roomAArea.id } }, ctx).doc;
    doc = addSavedSearch(doc, { name: '収納条件', query: { place: clockKuukan.id } }, ctx).doc;
    doc = addSavedSearch(doc, { name: '未分類・未設定', query: { category: null, place: NIL_ID } }, ctx).doc;
    expect(validateDocument(doc)).toEqual([]);

    // 1. タグ削除 → タグ参照だけ消え、項目は残る
    doc = deleteTag(doc, tag.id, ctx).doc;
    expect(validateDocument(doc)).toEqual([]);
    expect(doc.savedSearches!.find((s) => s.name === 'タグ条件')!.query).toEqual({});

    // 2. カテゴリ削除 → カテゴリ参照だけ消え、項目は残る
    doc = deleteCategory(doc, cat.id, ctx).doc;
    expect(validateDocument(doc)).toEqual([]);
    expect(doc.savedSearches!.find((s) => s.name === 'カテゴリ条件')!.query).toEqual({});

    // 3. クウカン削除 → place 参照だけ消え、項目は残る
    doc = deleteKuukan(doc, storeroom.id, ctx).doc;
    expect(validateDocument(doc)).toEqual([]);
    expect(doc.savedSearches!.find((s) => s.name === '物置条件')!.query).toEqual({});

    // 4. 収納解除 → 収納クウカン参照だけ消え、項目は残る
    doc = removeStorage(doc, clock.id, ctx).doc;
    expect(validateDocument(doc)).toEqual([]);
    expect(doc.savedSearches!.find((s) => s.name === '収納条件')!.query).toEqual({});

    // 5. 仕切り削除 → 消えたエリア参照だけ消え、項目は残る
    const topPartition = doc.drawing.partitions.find((p) => p.children.includes(roomAArea.id))!;
    doc = deleteLine(doc, topPartition.area, 0, ctx).doc;
    expect(validateDocument(doc)).toEqual([]);
    expect(doc.savedSearches!.find((s) => s.name === 'エリア条件')!.query).toEqual({});

    // 6. 未分類・未設定は影響を受けない
    expect(doc.savedSearches!.find((s) => s.name === '未分類・未設定')!.query).toEqual({
      category: null,
      place: NIL_ID,
    });
  });

  it('読み込み時に仮IDの付け替えと壊れた参照の修復が行われ、最終不変条件を満たす', () => {
    const ctx = createTestContext();
    const base = sampleDocument(new Date(2026, 11, 9));
    const raw = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    const tag0 = (raw.membership as { tags: Array<{ id: string }> }).tags[0]!;
    tag0.id = 'new:bousai';
    raw.savedSearches = [
      {
        id: 'new:search-1',
        name: '仮ID付き条件',
        query: {
          tags: { mode: 'all', ids: ['new:bousai', '01920000-0000-7000-8000-deadbeef0001'] },
          category: '01920000-0000-7000-8000-deadbeef0002',
          place: '01920000-0000-7000-8000-deadbeef0003',
        },
      },
    ];

    const res = analyzeDocument(raw, ctx);
    expect(res.kind).toBe('repair');
    if (res.kind === 'repair') {
      expect(validateDocument(res.doc)).toEqual([]);
      const ss = res.doc.savedSearches![0]!;
      const resolvedTag = res.doc.membership.tags.find((t) => t.name === '防災')!;
      expect(ss.query.tags?.ids).toEqual([resolvedTag.id]);
      expect(ss.query.category).toBeUndefined();
      expect(ss.query.place).toBeUndefined();
    }
  });
});
