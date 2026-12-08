// 共通差分パッチエンジン（外部AI・BYOK・MCP 共通）。
// フレームワーク非依存の純粋 TypeScript で実装する。

import { NIL_ID } from '../core/constants';
import { getIndexes } from '../core/indexes';
import { createCategory } from '../core/ops/categories';
import type { OpContext, OpResult } from '../core/ops/common';
import {
  addItem,
  addItemLot,
  adjustItemQty,
  deleteItems,
  moveItems,
} from '../core/ops/items';
import { createTag } from '../core/ops/tags';
import { displayName, formatPlacePath } from '../core/places';
import { isValidExpiryDate } from '../core/stock';
import type {
  ArekokoDocument,
  ExpiryDate,
  Id,
  ItemLot,
  ItemStock,
} from '../core/types';

export type PatchOp =
  | {
      id: string;
      kind: 'add';
      name: string;
      place: Id;
      categoryName?: string;
      tagNames?: string[];
      summary?: string;
      qty?: number;
      lots?: ItemLot[];
      stock?: ItemStock;
      warnDays?: number;
      reason: string;
      needsPlaceFix?: boolean;
    }
  | {
      id: string;
      kind: 'add-lot';
      targetItemId: Id;
      targetName: string;
      expiresAt: ExpiryDate;
      qty?: number;
      reason: string;
    }
  | {
      id: string;
      kind: 'adjust-qty';
      targetItemId: Id;
      targetName: string;
      delta: number;
      reason: string;
    }
  | {
      id: string;
      kind: 'move';
      targetItemId: Id;
      targetName: string;
      toPlace: Id;
      toPlaceLabel: string;
      reason: string;
      needsPlaceFix?: boolean;
    }
  | {
      id: string;
      kind: 'delete';
      targetItemId: Id;
      targetName: string;
      reason: string;
    };

export interface ParsedPatchResult {
  ops: PatchOp[];
  notes: string[];
  warnings: string[];
  error?: string;
}

function formatIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 外部 AI・BYOK 向けの自己完結プロンプトを生成する（URL 参照に頼らず 1 回で完結）。
 */
