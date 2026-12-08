// モノの操作。詳細設計 8章、付録A.13。

import type { Id, ArekokoDocument, Item, ItemLot, ItemStock } from '../types';
import { NIL_ID } from '../constants';
import { getIndexes } from '../indexes';
import { kuukanOfPlace, placeCandidates } from '../places';
import { removeKuukan } from '../relocate';
import { isValidExpiryDate, sortLots } from '../stock';
import { OpError, touch, type OpContext, type OpResult, type Relocation } from './common';

export function addItem(
  doc: ArekokoDocument,
  input: {
    name: string;
    place?: Id;
    category?: Id | null;
    tags?: Id[];
    summary?: string;
    qty?: number;
    lots?: ItemLot[];
    stock?: ItemStock;
    warnDays?: number;
  },
  ctx: OpContext,
): OpResult {
  const indexes = getIndexes(doc);
  const place = input.place ?? NIL_ID;

  if (!indexes.kuukanById.has(place) && !indexes.areaById.has(place)) {
    throw new OpError('invalidPlace', `指定された置き場が見つかりません: ${place}`);
  }

  if (input.qty !== undefined && input.qty !== null) assertQty(input.qty);
  if (input.lots !== undefined) assertLots(input.lots);
  if (input.stock !== undefined) assertStock(input.stock);
  if (input.warnDays !== undefined && input.warnDays !== null) assertWarnDays(input.warnDays);

  const category = input.category ?? null;
  if (category !== null && !indexes.categoryById.has(category)) {
    throw new OpError('notFound', `指定されたカテゴリが見つかりません: ${category}`);
  }

  const tags: Id[] = [];
  if (input.tags) {
    for (const tagId of input.tags) {
      if (!indexes.tagById.has(tagId)) {
        throw new OpError('notFound', `指定されたタグが見つかりません: ${tagId}`);
      }
      if (!tags.includes(tagId)) {
        tags.push(tagId);
      }
    }
  }

  const id = ctx.newId();
  const newItem: Item = {
    id,
    name: input.name,
    place,
    category,
    tags,
    updatedAt: ctx.now(),
  };

  if (input.summary !== undefined && input.summary !== null) {
    newItem.summary = input.summary;
  }
  if (input.lots !== undefined && input.lots.length > 0) {
    newItem.lots = sortLots(input.lots.map(l => ({ ...l })));
  }
  const hasLotQty = !!newItem.lots && newItem.lots.some(l => typeof l.qty === 'number');
  if (!hasLotQty && input.qty !== undefined && input.qty !== null) {
    newItem.qty = input.qty;
  }
  if (input.stock !== undefined) {
    newItem.stock = { ...input.stock };
  }
  if (input.warnDays !== undefined && input.warnDays !== null) {
    newItem.warnDays = input.warnDays;
  }

  const newDoc: ArekokoDocument = {
    ...doc,
    membership: {
      ...doc.membership,
      items: [...doc.membership.items, newItem],
    },
  };

  return {
    doc: newDoc,
    moved: [],
    created: [id],
  };
}

/** 数量は 0 以上の整数（schema.json と同じ）。書いたファイルが読めなくならないよう、入口で弾く。 */
function assertQty(qty: number): void {
  if (!Number.isInteger(qty) || qty < 0) {
    throw new OpError('invalidInput', '数量は 0 以上の整数にしてください');
  }
}

function assertWarnDays(days: number): void {
  if (!Number.isInteger(days) || days < 1) {
    throw new OpError('invalidInput', '警告日数は 1 以上の整数にしてください');
  }
}

function assertLots(lots: readonly ItemLot[]): void {
  for (const lot of lots) {
    if (lot.expiresAt !== undefined && !isValidExpiryDate(lot.expiresAt)) {
      throw new OpError('invalidInput', `期限の形式が正しくありません: ${lot.expiresAt}`);
    }
    if (lot.qty !== undefined) {
      assertQty(lot.qty);
    }
  }
}

function assertStock(stock: ItemStock): void {
  if (stock.targetQty !== undefined) {
    assertQty(stock.targetQty);
  }
  if (stock.warnDays !== undefined) {
    assertWarnDays(stock.warnDays);
  }
}

