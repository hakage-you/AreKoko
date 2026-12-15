import type { Id, EntityKind, ArekokoDocument, SavedSearch } from '../types';
import { APP, NIL_ID, SCHEMA_VERSION, DEFAULT_AREA_LABEL } from '../constants';
import { isUuidV7 } from '../ids';
import { checkSchema } from '../schema';
import { NoticeManager } from './notices';
import { normalizeIds, type IdResolver } from './ids';
import { repairMembership } from './membership';
import { checkCycles } from './cycles';
import { repairDrawing } from './drawing';
import { validateDocument } from '../validate';

export interface LoadContext {
  newId(): Id;
  now(): string;
}

export type RepairCode =
  | 'tempId'
  | 'reservedId'
  | 'duplicateId'
  | 'missingUnset'
  | 'placeMissing'
  | 'categoryMissing'
  | 'tagMissing'
  | 'tagDuplicate'
  | 'categoryParentMissing'
  | 'ownerMissing'
  | 'ownerShared'
  | 'unsetHasOwner'
  | 'areaKuukanMissing'
  | 'areaParentMissing'
  | 'unsetHasAreas'
  | 'unsetHasDrawing'
  | 'kuukanDrawingInvalid'
  | 'partitionMismatch'
  | 'markerInvalid'
  | 'itemDrawingInvalid'
  | 'drawingDropped'
  | 'savedSearchRefMissing';

export type RefusalCode =
  | 'notJson'
  | 'notArekoko'
  | 'newerVersion'
  | 'schema'
  | 'cycleCategory'
  | 'cycleArea'
  | 'cycleNesting';

export interface RepairEntry {
  code: RepairCode;
  message: string;
  target?: { kind: EntityKind; id: Id };
}

export interface Refusal {
  code: RefusalCode;
  message: string;
  path?: string;
}

export type LoadResult =
  | { kind: 'ok'; doc: ArekokoDocument }
  | { kind: 'repair'; doc: ArekokoDocument; repairs: RepairEntry[] }
  | { kind: 'refused'; reasons: Refusal[] };