export function buildExternalAiPrompt(
  doc: ArekokoDocument,
  now: Date = new Date(),
  hintText?: string,
  defaultPlaceId?: Id,
): string {
  const placeLines: string[] = [];
  for (const k of doc.membership.kuukans) {
    const label = formatPlacePath(doc, k.id) || displayName(doc, k.id);
    placeLines.push(`- ${label} [${k.id}]`);
    for (const a of doc.membership.areas) {
      if (a.kuukan === k.id) {
        placeLines.push(`  - ${formatPlacePath(doc, a.id)} [${a.id}]`);
      }
    }
  }

  const indexes = getIndexes(doc);
  const hasValidDefaultPlace =
    Boolean(defaultPlaceId) &&
    defaultPlaceId !== NIL_ID &&
    (indexes.kuukanById.has(defaultPlaceId!) || indexes.areaById.has(defaultPlaceId!));
  const defaultPlaceRule = hasValidDefaultPlace
    ? `2. 置き場がメモに明記されていない場合は、現在開いている「${formatPlacePath(doc, defaultPlaceId!) || displayName(doc, defaultPlaceId!)} [${defaultPlaceId}]」を既定の置き場として使うこと。`
    : `2. 置き場が不明または当てはまらない場合は「未設定 [${NIL_ID}]」にすること。`;

  // 入力メモに現れる既存モノを最優先し、次に消耗品・期限管理中のモノを優先して最大 200 件を列挙
  const hintLower = (hintText ?? '').trim().toLowerCase();
  const scoreItem = (it: ArekokoDocument['membership']['items'][number]): number => {
    let score = (it.stock?.managed ? 2 : 0) + (it.lots && it.lots.length > 0 ? 1 : 0);
    if (hintLower && it.name.trim()) {
      const nameLower = it.name.trim().toLowerCase();
      if (hintLower.includes(nameLower)) score += 10;
    }
    return score;
  };
  const prioritized = [...doc.membership.items].sort((a, b) => scoreItem(b) - scoreItem(a));
  const MAX_PROMPT_ITEMS = 200;
  const itemLines = prioritized
    .slice(0, MAX_PROMPT_ITEMS)
    .map((it) => `- ${it.name} [${it.id}]`);

  const categories = doc.membership.categories.map((c) => c.name).join('、') || 'なし';
  const tags = doc.membership.tags.map((t) => t.name).join('、') || 'なし';

  return `今日の日付: ${formatIsoDate(now)}
以下のメモ・写真から、アレココの「差分パッチ JSON（{"patchVersion":1,"ops":[...]}）」だけを作成してください。

【ルール要点】
1. 既存のモノ（消耗品・備蓄など）に該当があれば新規作成せず既存 ID を再利用すること。
${defaultPlaceRule}
3. 数量が不明な場合は qty を省略すること（勝手に 1 と書かない）。
4. 期限は "YYYY-MM" または "YYYY-MM-DD" 形式で書くこと。

【現在の置き場一覧（経路 [ID]）】
${placeLines.join('\n')}

【既存のカテゴリ】${categories}
【既存のタグ】${tags}

【既存のモノ（一部・名前 [ID]）】
${itemLines.join('\n') || '（まだ登録なし）'}

【出力形式：全 5 操作の 1 行テンプレート（必要な操作だけ使用）】
- 新規追加: {"id":"op-1","kind":"add","name":"ツナ缶","place":"<置き場ID>","categoryName":"缶詰","tagNames":["防災"],"lots":[{"expiresAt":"2028-04","qty":3}],"stock":{"managed":true,"targetQty":3},"reason":"新規追加"}
- 別期限を追加: {"id":"op-2","kind":"add-lot","targetItemId":"<既存モノID>","targetName":"保存水","expiresAt":"2028-06","qty":6,"reason":"別期限の買い足し"}
- 数量を増減: {"id":"op-3","kind":"adjust-qty","targetItemId":"<既存モノID>","targetName":"単3電池","delta":-2,"reason":"2本消費（追加なら正の整数）"}
- 置き場移動: {"id":"op-4","kind":"move","targetItemId":"<既存モノID>","targetName":"懐中電灯","toPlace":"<移動先ID>","reason":"置き場変更"}
- 削除: {"id":"op-5","kind":"delete","targetItemId":"<既存モノID>","targetName":"古い薬","reason":"処分"}

【今回のメモ／写真の内容】
（ここに買い出しメモ・棚卸しメモ・レシート写真などを添えてください）`;
}

/**
 * テキスト中から JSON ブロックを抽出する（コードフェンスや前後説明文を除去）。
 */
export function extractJsonBlock(raw: string): {
  jsonText: string;
  strippedWrapper: boolean;
} {
  const trimmed = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) {
    return { jsonText: fence[1].trim(), strippedWrapper: true };
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const stripped = firstBrace > 0 || lastBrace < trimmed.length - 1;
    return {
      jsonText: trimmed.slice(firstBrace, lastBrace + 1),
      strippedWrapper: stripped,
    };
  }
  return { jsonText: trimmed, strippedWrapper: false };
}

function coerceInt(
  val: unknown,
  counter: { count: number },
): number | undefined {
  if (typeof val === 'number' && Number.isInteger(val)) return val;
  if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) {
    counter.count += 1;
    return Number(val.trim());
  }
  return undefined;
}

function asNonEmptyString(val: unknown): string | undefined {
  if (typeof val === 'string') {
    const t = val.trim();
    if (t.length > 0) return t;
  }
  return undefined;
}

/**
 * AI 出力で起こりやすい期限表記揺れを "YYYY-MM-DD" / "YYYY-MM" へ正規化する。
 * 例: "2026/12/12", "2026.12.12", "2026年12月12日", "2026-6-5", "2026-12-12T00:00:00Z"
 */