export function updateItem(
  doc: ArekokoDocument,
  id: Id,
  patch: {
    name?: string;
    summary?: string | null;
    qty?: number | null;
    lots?: ItemLot[] | null;
    stock?: ItemStock | null;
    warnDays?: number | null;
  },
  ctx: OpContext,
): OpResult {
  const index = doc.membership.items.findIndex(item => item.id === id);
  if (index === -1) {
    throw new OpError('notFound', `モノが見つかりません: ${id}`);
  }

  if (patch.qty !== undefined && patch.qty !== null) assertQty(patch.qty);
  if (patch.lots !== undefined && patch.lots !== null) assertLots(patch.lots);
  if (patch.stock !== undefined && patch.stock !== null) assertStock(patch.stock);
  if (patch.warnDays !== undefined && patch.warnDays !== null) assertWarnDays(patch.warnDays);

  const current = doc.membership.items[index]!;
  const updated: Item = { ...current };
  let changed = false;

  if (patch.name !== undefined && patch.name !== current.name) {
    updated.name = patch.name;
    changed = true;
  }

  if (patch.summary !== undefined) {
    if (patch.summary === null) {
      if ('summary' in updated) {
        delete updated.summary;
        changed = true;
      }
    } else if (patch.summary !== current.summary) {
      updated.summary = patch.summary;
      changed = true;
    }
  }

  if (patch.qty !== undefined) {
    if (patch.qty === null) {
      if ('qty' in updated) {
        delete updated.qty;
        changed = true;
      }
    } else if (patch.qty !== current.qty) {
      updated.qty = patch.qty;
      changed = true;
    }
  }

  if (patch.lots !== undefined) {
    if (patch.lots === null || patch.lots.length === 0) {
      if ('lots' in updated) {
        delete updated.lots;
        changed = true;
      }
    } else {
      const sorted = sortLots(patch.lots.map(l => ({ ...l })));
      updated.lots = sorted;
      if (sorted.some(l => typeof l.qty === 'number') && 'qty' in updated) {
        delete updated.qty;
      }
      changed = true;
    }
  }

  if (patch.stock !== undefined) {
    if (patch.stock === null) {
      if ('stock' in updated) {
        delete updated.stock;
        changed = true;
      }
    } else {
      updated.stock = { ...patch.stock };
      changed = true;
    }
  }

  if (patch.warnDays !== undefined) {
    if (patch.warnDays === null) {
      if ('warnDays' in updated) {
        delete updated.warnDays;
        changed = true;
      }
    } else if (patch.warnDays !== current.warnDays) {
      updated.warnDays = patch.warnDays;
      changed = true;
    }
    // 互換フィールド item.stock.warnDays が残っていると上書き・解除が効かなくなるため必ず掃除する
    if (updated.stock && 'warnDays' in updated.stock) {
      const { warnDays: _drop, ...restStock } = updated.stock;
      updated.stock = restStock;
      changed = true;
    }
  }

  // スキーマ排他制約: ロットに数量があるときは item.qty を共存させない
  if (updated.lots?.some(l => typeof l.qty === 'number') && 'qty' in updated) {
    delete updated.qty;
    changed = true;
  }

  if (changed) {
    updated.updatedAt = ctx.now();
  }

  const newItems = [...doc.membership.items];
  newItems[index] = updated;

  const newDoc: ArekokoDocument = {
    ...doc,
    membership: {
      ...doc.membership,
      items: newItems,
    },
  };

  return {
    doc: newDoc,
    moved: [],
    created: [],
  };
}

export function moveItems(
  doc: ArekokoDocument,
  ids: Id[],
  place: Id,
  ctx: OpContext,
): OpResult {
  if (ids.length === 0) {
    return { doc, moved: [], created: [] };
  }

  const indexes = getIndexes(doc);
  for (const id of ids) {
    if (!indexes.itemById.has(id)) {
      throw new OpError('notFound', `モノが見つかりません: ${id}`);
    }
  }

  const candidates = placeCandidates(doc, ids);
  if (!candidates.includes(place)) {
    throw new OpError('invalidPlace', `移動先に指定できない置き場です: ${place}`);
  }

  const moved: Id[] = [];
  const droppedDrawingItemIds = new Set<Id>();
  const targetKuukan = kuukanOfPlace(doc, place);
  const updatedItemsMap = new Map<Id, Item>();

  for (const id of ids) {
    const item = indexes.itemById.get(id)!;
    if (item.place === place) {
      continue;
    }

    moved.push(id);
    const oldKuukan = kuukanOfPlace(doc, item.place);
    if (oldKuukan !== targetKuukan) {
      droppedDrawingItemIds.add(id);
    }

    updatedItemsMap.set(id, touch({ ...item, place }, ctx));
  }

  if (moved.length === 0) {
    return { doc, moved: [], created: [] };
  }

  const newItems = doc.membership.items.map(item => updatedItemsMap.get(item.id) ?? item);
  const newDrawingItems =
    droppedDrawingItemIds.size > 0
      ? doc.drawing.items.filter(d => !droppedDrawingItemIds.has(d.item))
      : doc.drawing.items;

  const newDoc: ArekokoDocument = {
    ...doc,
    membership: {
      ...doc.membership,
      items: newItems,
    },
    drawing: {
      ...doc.drawing,
      items: newDrawingItems,
    },
  };

  return {
    doc: newDoc,
    moved,
    created: [],
  };
}