export function analyzeDocument(input: string | unknown, ctx: LoadContext): LoadResult {
  // 1. JSON として読む
  let raw: unknown;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return {
        kind: 'refused',
        reasons: [{ code: 'notJson', message: 'JSON として読み込めません' }],
      };
    }
  } else {
    raw = input;
  }

  let doc: any;
  try {
    doc = structuredClone(raw);
  } catch {
    return {
      kind: 'refused',
      reasons: [{ code: 'notJson', message: 'JSON として読み込めません' }],
    };
  }

  // 2. 全体の確認
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      kind: 'refused',
      reasons: [{ code: 'notArekoko', message: 'アレココのファイルではありません' }],
    };
  }
  if (doc.app !== APP) {
    return {
      kind: 'refused',
      reasons: [{ code: 'notArekoko', message: 'アレココのファイルではありません' }],
    };
  }
  if (typeof doc.schemaVersion !== 'number' || !Number.isInteger(doc.schemaVersion)) {
    return {
      kind: 'refused',
      reasons: [{ code: 'schema', message: 'schemaVersion が整数ではありません', path: '/schemaVersion' }],
    };
  }
  if (doc.schemaVersion > SCHEMA_VERSION) {
    return {
      kind: 'refused',
      reasons: [{ code: 'newerVersion', message: '新しいバージョンのアレココで作成されたファイルです' }],
    };
  }
  if (doc.schemaVersion < 1) {
    return {
      kind: 'refused',
      reasons: [{ code: 'schema', message: 'schemaVersion は 1 以上である必要があります', path: '/schemaVersion' }],
    };
  }

  // 3. schema.json で検査する
  const schemaCheck = checkSchema(doc);
  if (schemaCheck.fatal.length > 0) {
    return {
      kind: 'refused',
      reasons: schemaCheck.fatal.map(f => ({
        code: 'schema',
        message: f.message,
        path: f.path,
      })),
    };
  }

  // 4. 既定値を補う（2.2）
  doc.membership = doc.membership ?? {};
  doc.membership.kuukans = doc.membership.kuukans ?? [];
  doc.membership.areas = doc.membership.areas ?? [];
  doc.membership.items = doc.membership.items ?? [];
  doc.membership.categories = doc.membership.categories ?? [];
  doc.membership.tags = doc.membership.tags ?? [];

  if (schemaCheck.dropDrawing) {
    doc.drawing = { kuukans: [], partitions: [], markers: [], items: [] };
  } else {
    doc.drawing = doc.drawing ?? {};
    if (schemaCheck.dropCollections.has('kuukans')) {
      doc.drawing.kuukans = [];
    } else {
      doc.drawing.kuukans = doc.drawing.kuukans ?? [];
    }
    if (schemaCheck.dropCollections.has('partitions')) {
      doc.drawing.partitions = [];
    } else {
      doc.drawing.partitions = doc.drawing.partitions ?? [];
    }
    if (schemaCheck.dropCollections.has('markers')) {
      doc.drawing.markers = [];
    } else {
      doc.drawing.markers = doc.drawing.markers ?? [];
    }
    if (schemaCheck.dropCollections.has('items')) {
      doc.drawing.items = [];
    } else {
      doc.drawing.items = doc.drawing.items ?? [];
    }
  }

  for (const k of doc.membership.kuukans) {
    k.owner = k.owner ?? null;
    k.areaLabel = k.areaLabel ?? DEFAULT_AREA_LABEL;
  }
  for (const a of doc.membership.areas) {
    a.parent = a.parent ?? null;
    a.order = a.order ?? 0;
  }
  for (const it of doc.membership.items) {
    it.category = it.category ?? null;
    it.tags = it.tags ?? [];
  }
  for (const c of doc.membership.categories) {
    c.parent = c.parent ?? null;
  }
  for (const m of doc.drawing.markers) {
    m.name = m.name ?? '';
    m.rotation = m.rotation ?? 0;
    m.notAPlace = m.notAPlace ?? false;
  }
  for (const di of doc.drawing.items) {
    di.rotation = di.rotation ?? 0;
  }

  const repairs: RepairEntry[] = [];
  const notices = new NoticeManager(ctx.now());

  // 5. IDを整える（4.3）
  // 形式違反で外れるマーカーは、IDの付け替えや重複の判定に入れない（4.5 の 1. で外す）。
  const droppedMarkers = schemaCheck.dropElements.get('markers') ?? new Set<number>();
  const markersForIds = (doc.drawing.markers as unknown[]).filter((_, i) => !droppedMarkers.has(i));
  const resolver = normalizeIds(doc.membership, markersForIds as ArekokoDocument['drawing']['markers'], ctx, notices, repairs);

  // 6. 所属の層の参照を直す（4.4）
  repairMembership(doc.membership, resolver, notices, repairs);

  // 7. 輪を調べる（4.6）
  const cycleRefusal = checkCycles(doc.membership);
  if (cycleRefusal) {
    return {
      kind: 'refused',
      reasons: [cycleRefusal],
    };
  }

  // 8. 描画の層を検査して、問題のある描画を外す（4.5）
  repairDrawing(doc.drawing, doc.membership, schemaCheck, resolver, notices, repairs);

  // 8.5. 保存済み検索条件（savedSearches）の ID・参照を解決・修復する
  if (Array.isArray(doc.savedSearches)) {
    repairSavedSearches(doc, resolver, ctx, repairs);
  }

  // 9. 修復メモを付ける（4.7） -> NoticeManager 経由で付加済み

  // 10. 最終の検査
  const violations = validateDocument(doc as ArekokoDocument);
  if (violations.length > 0) {
    throw new Error(`validateDocument failed: ${JSON.stringify(violations)}`);
  }

  // 11. 結果の返却
  if (repairs.length === 0) {
    return { kind: 'ok', doc: doc as ArekokoDocument };
  } else {
    return { kind: 'repair', doc: doc as ArekokoDocument, repairs };
  }
}