export function normalizeExpiryDate(raw: unknown): ExpiryDate | undefined {
  const s = asNonEmptyString(raw);
  if (!s) return undefined;
  if (isValidExpiryDate(s)) return s;

  // ISO 日時（YYYY-MM-DDT...）
  const isoPrefix = /^(\d{4}-\d{2}-\d{2})[T\s]/.exec(s);
  if (isoPrefix?.[1] && isValidExpiryDate(isoPrefix[1])) {
    return isoPrefix[1];
  }

  // YYYY/M/D, YYYY-M-D, YYYY.M.D, YYYY年M月D日
  const ymd = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(s);
  if (ymd) {
    const candidate = `${ymd[1]}-${ymd[2]!.padStart(2, '0')}-${ymd[3]!.padStart(2, '0')}`;
    return isValidExpiryDate(candidate) ? candidate : undefined;
  }

  // YYYY/M, YYYY-M, YYYY.M, YYYY年M月
  const ym = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*月?$/.exec(s);
  if (ym) {
    const candidate = `${ym[1]}-${ym[2]!.padStart(2, '0')}`;
    return isValidExpiryDate(candidate) ? candidate : undefined;
  }

  return undefined;
}

function pickRawExpiry(obj: Record<string, unknown>): unknown {
  return (
    obj.expiresAt ??
    obj.expiry ??
    obj.expiryDate ??
    obj.expirationDate ??
    obj.bestBefore ??
    obj.useBy ??
    obj.date
  );
}

/**
 * 外部 AI / BYOK が返したテキストを寛容にパース・正規化する。
 */