export function setItemsCategory(
  doc: ArekokoDocument,
  ids: Id[],
  category: Id | null,
  ctx: OpContext,
): OpResult {
  if (ids.length === 0) {
    return { doc, moved: [], created: [] };
  }

  const indexes = getIndexes(doc);
  if (category !== null && !indexes.categoryById.has(category)) {
    throw new OpError('notFound', `カテゴリが見つかりません: ${category}`);
  }

  for (const id of ids) {
    if (!indexes.itemById.has(id)) {
      throw new OpError('notFound', `モノが見つかりません: ${id}`);
    }
  }

  const updatedItemsMap = new Map<Id, Item>();
  for (const id of ids) {
    const item = indexes.itemById.get(id)!;
    if (item.category !== category) {
      updatedItemsMap.set(id, touch({ ...item, category }, ctx));
    }
  }

  if (updatedItemsMap.size === 0) {
    return { doc, moved: [], created: [] };
  }

  const newItems = doc.membership.items.map(item => updatedItemsMap.get(item.id) ?? item);

  const newDoc: ArekokoDocument = {
    ...doc,
    membership: {
      ...doc.membership,
      items: newItems,
    },
  };

  return {
    doc: newDoc,
    moved: [],
    created: [],
  };
}

export function addTagToItems(
  doc: ArekokoDocument,
  ids: Id[],
  tag: Id,
  ctx: OpContext,
): OpResult {
  if (ids.length === 0) {
    return { doc, moved: [], created: [] };
  }

  const indexes = getIndexes(doc);
  if (!indexes.tagById.has(tag)) {
    throw new OpError('notFound', `タグが見つかりません: ${tag}`);
  }

  for (const id of ids) {
    if (!indexes.itemById.has(id)) {
      throw new OpError('notFound', `モノが見つかりません: ${id}`);
    }
  }

  const updatedItemsMap = new Map<Id, Item>();
  for (const id of ids) {
    const item = indexes.itemById.get(id)!;
    if (!item.tags.includes(tag)) {
      updatedItemsMap.set(id, touch({ ...item, tags: [...item.tags, tag] }, ctx));
    }
  }

  if (updatedItemsMap.size === 0) {
    return { doc, moved: [], created: [] };
  }

  const newItems = doc.membership.items.map(item => updatedItemsMap.get(item.id) ?? item);

  const newDoc: ArekokoDocument = {
    ...doc,
    membership: {
      ...doc.membership,
      items: newItems,
    },
  };

  return {
    doc: newDoc,
    moved: [],
    created: [],
  };
}

export function removeTagFromItems(
  doc: ArekokoDocument,
  ids: Id[],
  tag: Id,
  ctx: OpContext,
): OpResult {
  if (ids.length === 0) {
    return { doc, moved: [], created: [] };
  }

  const indexes = getIndexes(doc);
  if (!indexes.tagById.has(tag)) {
    throw new OpError('notFound', `タグが見つかりません: ${tag}`);
  }

  for (const id of ids) {
    if (!indexes.itemById.has(id)) {
      throw new OpError('notFound', `モノが見つかりません: ${id}`);
    }
  }

  const updatedItemsMap = new Map<Id, Item>();
  for (const id of ids) {
    const item = indexes.itemById.get(id)!;
    if (item.tags.includes(tag)) {
      updatedItemsMap.set(
        id,
        touch({ ...item, tags: item.tags.filter(t => t !== tag) }, ctx),
      );
    }
  }

  if (updatedItemsMap.size === 0) {
    return { doc, moved: [], created: [] };
  }

  const newItems = doc.membership.items.map(item => updatedItemsMap.get(item.id) ?? item);

  const newDoc: ArekokoDocument = {
    ...doc,
    membership: {
      ...doc.membership,
      items: newItems,
    },
  };

  return {
    doc: newDoc,
    moved: [],
    created: [],
  };
}