function repairSavedSearches(
  doc: ArekokoDocument,
  resolver: IdResolver,
  ctx: LoadContext,
  repairs: RepairEntry[],
): void {
  const list = doc.savedSearches;
  if (!list) return;

  const usedIds = new Set<Id>([
    NIL_ID,
    ...doc.membership.kuukans.map((k) => k.id),
    ...doc.membership.areas.map((a) => a.id),
    ...doc.membership.items.map((i) => i.id),
    ...doc.membership.categories.map((c) => c.id),
    ...doc.membership.tags.map((t) => t.id),
    ...doc.drawing.markers.map((m) => m.id),
  ]);
  const validKuukanOrArea = new Set<Id>([
    NIL_ID,
    ...doc.membership.kuukans.map((k) => k.id),
    ...doc.membership.areas.map((a) => a.id),
  ]);
  const validCategories = new Set<Id>(doc.membership.categories.map((c) => c.id));
  const validTags = new Set<Id>(doc.membership.tags.map((t) => t.id));

  function freshId(): Id {
    let id = ctx.newId();
    while (usedIds.has(id)) id = ctx.newId();
    usedIds.add(id);
    return id;
  }

  const repaired: SavedSearch[] = [];
  for (const s of list) {
    const trimmedName = typeof s.name === 'string' ? s.name.trim() : '';
    if (!trimmedName) {
      repairs.push({
        code: 'savedSearchRefMissing',
        message: '名前のない保存済み検索条件を取り除きます',
      });
      continue;
    }
    s.name = trimmedName;

    if (s.id === NIL_ID || !isUuidV7(s.id) || usedIds.has(s.id)) {
      const oldId = s.id;
      s.id = freshId();
      repairs.push({
        code: oldId === NIL_ID ? 'reservedId' : isUuidV7(oldId) ? 'duplicateId' : 'tempId',
        message: `保存した条件「${s.name}」のIDを新しいIDに付け替えます`,
      });
    } else {
      usedIds.add(s.id);
    }

    const q = s.query ?? {};
    if (typeof q.category === 'string') {
      const resolved = resolver.resolveWithKind(q.category, ['category']);
      if (resolved && validCategories.has(resolved)) {
        q.category = resolved;
      } else {
        delete q.category;
        repairs.push({
          code: 'savedSearchRefMissing',
          message: `保存した条件「${s.name}」から存在しないカテゴリ参照を取り除きます`,
        });
      }
    }

    if (q.tags && Array.isArray(q.tags.ids)) {
      const nextTagIds: Id[] = [];
      const seen = new Set<Id>();
      let droppedOrDup = false;
      for (const rawTagId of q.tags.ids) {
        const resolved = resolver.resolveWithKind(rawTagId, ['tag']);
        if (resolved && validTags.has(resolved)) {
          if (seen.has(resolved)) {
            droppedOrDup = true;
          } else {
            seen.add(resolved);
            nextTagIds.push(resolved);
          }
        } else {
          droppedOrDup = true;
        }
      }
      if (droppedOrDup) {
        repairs.push({
          code: 'savedSearchRefMissing',
          message: `保存した条件「${s.name}」から存在しないまたは重複したタグ参照を取り除きます`,
        });
      }
      if (nextTagIds.length > 0) {
        q.tags = { mode: q.tags.mode, ids: nextTagIds };
      } else {
        delete q.tags;
      }
    }

    if (typeof q.place === 'string') {
      const resolved = resolver.resolveWithKind(q.place, ['kuukan', 'area']);
      if (resolved && validKuukanOrArea.has(resolved)) {
        q.place = resolved;
      } else {
        delete q.place;
        repairs.push({
          code: 'savedSearchRefMissing',
          message: `保存した条件「${s.name}」から存在しない置き場参照を取り除きます`,
        });
      }
    }

    s.query = q;
    repaired.push(s);
  }

  if (repaired.length > 0) {
    doc.savedSearches = repaired;
  } else {
    delete doc.savedSearches;
  }
}