export function parsePatchText(
  doc: ArekokoDocument,
  rawText: string,
  defaultPlaceId?: Id,
): ParsedPatchResult {
  const notes: string[] = [];
  const warnings: string[] = [];
  const { jsonText, strippedWrapper } = extractJsonBlock(rawText);
  if (strippedWrapper) {
    notes.push('前後の説明文やコードブロックを自動で取り除きました');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      ops: [],
      notes,
      warnings,
      error: 'JSON 部分を読み取れませんでした。出力形式を確認してください。',
    };
  }

  const rawOps: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown> | null)?.ops)
      ? ((parsed as Record<string, unknown>).ops as unknown[])
      : [];

  if (rawOps.length === 0) {
    return {
      ops: [],
      notes,
      warnings,
      error: 'ops 配列が見つからないか空です。',
    };
  }

  const indexes = getIndexes(doc);
  const isValidPlace = (id: string): boolean =>
    indexes.kuukanById.has(id) || indexes.areaById.has(id);
  const resolvedDefaultPlace =
    defaultPlaceId && defaultPlaceId !== NIL_ID && isValidPlace(defaultPlaceId)
      ? defaultPlaceId
      : NIL_ID;

  const resolveItemId = (
    rawId: unknown,
    rawName: unknown,
  ): { id: Id; name: string } | null => {
    const candId = asNonEmptyString(rawId);
    if (candId && indexes.itemById.has(candId)) {
      const it = indexes.itemById.get(candId)!;
      return { id: it.id, name: it.name };
    }
    const candName = asNonEmptyString(rawName);
    if (candName) {
      const matches = doc.membership.items.filter((i) => i.name === candName);
      if (matches.length === 1) {
        return { id: matches[0]!.id, name: matches[0]!.name };
      }
    }
    return null;
  };

  const intCoerceCounter = { count: 0 };
  let placeFallbackCount = 0;
  let seq = 0;
  const ops: PatchOp[] = [];

  for (const raw of rawOps) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    seq += 1;
    const opId = asNonEmptyString(obj.id) ?? `op-${seq}`;
    const rawKind = asNonEmptyString(obj.kind) ?? '';
    const reason = asNonEmptyString(obj.reason) ?? '';

    // Gemini 実測の別名揺れ（kind: "update" + qtyDelta）を adjust-qty へ正規化
    const kind =
      rawKind === 'update' &&
      (obj.qtyDelta !== undefined || obj.delta !== undefined)
        ? 'adjust-qty'
        : rawKind;

    if (kind === 'add') {
      const name = asNonEmptyString(obj.name);
      if (!name) {
        warnings.push(`${opId}: 名前が空の追加操作をスキップしました`);
        continue;
      }

      const rawPlace =
        asNonEmptyString(obj.place) ??
        asNonEmptyString(obj.placeId) ??
        asNonEmptyString(obj.kuukanId);
      let place = resolvedDefaultPlace;
      let needsPlaceFix = false;
      if (rawPlace && rawPlace !== NIL_ID && isValidPlace(rawPlace)) {
        place = rawPlace;
      } else if (rawPlace && rawPlace !== NIL_ID) {
        place = resolvedDefaultPlace;
        needsPlaceFix = resolvedDefaultPlace === NIL_ID;
        placeFallbackCount += 1;
      }

      const rawCategory =
        asNonEmptyString(obj.categoryName) ?? asNonEmptyString(obj.category);
      let categoryName: string | undefined;
      if (rawCategory) {
        const byCatId = indexes.categoryById.get(rawCategory);
        if (byCatId) {
          categoryName = byCatId.name;
        } else if (UUID_PATTERN.test(rawCategory)) {
          warnings.push(`${name}: 未登録のカテゴリ ID「${rawCategory}」をスキップしました`);
        } else {
          categoryName = rawCategory;
        }
      }

      const rawTags = Array.isArray(obj.tagNames)
        ? obj.tagNames
        : Array.isArray(obj.tags)
          ? obj.tags
          : [];
      const tagNames: string[] = [];
      for (const rawTag of rawTags) {
        const clean = asNonEmptyString(rawTag);
        if (!clean) continue;
        const byTagId = indexes.tagById.get(clean);
        if (byTagId) {
          if (!tagNames.includes(byTagId.name)) tagNames.push(byTagId.name);
        } else if (UUID_PATTERN.test(clean)) {
          warnings.push(`${name}: 未登録のタグ ID「${clean}」をスキップしました`);
        } else if (!tagNames.includes(clean)) {
          tagNames.push(clean);
        }
      }

      const summary = asNonEmptyString(obj.summary);
      const qty = coerceInt(obj.qty, intCoerceCounter);
      let warnDays = coerceInt(obj.warnDays, intCoerceCounter);

      let lots: ItemLot[] | undefined;
      if (Array.isArray(obj.lots)) {
        const cleanedLots: ItemLot[] = [];
        for (const rawLot of obj.lots) {
          if (!rawLot || typeof rawLot !== 'object') continue;
          const lotObj = rawLot as Record<string, unknown>;
          const rawExp = pickRawExpiry(lotObj);
          const rawExpStr = asNonEmptyString(rawExp);
          const expiresAt = normalizeExpiryDate(rawExp);
          if (rawExpStr !== undefined && expiresAt === undefined) {
            warnings.push(
              `${name}: 不正な期限「${rawExpStr}」を除外しました`,
            );
            continue;
          }
          const lotQty = coerceInt(lotObj.qty ?? lotObj.quantity ?? lotObj.count, intCoerceCounter);
          const cleaned: ItemLot = {};
          if (expiresAt !== undefined) cleaned.expiresAt = expiresAt;
          if (lotQty !== undefined && lotQty >= 0) cleaned.qty = lotQty;
          if (cleaned.expiresAt !== undefined || cleaned.qty !== undefined) {
            cleanedLots.push(cleaned);
          }
        }
        if (cleanedLots.length > 0) lots = cleanedLots;
      }

      // AI が lots ではなくトップレベルに期限を出した場合も拾う
      const topRawExp = pickRawExpiry(obj);
      const topRawExpStr = asNonEmptyString(topRawExp);
      const topExpiresAt = normalizeExpiryDate(topRawExp);
      if (topRawExpStr !== undefined && topExpiresAt === undefined) {
        warnings.push(`${name}: 不正な期限「${topRawExpStr}」を除外しました`);
      } else if (topExpiresAt !== undefined) {
        if (!lots) {
          lots = [{ expiresAt: topExpiresAt, ...(qty !== undefined && qty >= 0 ? { qty } : {}) }];
        } else if (lots.every((l) => !l.expiresAt)) {
          lots = lots.map((l, idx) => (idx === 0 ? { ...l, expiresAt: topExpiresAt } : l));
        }
      }

      let stock: ItemStock | undefined;
      if (obj.stock && typeof obj.stock === 'object') {
        const sObj = obj.stock as Record<string, unknown>;
        const managed =
          typeof sObj.managed === 'boolean'
            ? sObj.managed
            : Boolean(sObj.enabled);
        if (managed) {
          stock = { managed: true };
          const targetQty = coerceInt(sObj.targetQty, intCoerceCounter);
          if (targetQty !== undefined && targetQty >= 0) {
            stock.targetQty = targetQty;
          }
          const sWarn = coerceInt(sObj.warnDays, intCoerceCounter);
          if (sWarn !== undefined && sWarn >= 1 && warnDays === undefined) {
            warnDays = sWarn;
          }
        }
      }

      const hasLotQty = Boolean(lots?.some((l) => typeof l.qty === 'number'));
      ops.push({
        id: opId,
        kind: 'add',
        name,
        place,
        ...(categoryName ? { categoryName } : {}),
        ...(tagNames.length > 0 ? { tagNames } : {}),
        ...(summary ? { summary } : {}),
        ...(!hasLotQty && qty !== undefined && qty >= 0 ? { qty } : {}),
        ...(lots ? { lots } : {}),
        ...(stock ? { stock } : {}),
        ...(warnDays !== undefined && warnDays >= 1 ? { warnDays } : {}),
        reason: reason || '新規追加',
        ...(needsPlaceFix ? { needsPlaceFix: true } : {}),
      });
      continue;
    }

    if (kind === 'add-lot') {
      const target = resolveItemId(
        obj.targetItemId ?? obj.itemId,
        obj.targetName ?? obj.name,
      );
      const rawExp = pickRawExpiry(obj);
      const rawExpStr = asNonEmptyString(rawExp);
      const expiresAt = normalizeExpiryDate(rawExp);
      if (!target) {
        warnings.push(`${opId}: 対象のモノが見つからず別期限追加をスキップしました`);
        continue;
      }
      if (!expiresAt) {
        warnings.push(
          `${target.name}: 期限「${rawExpStr ?? ''}」が不正なためスキップしました`,
        );
        continue;
      }
      const qty = coerceInt(obj.qty ?? obj.quantity ?? obj.count, intCoerceCounter);
      ops.push({
        id: opId,
        kind: 'add-lot',
        targetItemId: target.id,
        targetName: target.name,
        expiresAt,
        ...(qty !== undefined && qty >= 0 ? { qty } : {}),
        reason: reason || '別期限を追加',
      });
      continue;
    }

    if (kind === 'adjust-qty') {
      const target = resolveItemId(
        obj.targetItemId ?? obj.itemId,
        obj.targetName ?? obj.name,
      );
      const delta = coerceInt(obj.delta ?? obj.qtyDelta, intCoerceCounter);
      if (!target) {
        warnings.push(`${opId}: 対象のモノが見つからず数量更新をスキップしました`);
        continue;
      }
      if (delta === undefined || delta === 0) {
        warnings.push(`${target.name}: 有効な増減数がないためスキップしました`);
        continue;
      }
      ops.push({
        id: opId,
        kind: 'adjust-qty',
        targetItemId: target.id,
        targetName: target.name,
        delta,
        reason: reason || (delta > 0 ? `+${delta} 補充` : `${delta} 消費`),
      });
      continue;
    }

    if (kind === 'move') {
      const target = resolveItemId(
        obj.targetItemId ?? obj.itemId,
        obj.targetName ?? obj.name,
      );
      if (!target) {
        warnings.push(`${opId}: 対象のモノが見つからず移動をスキップしました`);
        continue;
      }
      const rawTo =
        asNonEmptyString(obj.toPlace) ??
        asNonEmptyString(obj.toPlaceId) ??
        asNonEmptyString(obj.toKuukanId);
      let toPlace = NIL_ID;
      let needsPlaceFix = false;
      if (rawTo && isValidPlace(rawTo)) {
        toPlace = rawTo;
      } else {
        toPlace = NIL_ID;
        needsPlaceFix = true;
        placeFallbackCount += 1;
      }
      ops.push({
        id: opId,
        kind: 'move',
        targetItemId: target.id,
        targetName: target.name,
        toPlace,
        toPlaceLabel: formatPlacePath(doc, toPlace) || '未設定',
        reason: reason || '置き場移動',
        ...(needsPlaceFix ? { needsPlaceFix: true } : {}),
      });
      continue;
    }

    if (kind === 'delete') {
      const target = resolveItemId(
        obj.targetItemId ?? obj.itemId,
        obj.targetName ?? obj.name,
      );
      if (!target) {
        warnings.push(`${opId}: 対象のモノが見つからず削除をスキップしました`);
        continue;
      }
      ops.push({
        id: opId,
        kind: 'delete',
        targetItemId: target.id,
        targetName: target.name,
        reason: reason || '削除',
      });
      continue;
    }

    warnings.push(`${opId}: 未対応の操作種別「${rawKind}」をスキップしました`);
  }

  if (intCoerceCounter.count > 0) {
    notes.push(
      `文字列になっていた数値（${intCoerceCounter.count}箇所）を自動補正しました`,
    );
  }
  if (placeFallbackCount > 0) {
    notes.push(
      `一致しない置き場 ID（${placeFallbackCount}件）を「未設定」に仮置きしました（編集から変更できます）`,
    );
  }

  if (ops.length === 0) {
    return {
      ops: [],
      notes,
      warnings,
      error: '反映できる有効な操作がありませんでした。',
    };
  }

  return { ops, notes, warnings };
}