export function deleteItems(
  doc: ArekokoDocument,
  ids: Id[],
  ctx: OpContext,
): OpResult {
  if (ids.length === 0) {
    return { doc, moved: [], created: [] };
  }

  const indexes = getIndexes(doc);
  for (const id of ids) {
    if (!indexes.itemById.has(id)) {
      throw new OpError('notFound', `モノが見つかりません: ${id}`);
    }
  }

  const orderedIds: Id[] = [];
  const idSet = new Set<Id>();
  for (const id of ids) {
    if (!idSet.has(id)) {
      idSet.add(id);
      orderedIds.push(id);
    }
  }

  // 収納のモノだけは、中身を移すために1つずつ順に片付ける。入れ子でも、順に処理すれば
  // 中身は最終的に外側の収納があった置き場へ行く。モノ自体はあとでまとめて消す。
  let currentDoc = doc;
  const allMoved: Id[] = [];
  for (const id of orderedIds) {
    const ownedKuukan = getIndexes(currentDoc).kuukanByOwner.get(id);
    if (!ownedKuukan) continue;
    const item = getIndexes(currentDoc).itemById.get(id)!;
    const result = removeKuukan(currentDoc, ownedKuukan.id, item.place, ctx);
    currentDoc = result.doc;
    allMoved.push(...result.moved);
  }

  currentDoc = {
    ...currentDoc,
    membership: {
      ...currentDoc.membership,
      items: currentDoc.membership.items.filter(i => !idSet.has(i.id)),
    },
    drawing: {
      ...currentDoc.drawing,
      items: currentDoc.drawing.items.filter(d => !idSet.has(d.item)),
    },
  };

  const moved = Array.from(new Set(allMoved)).filter(id => !idSet.has(id));

  return {
    doc: currentDoc,
    moved,
    created: [],
  };
}

export function planDeleteItems(
  doc: ArekokoDocument,
  ids: Id[],
): Relocation[] {
  if (ids.length === 0) {
    return [];
  }

  const indexes = getIndexes(doc);
  for (const id of ids) {
    if (!indexes.itemById.has(id)) {
      throw new OpError('notFound', `モノが見つかりません: ${id}`);
    }
  }

  const dummyCtx: OpContext = {
    newId: () => '',
    now: () => '',
  };
  const result = deleteItems(doc, ids, dummyCtx);

  const deletedSet = new Set(ids);
  const newItemMap = new Map(result.doc.membership.items.map(i => [i.id, i]));
  const relocMap = new Map<string, Relocation>();

  for (const oldItem of doc.membership.items) {
    if (deletedSet.has(oldItem.id)) {
      continue;
    }
    const newItem = newItemMap.get(oldItem.id);
    if (!newItem) {
      continue;
    }
    if (oldItem.place !== newItem.place) {
      const key = `${oldItem.place}\0${newItem.place}`;
      let reloc = relocMap.get(key);
      if (!reloc) {
        reloc = { from: oldItem.place, to: newItem.place, items: [] };
        relocMap.set(key, reloc);
      }
      reloc.items.push(oldItem.id);
    }
  }

  return Array.from(relocMap.values());
}

function replaceItem(doc: ArekokoDocument, index: number, updated: Item): ArekokoDocument {
  const newItems = [...doc.membership.items];
  newItems[index] = updated;
  return {
    ...doc,
    membership: {
      ...doc.membership,
      items: newItems,
    },
  };
}

/**
 * モノの数量を増減する。複数ロット（数量あり）を持つ場合は最も古いロットから消費し、0 になったロットは自動削除する。
 * 最後の在庫が 0 になってもモノ自体は「在庫 0（要補充）」として残す。
 */
