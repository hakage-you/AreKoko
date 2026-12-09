// 文書内の保存済み検索条件（savedSearches）の操作と参照整合性の掃除。

import { NIL_ID } from '../constants';
import type { ArekokoDocument, Id, SavedSearch, SavedSearchQuery } from '../types';
import { OpError, type OpContext, type OpResult } from './common';

function cloneAndNormalizeQuery(query: SavedSearchQuery): SavedSearchQuery {
  const next: SavedSearchQuery = {};
  if (typeof query.text === 'string' && query.text.trim().length > 0) {
    next.text = query.text;
  }
  if (query.category !== undefined) {
    next.category = query.category;
  }
  if (query.tags && query.tags.ids.length > 0) {
    const deduped = Array.from(new Set(query.tags.ids));
    next.tags = { mode: query.tags.mode, ids: deduped };
  }
  if (query.place !== undefined) {
    next.place = query.place;
  }
  if (query.unsetOnly) {
    next.unsetOnly = true;
  }
  if (query.storageOnly) {
    next.storageOnly = true;
  }
  if (query.expiry !== undefined) {
    next.expiry = query.expiry;
  }
  if (query.stock !== undefined) {
    next.stock = query.stock;
  }
  if (query.sort !== undefined && query.sort !== 'default') {
    next.sort = query.sort;
  }
  return next;
}

/**
 * 現在の文書に存在しないカテゴリ・タグ・置き場の参照をクエリから除去する。
 * 変更がなければ元のオブジェクトをそのまま返す。
 */
export function pruneQueryForDoc(
  doc: ArekokoDocument,
  query: SavedSearchQuery,
): SavedSearchQuery {
  let changed = false;
  const next: SavedSearchQuery = { ...query };

  if (
    typeof query.category === 'string' &&
    !doc.membership.categories.some((c) => c.id === query.category)
  ) {
    delete next.category;
    changed = true;
  }

  if (query.tags && query.tags.ids.length > 0) {
    const tagIds = new Set(doc.membership.tags.map((t) => t.id));
    const filtered = query.tags.ids.filter((tid) => tagIds.has(tid));
    if (filtered.length !== query.tags.ids.length) {
      changed = true;
      if (filtered.length > 0) {
        next.tags = { mode: query.tags.mode, ids: filtered };
      } else {
        delete next.tags;
      }
    }
  }

  if (
    typeof query.place === 'string' &&
    query.place !== NIL_ID &&
    !doc.membership.kuukans.some((k) => k.id === query.place) &&
    !doc.membership.areas.some((a) => a.id === query.place)
  ) {
    delete next.place;
    changed = true;
  }

  return changed ? next : query;
}

/**
 * 現在の文書に存在しないカテゴリ・タグ・置き場の参照を savedSearches から自動除去する。
 * 参照がすべて消えて空条件になっても、保存条件の項目自体は残す。
 */
export function pruneSavedSearches(doc: ArekokoDocument): ArekokoDocument {
  if (!doc.savedSearches || doc.savedSearches.length === 0) {
    return doc;
  }

  let changed = false;
  const nextSavedSearches: SavedSearch[] = doc.savedSearches.map((entry) => {
    const pruned = pruneQueryForDoc(doc, entry.query);
    if (pruned === entry.query) return entry;
    changed = true;
    return { ...entry, query: pruned };
  });

  if (!changed) {
    return doc;
  }

  return {
    ...doc,
    savedSearches: nextSavedSearches,
  };
}

/** 保存済み検索条件を文書へ追加する。 */
export function addSavedSearch(
  doc: ArekokoDocument,
  input: { name: string; query: SavedSearchQuery },
  ctx: OpContext,
): OpResult {
  const name = input.name.trim();
  if (!name) {
    throw new OpError('invalidInput', '条件名を入力してください');
  }

  const normalized = cloneAndNormalizeQuery(input.query);
  const id = ctx.newId();
  const entry: SavedSearch = { id, name, query: normalized };
  const nextDoc = pruneSavedSearches({
    ...doc,
    savedSearches: [...(doc.savedSearches ?? []), entry],
  });

  return {
    doc: nextDoc,
    moved: [],
    created: [id],
  };
}

/** 保存済み検索条件を文書から削除する。 */
export function deleteSavedSearch(doc: ArekokoDocument, id: Id): OpResult {
  const list = doc.savedSearches ?? [];
  const exists = list.some((s) => s.id === id);
  if (!exists) {
    throw new OpError('notFound', `保存した条件が見つかりません: ${id}`);
  }
  const remaining = list.filter((s) => s.id !== id);
  const nextDoc: ArekokoDocument = { ...doc };
  if (remaining.length > 0) {
    nextDoc.savedSearches = remaining;
  } else {
    delete nextDoc.savedSearches;
  }
  return {
    doc: nextDoc,
    moved: [],
    created: [],
  };
}