/**
 * 承認されたパッチ操作一覧を既存の不変操作を通じて 1 回の変更として安全に適用する。
 */
export function applyPatchOps(
  doc: ArekokoDocument,
  ops: readonly PatchOp[],
  ctx: OpContext,
): OpResult {
  let current = doc;
  const movedSet = new Set<Id>();
  const createdIds: Id[] = [];

  for (const op of ops) {
    if (op.kind === 'add') {
      let categoryId: Id | null = null;
      if (op.categoryName) {
        const cleanCat = op.categoryName.trim();
        const existingCat =
          current.membership.categories.find((c) => c.id === cleanCat) ??
          current.membership.categories.find(
            (c) => c.name.trim().toLowerCase() === cleanCat.toLowerCase(),
          );
        if (existingCat) {
          categoryId = existingCat.id;
        } else if (cleanCat && !UUID_PATTERN.test(cleanCat)) {
          const catRes = createCategory(current, { name: cleanCat }, ctx);
          current = catRes.doc;
          categoryId = catRes.created[0] ?? null;
          createdIds.push(...catRes.created);
        }
      }

      const tagIds: Id[] = [];
      if (op.tagNames) {
        for (const tName of op.tagNames) {
          const cleanTag = tName.trim();
          if (!cleanTag) continue;
          const existingTag =
            current.membership.tags.find((t) => t.id === cleanTag) ??
            current.membership.tags.find(
              (t) => t.name.trim().toLowerCase() === cleanTag.toLowerCase(),
            );
          if (existingTag) {
            if (!tagIds.includes(existingTag.id)) tagIds.push(existingTag.id);
          } else if (!UUID_PATTERN.test(cleanTag)) {
            const tagRes = createTag(current, { name: cleanTag }, ctx);
            current = tagRes.doc;
            const createdTagId = tagRes.created[0];
            if (createdTagId) {
              tagIds.push(createdTagId);
              createdIds.push(createdTagId);
            }
          }
        }
      }

      const res = addItem(
        current,
        {
          name: op.name,
          place: op.place,
          category: categoryId,
          tags: tagIds,
          summary: op.summary,
          qty: op.qty,
          lots: op.lots,
          stock: op.stock,
          warnDays: op.warnDays,
        },
        ctx,
      );
      current = res.doc;
      createdIds.push(...res.created);
    } else if (op.kind === 'add-lot') {
      const res = addItemLot(
        current,
        op.targetItemId,
        {
          expiresAt: op.expiresAt,
          ...(op.qty !== undefined ? { qty: op.qty } : {}),
        },
        ctx,
      );
      current = res.doc;
    } else if (op.kind === 'adjust-qty') {
      const res = adjustItemQty(
        current,
        op.targetItemId,
        op.delta,
        undefined,
        ctx,
      );
      current = res.doc;
    } else if (op.kind === 'move') {
      const res = moveItems(current, [op.targetItemId], op.toPlace, ctx);
      current = res.doc;
      for (const m of res.moved) movedSet.add(m);
    } else if (op.kind === 'delete') {
      const res = deleteItems(current, [op.targetItemId], ctx);
      current = res.doc;
      for (const m of res.moved) movedSet.add(m);
    }
  }

  return {
    doc: current,
    moved: Array.from(movedSet),
    created: createdIds,
  };
}
