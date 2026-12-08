#!/usr/bin/env node
// Arekoko ローカル MCP サーバー（依存なし・stdio JSON-RPC 2.0）
// 使い方: node mcp/server.mjs /path/to/arekoko.json

import fs from 'node:fs';
import crypto from 'node:crypto';
import readline from 'node:readline';

const NIL_ID = '00000000-0000-0000-0000-000000000000';
const filePath = process.argv[2] || process.env.AREKOKO_FILE || '';

function uuidv7() {
  const bytes = crypto.randomBytes(16);
  const now = BigInt(Date.now());
  bytes[0] = Number((now >> 40n) & 0xffn);
  bytes[1] = Number((now >> 32n) & 0xffn);
  bytes[2] = Number((now >> 24n) & 0xffn);
  bytes[3] = Number((now >> 16n) & 0xffn);
  bytes[4] = Number((now >> 8n) & 0xffn);
  bytes[5] = Number(now & 0xffn);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function loadDoc() {
  if (!filePath) {
    throw new Error('arekoko.json のパスが指定されていません (argv[2] または AREKOKO_FILE)。');
  }
  if (!fs.existsSync(filePath)) {
    throw new Error(`データファイルが見つかりません: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  if (!raw.trim()) {
    throw new Error(
      `データファイルが空（0バイト）です: ${filePath}。アレココで文書を保存してから再実行してください。`,
    );
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`データファイルの JSON 解析に失敗しました (${filePath}): ${msg}`);
  }
}

function saveDoc(doc) {
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(doc), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function buildPlaceMap(doc) {
  const kuukanById = new Map((doc.membership?.kuukans || []).map((k) => [k.id, k]));
  const areaById = new Map((doc.membership?.areas || []).map((a) => [a.id, a]));
  const itemById = new Map((doc.membership?.items || []).map((i) => [i.id, i]));

  function formatPlace(id, seen = new Set()) {
    if (!id || id === NIL_ID) return '（未指定）';
    if (seen.has(id)) return id;
    const nextSeen = new Set(seen);
    nextSeen.add(id);

    const k = kuukanById.get(id);
    if (k) {
      if (k.owner) {
        const ownerItem = itemById.get(k.owner);
        const ownerName = ownerItem?.name || k.name || id;
        if (ownerItem?.place && ownerItem.place !== NIL_ID) {
          return `${formatPlace(ownerItem.place, nextSeen)} > ${ownerName}`;
        }
        return ownerName;
      }
      return k.name || id;
    }

    const area = areaById.get(id);
    if (area) {
      const parentId = area.parent || area.kuukan;
      if (parentId && parentId !== NIL_ID) {
        return `${formatPlace(parentId, nextSeen)} > ${area.name}`;
      }
      return area.name || id;
    }

    return id;
  }

  function isDescendantOrSelf(placeId, targetPlaceId, seen = new Set()) {
    if (!placeId || !targetPlaceId) return false;
    if (placeId === targetPlaceId) return true;
    if (placeId === NIL_ID || seen.has(placeId)) return false;
    const nextSeen = new Set(seen);
    nextSeen.add(placeId);

    const k = kuukanById.get(placeId);
    if (k && k.owner) {
      const ownerItem = itemById.get(k.owner);
      if (ownerItem?.place && ownerItem.place !== NIL_ID) {
        return isDescendantOrSelf(ownerItem.place, targetPlaceId, nextSeen);
      }
      return false;
    }

    const area = areaById.get(placeId);
    if (area) {
      const parentId = area.parent || area.kuukan;
      if (parentId && parentId !== NIL_ID) {
        return isDescendantOrSelf(parentId, targetPlaceId, nextSeen);
      }
    }
    return false;
  }

  function kuukanOfPlace(placeId) {
    if (!placeId || placeId === NIL_ID) return NIL_ID;
    const area = areaById.get(placeId);
    if (area) return area.kuukan;
    return placeId;
  }

  return { formatPlace, isDescendantOrSelf, kuukanOfPlace, kuukanById, areaById, itemById };
}

const DEFAULT_WARN_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const EXPIRY_PATTERN = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/;

function isValidExpiryDate(exp) {
  if (typeof exp !== 'string') return false;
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

function parseExpiryEndDate(expiresAt) {
  if (!isValidExpiryDate(expiresAt)) return null;
  const m = EXPIRY_PATTERN.exec(expiresAt);
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (m[3] === undefined) {
    return new Date(year, month, 0);
  }
  return new Date(year, month - 1, Number(m[3]));
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function daysUntilExpiry(exp, now = new Date()) {
  const end = parseExpiryEndDate(exp);
  if (!end) return null;
  return Math.round((startOfDay(end) - startOfDay(now)) / MS_PER_DAY);
}

function lotTime(lot) {
  if (!lot || typeof lot.expiresAt !== 'string') return Number.POSITIVE_INFINITY;
  const end = parseExpiryEndDate(lot.expiresAt);
  return end ? end.getTime() : Number.POSITIVE_INFINITY;
}

function sortLots(lots) {
  return lots
    .map((lot, index) => ({ lot, index }))
    .sort((a, b) => {
      const ta = lotTime(a.lot);
      const tb = lotTime(b.lot);
      if (ta === tb) return a.index - b.index;
      return ta < tb ? -1 : 1;
    })
    .map((e) => e.lot);
}

function hasLotQty(item) {
  return Array.isArray(item.lots) && item.lots.some((l) => typeof l.qty === 'number');
}

function getTotalQty(item) {
  if (hasLotQty(item)) {
    return item.lots.reduce((sum, l) => sum + (typeof l.qty === 'number' ? l.qty : 0), 0);
  }
  if (typeof item.qty === 'number') return item.qty;
  return item.stock?.managed ? 0 : null;
}

function getEarliestExpiry(item) {
  if (!Array.isArray(item.lots) || item.lots.length === 0) return null;
  const checkPositiveQty = hasLotQty(item);
  for (const lot of sortLots(item.lots)) {
    if (checkPositiveQty && (lot.qty ?? 0) <= 0) continue;
    if (typeof lot.expiresAt === 'string' && isValidExpiryDate(lot.expiresAt)) {
      return lot.expiresAt;
    }
  }
  return null;
}

function getEffectiveWarnDays(item, defaultWarnDays = DEFAULT_WARN_DAYS) {
  if (typeof item.warnDays === 'number') return item.warnDays;
  if (typeof item.stock?.warnDays === 'number') return item.stock.warnDays;
  return defaultWarnDays;
}

function getExpiryStatus(item, warnDays = DEFAULT_WARN_DAYS, now = new Date()) {
  const earliest = getEarliestExpiry(item);
  if (!earliest) return 'none';
  const diffDays = daysUntilExpiry(earliest, now);
  if (diffDays === null) return 'none';
  if (diffDays < 0) return 'expired';
  if (diffDays <= getEffectiveWarnDays(item, warnDays)) return 'soon';
  return 'ok';
}

function isStockLow(item) {
  if (!item.stock?.managed) return false;
  const qty = getTotalQty(item) ?? 0;
  if (qty <= 0) return true;
  if (typeof item.stock.targetQty === 'number' && qty < item.stock.targetQty) return true;
  return false;
}

function handleToolCall(name, args = {}) {
  const doc = loadDoc();
  const { formatPlace, isDescendantOrSelf, kuukanOfPlace, kuukanById, areaById } = buildPlaceMap(doc);

  if (name === 'list_places') {
    const places = [
      ...(doc.membership?.kuukans || []).map((k) => ({
        id: k.id,
        kind: 'kuukan',
        path: formatPlace(k.id),
        ...(k.owner ? { ownerItemId: k.owner } : {}),
      })),
      ...(doc.membership?.areas || []).map((a) => ({
        id: a.id,
        kind: 'area',
        path: formatPlace(a.id),
      })),
    ].sort((a, b) => {
      const cmp = a.path.localeCompare(b.path, 'ja', { numeric: true });
      if (cmp !== 0) return cmp;
      if (a.kind === b.kind) return a.id.localeCompare(b.id);
      return a.kind === 'kuukan' ? -1 : 1;
    });
    const categories = (doc.membership?.categories || []).map((c) => ({
      id: c.id,
      name: c.name,
      parent: c.parent ?? null,
    }));
    const tags = (doc.membership?.tags || []).map((t) => ({
      id: t.id,
      name: t.name,
    }));
    return { places, categories, tags };
  }

  if (name === 'search_items') {
    const q = String(args.query || '').trim().toLowerCase();
    const placeIdFilter = typeof args.placeId === 'string' ? args.placeId.trim() : '';
    const includeDescendants = args.includeDescendants !== false;
    const expiryFilter = args.expiry || 'all';
    const stockFilter = args.stock || 'all';
    const warnDays = typeof args.withinDays === 'number' ? args.withinDays : DEFAULT_WARN_DAYS;
    const rawOffset = typeof args.offset === 'number' && Number.isFinite(args.offset) ? Math.floor(args.offset) : 0;
    const offset = Math.max(0, rawOffset);
    const hasLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0;
    const limit = hasLimit ? Math.floor(args.limit) : null;
    const catById = new Map((doc.membership?.categories || []).map((c) => [c.id, c.name]));
    const tagById = new Map((doc.membership?.tags || []).map((t) => [t.id, t.name]));

    const items = (doc.membership?.items || []).filter((it) => {
      if (placeIdFilter) {
        const matchedPlace = includeDescendants
          ? isDescendantOrSelf(it.place, placeIdFilter)
          : it.place === placeIdFilter;
        if (!matchedPlace) return false;
      }
      if (q) {
        const hay = [
          it.name,
          it.summary || '',
          formatPlace(it.place),
          it.category ? catById.get(it.category) || '' : '',
          ...(it.tags || []).map((tid) => tagById.get(tid) || ''),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (expiryFilter !== 'all') {
        const st = getExpiryStatus(it, warnDays);
        if (expiryFilter === 'expired' && st !== 'expired') return false;
        if (expiryFilter === 'soon' && st !== 'soon') return false;
        if (expiryFilter === 'expired-or-soon' && st !== 'expired' && st !== 'soon') return false;
      }
      if (stockFilter !== 'all') {
        const qty = getTotalQty(it);
        if (stockFilter === 'managed' && !it.stock?.managed) return false;
        if (stockFilter === 'low' && !isStockLow(it)) return false;
        if (stockFilter === 'out' && !(it.stock?.managed && (qty ?? 0) <= 0)) return false;
      }
      return true;
    });

    const total = items.length;
    const sliced = limit !== null ? items.slice(offset, offset + limit) : items.slice(offset);
    const hasMore = offset + sliced.length < total;

    return {
      total,
      count: sliced.length,
      offset,
      ...(limit !== null ? { limit } : {}),
      hasMore,
      items: sliced.map((it) => ({
        id: it.id,
        name: it.name,
        placeId: it.place,
        place: formatPlace(it.place),
        category: it.category ? catById.get(it.category) || null : null,
        tags: (it.tags || []).map((tid) => tagById.get(tid)).filter(Boolean),
        qty: getTotalQty(it),
        earliestExpiry: getEarliestExpiry(it),
        lots: Array.isArray(it.lots) && it.lots.length > 0 ? it.lots : [],
        stock: it.stock || null,
        warnDays: typeof it.warnDays === 'number' ? it.warnDays : null,
        summary: it.summary || '',
      })),
    };
  }

  if (name === 'check_expiring') {
    const withinDays = typeof args.withinDays === 'number' ? args.withinDays : DEFAULT_WARN_DAYS;
    const expired = [];
    const soon = [];
    const lowStock = [];
    for (const it of doc.membership?.items || []) {
      const st = getExpiryStatus(it, withinDays);
      const row = {
        id: it.id,
        name: it.name,
        place: formatPlace(it.place),
        earliestExpiry: getEarliestExpiry(it),
        qty: getTotalQty(it),
      };
      if (st === 'expired') expired.push(row);
      else if (st === 'soon') soon.push(row);
      if (isStockLow(it)) lowStock.push(row);
    }
    return { withinDays, expired, soon, lowStock };
  }

  if (name === 'apply_patch') {
    const ops = Array.isArray(args.ops) ? args.ops : [];
    const nowIso = new Date().toISOString();
    doc.membership = doc.membership || { kuukans: [], areas: [], items: [], categories: [], tags: [] };
    doc.membership.categories = doc.membership.categories || [];
    doc.membership.tags = doc.membership.tags || [];
    doc.membership.items = doc.membership.items || [];

    const itemsById = new Map(doc.membership.items.map((it) => [it.id, it]));
    const ownedKuukanByItemId = new Map(
      (doc.membership.kuukans || []).filter((k) => k.owner).map((k) => [k.owner, k]),
    );
    let applied = 0;
    const createdIds = [];
    const created = [];
    const errors = [];

    for (let idx = 0; idx < ops.length; idx++) {
      const op = ops[idx];
      if (!op || typeof op !== 'object') {
        errors.push(`ops[${idx}]: オブジェクトではありません`);
        continue;
      }
      if (op.kind === 'add') {
        if (!op.name || !String(op.name).trim()) {
          errors.push(`ops[${idx}]: add には name が必要です`);
          continue;
        }
        const rawPlace = typeof op.place === 'string' ? op.place.trim() : '';
        let placeId = NIL_ID;
        if (rawPlace && rawPlace !== NIL_ID) {
          if (!kuukanById.has(rawPlace) && !areaById.has(rawPlace)) {
            errors.push(
              `ops[${idx}]: 指定された place (${rawPlace}) が見つかりません。list_places で取得した有効な id を指定するか省略してください`,
            );
            continue;
          }
          placeId = rawPlace;
        }
        if (op.qty !== undefined && (!Number.isInteger(op.qty) || op.qty < 0)) {
          errors.push(`ops[${idx}]: qty (${String(op.qty)}) は 0 以上の整数である必要があります`);
          continue;
        }
        if (op.warnDays !== undefined && (!Number.isInteger(op.warnDays) || op.warnDays < 1)) {
          errors.push(`ops[${idx}]: warnDays (${String(op.warnDays)}) は 1 以上の整数である必要があります`);
          continue;
        }
        if (op.stock && typeof op.stock === 'object') {
          if (
            op.stock.targetQty !== undefined &&
            (!Number.isInteger(op.stock.targetQty) || op.stock.targetQty < 0)
          ) {
            errors.push(
              `ops[${idx}]: stock.targetQty (${String(op.stock.targetQty)}) は 0 以上の整数である必要があります`,
            );
            continue;
          }
          if (
            op.stock.warnDays !== undefined &&
            (!Number.isInteger(op.stock.warnDays) || op.stock.warnDays < 1)
          ) {
            errors.push(
              `ops[${idx}]: stock.warnDays (${String(op.stock.warnDays)}) は 1 以上の整数である必要があります`,
            );
            continue;
          }
        }
        let normalizedLots = null;
        if (Array.isArray(op.lots) && op.lots.length > 0) {
          let lotError = null;
          const mapped = [];
          for (let li = 0; li < op.lots.length; li++) {
            const l = op.lots[li];
            const exp = l && typeof l.expiresAt === 'string' ? l.expiresAt.trim() : '';
            if (!isValidExpiryDate(exp)) {
              lotError = `ops[${idx}].lots[${li}]: expiresAt (${String(l?.expiresAt)}) は YYYY-MM または YYYY-MM-DD の実在する日付である必要があります`;
              break;
            }
            if (l.qty !== undefined && (!Number.isInteger(l.qty) || l.qty < 0)) {
              lotError = `ops[${idx}].lots[${li}]: qty (${String(l.qty)}) は 0 以上の整数である必要があります`;
              break;
            }
            mapped.push({
              expiresAt: exp,
              ...(typeof l.qty === 'number' ? { qty: l.qty } : {}),
            });
          }
          if (lotError) {
            errors.push(lotError);
            continue;
          }
          normalizedLots = sortLots(mapped);
        }
        let catId = null;
        if (op.categoryName) {
          const cleanCat = String(op.categoryName).trim();
          const existingCat = doc.membership.categories.find(
            (c) => c.id === cleanCat || c.name.toLowerCase() === cleanCat.toLowerCase(),
          );
          if (existingCat) {
            catId = existingCat.id;
          } else if (cleanCat) {
            catId = uuidv7();
            doc.membership.categories.push({
              id: catId,
              name: cleanCat,
              parent: null,
            });
          }
        }
        const tagIds = [];
        if (Array.isArray(op.tagNames)) {
          for (const tn of op.tagNames) {
            const clean = String(tn).trim();
            if (!clean) continue;
            const existingTag = doc.membership.tags.find(
              (t) => t.id === clean || t.name.toLowerCase() === clean.toLowerCase(),
            );
            if (existingTag) {
              if (!tagIds.includes(existingTag.id)) tagIds.push(existingTag.id);
            } else {
              const tid = uuidv7();
              doc.membership.tags.push({ id: tid, name: clean });
              tagIds.push(tid);
            }
          }
        }
        const item = {
          id: uuidv7(),
          name: String(op.name).trim(),
          place: placeId,
          category: catId,
          tags: tagIds,
          updatedAt: nowIso,
        };
        if (typeof op.summary === 'string' && op.summary.trim()) {
          item.summary = op.summary.trim();
        }
        if (normalizedLots) {
          item.lots = normalizedLots;
        }
        const itemHasLotQty = !!item.lots && item.lots.some((l) => typeof l.qty === 'number');
        if (!itemHasLotQty && typeof op.qty === 'number') {
          item.qty = op.qty;
        }
        let effectiveWarnDays = typeof op.warnDays === 'number' ? op.warnDays : undefined;
        if (op.stock && typeof op.stock === 'object') {
          item.stock = {
            managed: Boolean(op.stock.managed),
            ...(typeof op.stock.targetQty === 'number' ? { targetQty: op.stock.targetQty } : {}),
          };
          if (effectiveWarnDays === undefined && typeof op.stock.warnDays === 'number') {
            effectiveWarnDays = op.stock.warnDays;
          }
        }
        if (effectiveWarnDays !== undefined) item.warnDays = effectiveWarnDays;
        doc.membership.items.push(item);
        itemsById.set(item.id, item);
        createdIds.push(item.id);
        created.push({
          id: item.id,
          name: item.name,
          placeId: item.place,
          place: formatPlace(item.place),
        });
        applied++;
      } else if (op.kind === 'add-lot') {
        const it = itemsById.get(op.targetItemId);
        const exp = typeof op.expiresAt === 'string' ? op.expiresAt.trim() : '';
        if (!it || !isValidExpiryDate(exp)) {
          errors.push(
            `ops[${idx}]: add-lot には有効な targetItemId と YYYY-MM / YYYY-MM-DD 形式の expiresAt が必要です`,
          );
          continue;
        }
        if (op.qty !== undefined && (!Number.isInteger(op.qty) || op.qty < 0)) {
          errors.push(`ops[${idx}]: add-lot の qty (${String(op.qty)}) は 0 以上の整数である必要があります`);
          continue;
        }
        const lots = Array.isArray(it.lots) ? it.lots.map((l) => ({ ...l })) : [];
        const existingLot =
          typeof op.qty === 'number'
            ? lots.find((l) => l.expiresAt === exp && typeof l.qty === 'number')
            : undefined;
        if (existingLot && typeof op.qty === 'number') {
          existingLot.qty += op.qty;
        } else {
          lots.push({
            expiresAt: exp,
            ...(typeof op.qty === 'number' ? { qty: op.qty } : {}),
          });
        }
        it.lots = sortLots(lots);
        if (it.lots.some((l) => typeof l.qty === 'number')) {
          delete it.qty;
        }
        it.updatedAt = nowIso;
        applied++;
      } else if (op.kind === 'adjust-qty') {
        const it = itemsById.get(op.targetItemId);
        const delta = op.delta;
        if (!it || !Number.isInteger(delta) || delta === 0) {
          errors.push(`ops[${idx}]: adjust-qty には有効な targetItemId と 0 以外の整数 delta が必要です`);
          continue;
        }
        const useLots =
          Array.isArray(it.lots) &&
          it.lots.length > 0 &&
          (hasLotQty(it) || Boolean(it.stock?.managed));
        if (useLots) {
          const sorted = sortLots(it.lots.map((l) => ({ ...l })));
          if (delta > 0) {
            const target = sorted[sorted.length - 1];
            target.qty = (typeof target.qty === 'number' ? target.qty : 0) + delta;
            it.lots = sortLots(sorted);
            delete it.qty;
          } else {
            // FEFO（期限の早い順）で消費
            let remaining = Math.abs(delta);
            const nextLots = [];
            for (const lot of sorted) {
              const cur = typeof lot.qty === 'number' ? lot.qty : 0;
              if (remaining > 0 && cur > 0) {
                const take = Math.min(cur, remaining);
                remaining -= take;
                const after = cur - take;
                if (after > 0) nextLots.push({ ...lot, qty: after });
              } else if (cur > 0 || lot.qty === undefined) {
                nextLots.push(lot);
              }
            }
            if (nextLots.length === 0) {
              delete it.lots;
              it.qty = 0;
            } else {
              it.lots = nextLots;
              delete it.qty;
            }
          }
        } else {
          const cur = typeof it.qty === 'number' ? it.qty : 0;
          it.qty = Math.max(0, cur + delta);
        }
        it.updatedAt = nowIso;
        applied++;
      } else if (op.kind === 'move') {
        const it = itemsById.get(op.targetItemId);
        if (!it || !op.toPlace || (!kuukanById.has(op.toPlace) && !areaById.has(op.toPlace))) {
          errors.push(`ops[${idx}]: move には有効な targetItemId と toPlace が必要です`);
          continue;
        }
        const ownedKuukan = ownedKuukanByItemId.get(it.id);
        if (ownedKuukan && isDescendantOrSelf(op.toPlace, ownedKuukan.id)) {
          errors.push(
            `ops[${idx}]: 収納アイテム (${it.id}) を自分自身の内部空間または子孫エリアへ移動することはできません`,
          );
          continue;
        }
        const prevKuukan = kuukanOfPlace(it.place);
        const nextKuukan = kuukanOfPlace(op.toPlace);
        if (prevKuukan !== nextKuukan && Array.isArray(doc.drawing?.items)) {
          doc.drawing.items = doc.drawing.items.filter((d) => d.item !== it.id);
        }
        it.place = op.toPlace;
        it.updatedAt = nowIso;
        applied++;
      } else if (op.kind === 'delete') {
        const idxItem = doc.membership.items.findIndex((x) => x.id === op.targetItemId);
        if (idxItem < 0) {
          errors.push(`ops[${idx}]: delete 対象の targetItemId が見つかりません`);
          continue;
        }
        if (ownedKuukanByItemId.has(op.targetItemId)) {
          errors.push(
            `ops[${idx}]: 対象アイテム (${op.targetItemId}) は内部空間を持つ収納アイテムのため、安全上 MCP の delete では削除できません（アレココ本体から操作してください）`,
          );
          continue;
        }
        doc.membership.items.splice(idxItem, 1);
        if (Array.isArray(doc.drawing?.items)) {
          doc.drawing.items = doc.drawing.items.filter((d) => d.item !== op.targetItemId);
        }
        itemsById.delete(op.targetItemId);
        applied++;
      } else {
        errors.push(
          `ops[${idx}]: 未知または未指定の kind (${String(op.kind)}) です。"add" | "add-lot" | "adjust-qty" | "move" | "delete" を指定してください`,
        );
      }
    }

    if (applied === 0) {
      if (errors.length > 0) {
        throw new Error(`apply_patch の適用に失敗しました: ${errors.join(' / ')}`);
      }
      return {
        applied: 0,
        createdIds: [],
        created: [],
      };
    }

    saveDoc(doc);
    return {
      applied,
      createdIds,
      created,
      ...(errors.length > 0 ? { warnings: errors } : {}),
    };
  }

  throw new Error(`未知のツールです: ${name}`);
}

const TOOLS = [
  {
    name: 'list_places',
    description:
      '登録されている空間（kuukan）・エリア（area）・カテゴリ・タグの一覧を階層パス順で返します。棚やボックスなどの収納アイテムの内部空間も kind="kuukan"（ownerItemId 付き）として含まれます。返却: { places: [{ id, kind, path, ownerItemId? }], categories: [{ id, name, parent }], tags: [{ id, name }] }。apply_patch の place / toPlace / categoryName / tagNames 指定前に参照してください。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'search_items',
    description:
      '持ち物を検索します。引数省略または query 空文字で全件対象。placeId で置き場（既定で配下の子エリア・子収納を含む）絞り込み、limit / offset でページネーション可能です。返却: { total, count, offset, limit?, hasMore, items: [{ id, name, placeId, place, category, tags, qty, earliestExpiry, lots, stock, warnDays, summary }] }。apply_patch の targetItemId にはここで取得した id を使います。',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '部分一致キーワード（名前・概要・メモ・置き場パス・カテゴリ名・タグ名を対象）。省略または空文字で全件。',
        },
        placeId: {
          type: 'string',
          description: '置き場 ID（list_places の id）で絞り込みます。既定で配下の子エリア・子収納も含みます。',
        },
        includeDescendants: {
          type: 'boolean',
          description: 'placeId 指定時に配下の子エリア・子収納を含めるか（既定: true）。false で直下のみ。',
        },
        expiry: {
          type: 'string',
          enum: ['all', 'expired', 'soon', 'expired-or-soon'],
          description: '期限状態フィルタ（既定: "all"）。"expired"=期限切れ、"soon"=withinDays以内、"expired-or-soon"=両方。',
        },
        stock: {
          type: 'string',
          enum: ['all', 'low', 'out', 'managed'],
          description: 'ストック状態フィルタ（既定: "all"）。"managed"=管理対象すべて、"low"=目標数未満または在庫0、"out"=在庫0。',
        },
        withinDays: {
          type: 'number',
          description: 'expiry="soon" / "expired-or-soon" 判定に使う日数（既定: 30）。',
        },
        limit: {
          type: 'number',
          description: '返却件数の上限（1以上の整数）。省略時は全件返却。',
        },
        offset: {
          type: 'number',
          description: 'ページネーション開始位置（0以上の整数、既定: 0）。',
        },
      },
    },
  },
  {
    name: 'check_expiring',
    description:
      '期限切れ（expired）・期限間近（soon）・ストック不足（lowStock）の持ち物をまとめて返します。返却: { withinDays, expired, soon, lowStock }（各要素は { id, name, place, earliestExpiry, qty }）。',
    inputSchema: {
      type: 'object',
      properties: {
        withinDays: {
          type: 'number',
          description: '何日以内の期限を「期限間近（soon）」とするか（既定: 30）。',
        },
      },
    },
  },
  {
    name: 'apply_patch',
    description:
      'Arekoko JSON ファイルへ差分パッチ配列 ops を適用して保存します。操作は kind で指定: "add"（新規追加: name, place?, qty?, summary?, categoryName?, tagNames?, lots?, stock?, warnDays?）、"add-lot"（別期限ロット追加: targetItemId, expiresAt, qty?）、"adjust-qty"（数量増減: targetItemId, delta）、"move"（置き場移動: targetItemId, toPlace）、"delete"（削除: targetItemId）。仕様: (1) add で lots（数量付き）と qty を同時指定した場合は lots 合計が優先され qty は無視されます。(2) add の place を省略すると未設定（NIL_ID）になりますが、存在しない ID を明示指定した場合はエラーになります。(3) 内部空間を持つ収納アイテム（棚・ボックス等）の delete および自身の子孫への循環 move はエラーで拒否されます。(4) 一部 ops のみ成功した場合は warnings 付きで保存、全件失敗時は保存せずエラーを返します。返却: { applied, createdIds, created, warnings? }。',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        ops: {
          type: 'array',
          description: '適用する操作の配列。先頭から順に適用されます。',
          items: {
            type: 'object',
            required: ['kind'],
            properties: {
              kind: {
                type: 'string',
                enum: ['add', 'add-lot', 'adjust-qty', 'move', 'delete'],
                description: '操作種別。',
              },
              name: {
                type: 'string',
                description: '[add 必須] 追加する持ち物の名前。',
              },
              place: {
                type: 'string',
                description: '[add 任意] 置き場の ID（list_places の id）。省略時は未設定（NIL_ID）。存在しない ID の指定はエラー。',
              },
              summary: {
                type: 'string',
                description: '[add 任意] ひとこと概要。',
              },
              categoryName: {
                type: 'string',
                description: '[add 任意] カテゴリ名（既存名は list_places.categories を参照。未登録なら自動作成）。',
              },
              tagNames: {
                type: 'array',
                items: { type: 'string' },
                description: '[add 任意] タグ名の配列（既存名は list_places.tags を参照。未登録なら自動作成）。',
              },
              qty: {
                type: 'integer',
                description: '[add / add-lot 任意] 個数（0以上の整数。不明なら省略）。add で数量付き lots と同時指定した場合は lots 側が優先。',
              },
              lots: {
                type: 'array',
                description: '[add 任意] 期限ロット配列。各要素は { expiresAt: "YYYY-MM"|"YYYY-MM-DD", qty? }。期限昇順に整列されます。',
                items: {
                  type: 'object',
                  required: ['expiresAt'],
                  properties: {
                    expiresAt: { type: 'string', description: '期限（実在する YYYY-MM または YYYY-MM-DD）。' },
                    qty: { type: 'integer', description: 'このロットの個数（0以上の整数。省略可）。' },
                  },
                },
              },
              stock: {
                type: 'object',
                description: '[add 任意] ローリングストック管理設定 { managed: boolean, targetQty?: number }。',
                properties: {
                  managed: { type: 'boolean' },
                  targetQty: { type: 'integer' },
                },
              },
              warnDays: {
                type: 'integer',
                description: '[add 任意] 期限警告の個別日数（1以上の整数）。',
              },
              targetItemId: {
                type: 'string',
                description: '[add-lot / adjust-qty / move / delete 必須] 対象持ち物の ID（search_items の id または apply_patch の createdIds）。収納アイテムの delete は不可。',
              },
              expiresAt: {
                type: 'string',
                description: '[add-lot 必須] 追加する期限（実在する YYYY-MM または YYYY-MM-DD）。',
              },
              delta: {
                type: 'integer',
                description: '[adjust-qty 必須] 増減数（0以外の整数。正で補充、負で消費。ロットあり時は FEFO で消費）。',
              },
              toPlace: {
                type: 'string',
                description: '[move 必須] 移動先の空間またはエリア ID（list_places の id）。',
              },
            },
          },
        },
      },
    },
  },
];

const SERVER_INSTRUCTIONS =
  'Arekoko の持ち物 JSON を操作する MCP サーバーです。置き場 ID・既存カテゴリ・既存タグを確認したい場合は最初に list_places を呼んでください。既存アイテムの検索や絞り込み（placeId / limit / offset 対応）は search_items を使い、apply_patch で追加した場合は返却の createdIds / created から作成済み ID を直接取得できます。';

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function handleMessage(req) {
  const hasId = req && Object.prototype.hasOwnProperty.call(req, 'id');
  const id = req?.id;

  try {
    switch (req?.method) {
      case 'initialize': {
        const clientVersion =
          typeof req.params?.protocolVersion === 'string' && req.params.protocolVersion.trim()
            ? req.params.protocolVersion
            : '2024-11-05';
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: clientVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'arekoko-mcp', version: '1.0.0' },
            instructions: SERVER_INSTRUCTIONS,
          },
        });
        return;
      }

      case 'notifications/initialized':
        return;

      case 'ping':
        if (hasId) send({ jsonrpc: '2.0', id, result: {} });
        return;

      case 'tools/list':
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;

      case 'tools/call': {
        const toolName = req.params?.name;
        const toolArgs = req.params?.arguments ?? {};
        const data = handleToolCall(toolName, toolArgs);
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data) }],
          },
        });
        return;
      }

      default:
        if (hasId) {
          send({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${req?.method}` },
          });
        }
    }
  } catch (err) {
    if (hasId) {
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleMessage(parsed);
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
    });
  }
});