export function adjustItemQty(
  doc: ArekokoDocument,
  id: Id,
  delta: number,
  opts: { lotIndex?: number } | undefined,
  ctx: OpContext,
): OpResult {
  if (!Number.isInteger(delta)) {
    throw new OpError('invalidInput', '増減数は整数にしてください');
  }
  const index = doc.membership.items.findIndex(item => item.id === id);
  if (index === -1) {
    throw new OpError('notFound', `モノが見つかりません: ${id}`);
  }
  if (delta === 0) {
    return { doc, moved: [], created: [] };
  }

  const current = doc.membership.items[index]!;
  const updated: Item = { ...current };
  const hasLotQty = !!current.lots && current.lots.some(l => typeof l.qty === 'number');
  const useLots =
    !!current.lots &&
    current.lots.length > 0 &&
    (hasLotQty || Boolean(current.stock?.managed) || opts?.lotIndex !== undefined);

  if (useLots && current.lots) {
    const sorted = sortLots(current.lots.map(l => ({ ...l })));
    if (delta < 0) {
      let remain = Math.abs(delta);
      const nextLots: ItemLot[] = [];
      for (let i = 0; i < sorted.length; i++) {
        const lot = sorted[i]!;
        if (opts?.lotIndex !== undefined && i !== opts.lotIndex) {
          if ((lot.qty ?? 0) > 0 || lot.qty === undefined) nextLots.push(lot);
          continue;
        }
        const curQty = lot.qty ?? 0;
        if (remain > 0 && curQty > 0) {
          const take = Math.min(curQty, remain);
          remain -= take;
          const after = curQty - take;
          if (after > 0) {
            nextLots.push({ ...lot, qty: after });
          }
        } else if (curQty > 0 || lot.qty === undefined) {
          nextLots.push(lot);
        }
      }
      if (nextLots.length === 0) {
        delete updated.lots;
        updated.qty = 0;
      } else {
        updated.lots = nextLots;
        delete updated.qty;
      }
    } else {
      const targetIdx =
        opts?.lotIndex !== undefined && opts.lotIndex >= 0 && opts.lotIndex < sorted.length
          ? opts.lotIndex
          : sorted.length - 1;
      const target = sorted[targetIdx];
      if (target) {
        target.qty = (target.qty ?? 0) + delta;
      }
      updated.lots = sortLots(sorted);
      delete updated.qty;
    }
  } else {
    const cur = current.qty ?? 0;
    const next = Math.max(0, cur + delta);
    if (next === current.qty) {
      return { doc, moved: [], created: [] };
    }
    updated.qty = next;
  }

  return {
    doc: replaceItem(doc, index, touch(updated, ctx)),
    moved: [],
    created: [],
  };
}

/**
 * モノに期限ロットを追加する。同じ期限のロットが既にあり双方に数量がある場合は合算する。
 */
export function addItemLot(
  doc: ArekokoDocument,
  id: Id,
  lot: ItemLot,
  ctx: OpContext,
): OpResult {
  assertLots([lot]);
  const index = doc.membership.items.findIndex(item => item.id === id);
  if (index === -1) {
    throw new OpError('notFound', `モノが見つかりません: ${id}`);
  }

  const current = doc.membership.items[index]!;
  const lots = (current.lots ?? []).map(l => ({ ...l }));
  const existing =
    lot.expiresAt !== undefined
      ? lots.find(l => l.expiresAt === lot.expiresAt && typeof l.qty === 'number')
      : undefined;

  if (existing && typeof lot.qty === 'number') {
    existing.qty = (existing.qty ?? 0) + lot.qty;
  } else {
    lots.push({ ...lot });
  }

  const sorted = sortLots(lots);
  const updated: Item = { ...current, lots: sorted };
  if (sorted.some(l => typeof l.qty === 'number')) {
    delete updated.qty;
  }

  return {
    doc: replaceItem(doc, index, touch(updated, ctx)),
    moved: [],
    created: [],
  };
}

/**
 * モノの指定インデックスのロットを削除する。
 */
export function removeItemLot(
  doc: ArekokoDocument,
  id: Id,
  lotIndex: number,
  ctx: OpContext,
): OpResult {
  const index = doc.membership.items.findIndex(item => item.id === id);
  if (index === -1) {
    throw new OpError('notFound', `モノが見つかりません: ${id}`);
  }

  const current = doc.membership.items[index]!;
  const sortedLots = sortLots(current.lots ?? []);
  if (!Number.isInteger(lotIndex) || lotIndex < 0 || lotIndex >= sortedLots.length) {
    return { doc, moved: [], created: [] };
  }

  const nextLots = sortedLots.filter((_, i) => i !== lotIndex).map(l => ({ ...l }));
  const updated: Item = { ...current };
  if (nextLots.length === 0) {
    delete updated.lots;
    if (updated.stock?.managed && typeof updated.qty !== 'number') {
      updated.qty = 0;
    }
  } else {
    updated.lots = nextLots;
  }

  return {
    doc: replaceItem(doc, index, touch(updated, ctx)),
    moved: [],
    created: [],
  };
}
