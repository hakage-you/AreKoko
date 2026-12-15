// @ts-nocheck
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import { addItem } from '../../src/core/ops/items';
import { createKuukan } from '../../src/core/ops/kuukans';
import { sampleDocument } from '../../src/core/sample';
import { validateDocument } from '../../src/core/validate';
import { createBaseDoc, createTestContext } from '../helpers/ctx';

function relativeDateString(daysFromToday: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromToday);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createTempDocFile() {
  const ctx = createTestContext({ now: '2026-12-08T10:00:00.000Z', startCount: 1 });
  let doc = createBaseDoc();
  const k1 = createKuukan(doc, { name: 'パントリー', areaLabel: '段' }, ctx);
  doc = k1.doc;
  const pantryId = k1.created[0]!;

  const k2 = createKuukan(doc, { name: 'キッチン', areaLabel: '棚' }, ctx);
  doc = k2.doc;
  const kitchenId = k2.created[0]!;

  const r1 = addItem(
    doc,
    {
      name: '保存水',
      place: pantryId,
      lots: [{ expiresAt: relativeDateString(5), qty: 3 }],
      stock: { managed: true, targetQty: 6, unit: '本' },
    },
    ctx,
  );
  doc = r1.doc;
  const waterId = r1.created[0]!;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arekoko-mcp-'));
  const filePath = path.join(dir, 'arekoko.json');
  fs.writeFileSync(filePath, JSON.stringify(doc), 'utf8');
  return { dir, filePath, pantryId, kitchenId, waterId };
}

class McpClient {
  private proc: ChildProcessWithoutNullStreams;
  private pending = new Map<number, (msg: Record<string, unknown>) => void>();
  private nullIdResolvers: Array<(msg: Record<string, unknown>) => void> = [];
  private nextId = 1;

  constructor(filePath: string) {
    const serverPath = path.resolve(process.cwd(), 'mcp/server.mjs');
    this.proc = spawn(process.execPath, [serverPath, filePath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as Record<string, unknown>;
      const id = msg.id as number | null | undefined;
      if (typeof id === 'number' && this.pending.has(id)) {
        const resolve = this.pending.get(id)!;
        this.pending.delete(id);
        resolve(msg);
      } else if (id === null && this.nullIdResolvers.length > 0) {
        const resolve = this.nullIdResolvers.shift()!;
        resolve(msg);
      }
    });
  }

  sendRaw(rawLine: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('MCP raw timeout'));
      }, 5000);
      this.nullIdResolvers.push((msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.proc.stdin.write(`${rawLine}\n`);
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timeout: ${method}`));
      }, 5000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  close() {
    this.proc.kill();
  }
}

describe('mcp/server.mjs', () => {
  const tempDirs: string[] = [];
  const clients: McpClient[] = [];

  afterEach(() => {
    for (const c of clients.splice(0)) c.close();
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('initialize / tools/list / read tools / apply_patch を stdio 経由で処理し有効な JSON を保存する', async () => {
    const { dir, filePath, pantryId, kitchenId, waterId } = createTempDocFile();
    tempDirs.push(dir);

    const client = new McpClient(filePath);
    clients.push(client);

    const initRes = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'vitest', version: '1.0.0' },
    });
    expect((initRes.result as { protocolVersion: string }).protocolVersion).toBe('2025-03-26');
    expect((initRes.result as { serverInfo: { name: string } }).serverInfo.name).toBe('arekoko-mcp');

    const listRes = await client.request('tools/list');
    const toolsList = (
      listRes.result as {
        tools: Array<{
          name: string;
          inputSchema: { properties?: { ops?: { items?: { properties?: Record<string, unknown> } } } };
        }>;
      }
    ).tools;
    expect(toolsList.map((t) => t.name)).toEqual([
      'list_places',
      'search_items',
      'check_expiring',
      'apply_patch',
    ]);
    const applyPatchSchema = toolsList.find((t) => t.name === 'apply_patch')!.inputSchema;
    expect(applyPatchSchema.properties?.ops?.items?.properties).toHaveProperty('kind');
    expect(applyPatchSchema.properties?.ops?.items?.properties).toHaveProperty('targetItemId');
    expect(applyPatchSchema.properties?.ops?.items?.properties).toHaveProperty('toPlace');

    const placesRes = await client.request('tools/call', { name: 'list_places', arguments: {} });
    const placesJson = JSON.parse(
      (placesRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { places: Array<{ id: string; path: string }> };
    expect(placesJson.places.some((p) => p.id === pantryId && p.path === 'パントリー')).toBe(true);

    const expiringRes = await client.request('tools/call', {
      name: 'check_expiring',
      arguments: { withinDays: 30 },
    });
    const expiringJson = JSON.parse(
      (expiringRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { lowStock: Array<{ id: string }> };
    expect(expiringJson.lowStock.some((x) => x.id === waterId)).toBe(true);

    const patchRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [
          {
            kind: 'add',
            name: '単3電池',
            place: pantryId,
            categoryName: '日用品',
            tagNames: ['防災'],
            qty: 8,
            stock: { managed: true, targetQty: 12, unit: '本' },
          },
          {
            kind: 'add-lot',
            targetItemId: waterId,
            expiresAt: '2027-06',
            qty: 2,
          },
          {
            kind: 'adjust-qty',
            targetItemId: waterId,
            delta: -1,
          },
          {
            kind: 'move',
            targetItemId: waterId,
            toPlace: kitchenId,
          },
        ],
      },
    });
    const patchJson = JSON.parse(
      (patchRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { applied: number; createdIds: string[] };
    expect(patchJson.applied).toBe(4);
    expect(patchJson.createdIds).toHaveLength(1);

    const savedRaw = fs.readFileSync(filePath, 'utf8');
    expect(savedRaw.includes('\n')).toBe(false);
    const savedDoc = JSON.parse(savedRaw);
    const validation = validateDocument(savedDoc);
    expect(validation).toEqual([]);
    // スキーマ外フィールド（meta / notes / extra / createdAt / category.order / stock.unit）が混入していないこと
    expect(savedDoc.meta).toBeUndefined();
    const addedBattery = savedDoc.membership.items.find(
      (it: { name: string }) => it.name === '単3電池',
    );
    expect(addedBattery.notes).toBeUndefined();
    expect(addedBattery.extra).toBeUndefined();
    expect(addedBattery.createdAt).toBeUndefined();
    expect(addedBattery.stock?.unit).toBeUndefined();
    const addedCat = savedDoc.membership.categories.find(
      (c: { name: string }) => c.name === '日用品',
    );
    expect(addedCat.parent).toBeNull();
    expect(addedCat.order).toBeUndefined();
    expect(savedDoc.membership.items).toHaveLength(2);
    const water = savedDoc.membership.items.find((it: { id: string }) => it.id === waterId);
    expect(water.place).toBe(kitchenId);
    expect(water.lots.reduce((s: number, l: { qty?: number }) => s + (l.qty ?? 1), 0)).toBe(4);
  });

  it('search_items で query / expiry / stock による絞り込みができる', async () => {
    const { dir, filePath, pantryId, kitchenId } = createTempDocFile();
    tempDirs.push(dir);

    const client = new McpClient(filePath);
    clients.push(client);

    // 期限切れアイテムと在庫0アイテムを追加
    await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [
          {
            kind: 'add',
            name: '期限切れ缶詰',
            place: pantryId,
            tagNames: ['非常食'],
            lots: [{ expiresAt: '2020-01-01', qty: 2 }],
            stock: { managed: true, targetQty: 2 },
          },
          {
            kind: 'add',
            name: '単4電池',
            place: kitchenId,
            tagNames: ['防災'],
            qty: 0,
            stock: { managed: true, targetQty: 4 },
          },
        ],
      },
    });

    const parseItems = (res: Record<string, unknown>) =>
      JSON.parse((res.result as { content: Array<{ text: string }> }).content[0]!.text) as {
        count: number;
        items: Array<{ name: string }>;
      };

    // query 部分一致（タグ名・場所名・アイテム名）
    const byTag = parseItems(
      await client.request('tools/call', { name: 'search_items', arguments: { query: '非常食' } }),
    );
    expect(byTag.items.map((i) => i.name)).toEqual(['期限切れ缶詰']);

    const byPlace = parseItems(
      await client.request('tools/call', { name: 'search_items', arguments: { query: 'キッチン' } }),
    );
    expect(byPlace.items.map((i) => i.name)).toEqual(['単4電池']);

    // expiry フィルタ
    const expired = parseItems(
      await client.request('tools/call', { name: 'search_items', arguments: { expiry: 'expired' } }),
    );
    expect(expired.items.map((i) => i.name)).toEqual(['期限切れ缶詰']);

    const soon = parseItems(
      await client.request('tools/call', {
        name: 'search_items',
        arguments: { expiry: 'soon', withinDays: 30 },
      }),
    );
    expect(soon.items.map((i) => i.name)).toEqual(['保存水']);

    const expiredOrSoon = parseItems(
      await client.request('tools/call', {
        name: 'search_items',
        arguments: { expiry: 'expired-or-soon', withinDays: 30 },
      }),
    );
    expect(expiredOrSoon.count).toBe(2);

    // stock フィルタ
    const managed = parseItems(
      await client.request('tools/call', { name: 'search_items', arguments: { stock: 'managed' } }),
    );
    expect(managed.count).toBe(3);

    const low = parseItems(
      await client.request('tools/call', { name: 'search_items', arguments: { stock: 'low' } }),
    );
    expect(low.items.map((i) => i.name).sort()).toEqual(['保存水', '単4電池']);

    const out = parseItems(
      await client.request('tools/call', { name: 'search_items', arguments: { stock: 'out' } }),
    );
    expect(out.items.map((i) => i.name)).toEqual(['単4電池']);
  });

  it('apply_patch の delete でアイテムを削除し、有効な JSON として保存する', async () => {
    const { dir, filePath, waterId } = createTempDocFile();
    tempDirs.push(dir);

    const client = new McpClient(filePath);
    clients.push(client);

    const delRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [{ kind: 'delete', targetItemId: waterId }],
      },
    });
    const delJson = JSON.parse(
      (delRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { applied: number };
    expect(delJson.applied).toBe(1);

    const savedDoc = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(validateDocument(savedDoc)).toEqual([]);
    expect(savedDoc.membership.items).toHaveLength(0);
  });

  it('JSON-RPC 2.0 のエラー系（未知ツール -32000 / 未知メソッド -32601 / 不正 JSON -32700）を返す', async () => {
    const { dir, filePath } = createTempDocFile();
    tempDirs.push(dir);

    const client = new McpClient(filePath);
    clients.push(client);

    const unknownTool = await client.request('tools/call', {
      name: 'non_existent_tool',
      arguments: {},
    });
    expect((unknownTool.error as { code: number }).code).toBe(-32000);

    const unknownMethod = await client.request('unknown/method');
    expect((unknownMethod.error as { code: number }).code).toBe(-32601);

    const parseErr = await client.sendRaw('{invalid json');
    expect((parseErr.error as { code: number }).code).toBe(-32700);
  });

  it('0バイトの空ファイル指定時はファイルパス付きの分かりやすいエラーを返す', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arekoko-mcp-empty-'));
    tempDirs.push(dir);
    const emptyFile = path.join(dir, 'empty.json');
    fs.writeFileSync(emptyFile, '', 'utf8');

    const client = new McpClient(emptyFile);
    clients.push(client);

    const res = await client.request('tools/call', { name: 'list_places', arguments: {} });
    expect((res.error as { code: number; message: string }).code).toBe(-32000);
    expect((res.error as { message: string }).message).toContain('0バイト');
    expect((res.error as { message: string }).message).toContain('empty.json');
  });

  it('収納クウカンの階層パスが欠落せず解決され、不正 ops はエラー返却かつファイルを変更しない', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arekoko-mcp-sample-'));
    tempDirs.push(dir);
    const sampleFile = path.join(dir, 'sample.json');
    const sampleDoc = sampleDocument();
    const initialRaw = JSON.stringify(sampleDoc);
    fs.writeFileSync(sampleFile, initialRaw, 'utf8');

    const client = new McpClient(sampleFile);
    clients.push(client);

    // 1. 収納クウカン・エリアのパスに空文字や " > " 先頭欠落が出ないこと
    const placesRes = await client.request('tools/call', { name: 'list_places', arguments: {} });
    const placesJson = JSON.parse(
      (placesRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { places: Array<{ id: string; kind: string; path: string }> };
    for (const p of placesJson.places) {
      expect(typeof p.path).toBe('string');
      expect(p.path.length).toBeGreaterThan(0);
      expect(p.path.startsWith(' >')).toBe(false);
    }
    expect(placesJson.places.some((p) => p.path.includes('棚A1'))).toBe(true);
    expect(placesJson.places.some((p) => p.path.includes('BOX1'))).toBe(true);

    // 2. 不正 ops（kind なし）は明確なエラーを返し、ファイルを書き換えない
    const badRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: { ops: [{ op: 'add', name: '不正形式' }] },
    });
    expect((badRes.error as { code: number; message: string }).code).toBe(-32000);
    expect((badRes.error as { message: string }).message).toContain('kind');

    expect(fs.readFileSync(sampleFile, 'utf8')).toBe(initialRaw);
  });

  it('list_places がソート済み places・categories・tags を返し、search_items が placeId・ページネーション・詳細フィールドに対応する', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arekoko-mcp-search-'));
    tempDirs.push(dir);
    const sampleFile = path.join(dir, 'sample.json');
    const sampleDoc = sampleDocument();
    fs.writeFileSync(sampleFile, JSON.stringify(sampleDoc), 'utf8');

    const client = new McpClient(sampleFile);
    clients.push(client);

    // list_places: パス順ソート + ownerItemId + categories / tags
    const placesRes = await client.request('tools/call', { name: 'list_places', arguments: {} });
    const placesJson = JSON.parse(
      (placesRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as {
      places: Array<{ id: string; kind: string; path: string; ownerItemId?: string }>;
      categories: Array<{ id: string; name: string; parent: string | null }>;
      tags: Array<{ id: string; name: string }>;
    };
    expect(placesJson.categories.length).toBeGreaterThan(0);
    expect(placesJson.tags.length).toBeGreaterThan(0);
    const storageKuukan = placesJson.places.find((p) => p.kind === 'kuukan' && p.ownerItemId);
    expect(storageKuukan).toBeDefined();

    // パスが ja numeric 昇順に並んでいること
    const sortedPaths = [...placesJson.places]
      .sort((a, b) => {
        const cmp = a.path.localeCompare(b.path, 'ja', { numeric: true });
        if (cmp !== 0) return cmp;
        if (a.kind === b.kind) return a.id.localeCompare(b.id);
        return a.kind === 'kuukan' ? -1 : 1;
      })
      .map((p) => p.id);
    expect(placesJson.places.map((p) => p.id)).toEqual(sortedPaths);

    // placeId フィルタ（子孫含む vs 直下のみ: Room A と収納クウカン両方で検証）
    const rootKuukan = placesJson.places.find((p) => p.kind === 'kuukan' && p.path === 'Room A')!;
    expect(rootKuukan).toBeDefined();
    const withDescendants = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'search_items',
            arguments: { placeId: rootKuukan.id },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { total: number; count: number; hasMore: boolean; items: Array<{ id: string; category: string | null; tags: string[]; lots: unknown[] }> };
    const directOnly = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'search_items',
            arguments: { placeId: rootKuukan.id, includeDescendants: false },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { total: number; count: number; items: Array<{ placeId: string }> };

    expect(withDescendants.total).toBeGreaterThan(directOnly.total);
    expect(withDescendants.total).toBeGreaterThan(10);
    expect(directOnly.items.every((it) => it.placeId === rootKuukan.id)).toBe(true);
    expect(Array.isArray(withDescendants.items[0]!.tags)).toBe(true);
    expect(Array.isArray(withDescendants.items[0]!.lots)).toBe(true);

    // 収納クウカン指定でも配下エリアの持ち物が取れること
    const inStorage = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'search_items',
            arguments: { placeId: storageKuukan!.id },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { total: number; items: Array<{ place: string }> };
    expect(inStorage.total).toBeGreaterThan(0);
    expect(inStorage.items.every((it) => it.place.startsWith(storageKuukan!.path))).toBe(true);

    // limit / offset ページネーション
    const page1 = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'search_items',
            arguments: { limit: 5, offset: 0 },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { total: number; count: number; offset: number; limit: number; hasMore: boolean; items: Array<{ id: string }> };
    const page2 = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'search_items',
            arguments: { limit: 5, offset: 5 },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { total: number; count: number; offset: number; hasMore: boolean; items: Array<{ id: string }> };
    const outOfRange = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'search_items',
            arguments: { limit: 5, offset: 9999 },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { total: number; count: number; hasMore: boolean; items: unknown[] };

    expect(page1.count).toBe(5);
    expect(page1.limit).toBe(5);
    expect(page1.offset).toBe(0);
    expect(page1.hasMore).toBe(true);
    expect(page2.count).toBe(5);
    expect(page2.items[0]!.id).not.toBe(page1.items[0]!.id);
    expect(outOfRange.count).toBe(0);
    expect(outOfRange.hasMore).toBe(false);
    expect(outOfRange.items).toEqual([]);
  });

  it('apply_patch の createdIds 返却・lots+qty 優先・無効 place/expiresAt・収納アイテム delete 拒否・drawing 連動削除が正しく動く', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arekoko-mcp-edges-'));
    tempDirs.push(dir);
    const sampleFile = path.join(dir, 'sample.json');
    const sampleDoc = sampleDocument();
    fs.writeFileSync(sampleFile, JSON.stringify(sampleDoc), 'utf8');

    const client = new McpClient(sampleFile);
    clients.push(client);

    const placesJson = JSON.parse(
      (
        (await client.request('tools/call', { name: 'list_places', arguments: {} })).result as {
          content: Array<{ text: string }>;
        }
      ).content[0]!.text,
    ) as { places: Array<{ id: string; kind: string; path: string; ownerItemId?: string }> };
    const targetPlace = placesJson.places[0]!;
    const storagePlace = placesJson.places.find((p) => p.ownerItemId)!;

    // 1. add で createdIds / created が返り、qty と数量付き lots 同時指定でも lots 優先で valid
    const addRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [
          {
            kind: 'add',
            name: 'エッジ検証アイテム',
            place: targetPlace.id,
            qty: 99,
            lots: [
              { expiresAt: '2027-05', qty: 3, note: '新ロット' },
              { expiresAt: '2026-12-20', qty: 2 },
            ],
            categoryName: '日用品',
            tagNames: ['検証', '検証'],
            warnDays: 21,
          },
        ],
      },
    });
    const addJson = JSON.parse(
      (addRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as {
      applied: number;
      createdIds: string[];
      created: Array<{ id: string; name: string; placeId: string; place: string }>;
    };
    expect(addJson.applied).toBe(1);
    expect(addJson.createdIds).toHaveLength(1);
    expect(addJson.created[0]!.id).toBe(addJson.createdIds[0]);
    expect(addJson.created[0]!.name).toBe('エッジ検証アイテム');

    const createdId = addJson.createdIds[0]!;
    const searchCreated = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'search_items',
            arguments: { query: 'エッジ検証アイテム' },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as {
      items: Array<{
        id: string;
        qty: number;
        category: string | null;
        tags: string[];
        lots: Array<{ expiresAt: string; qty?: number; note?: string }>;
        warnDays: number | null;
      }>;
    };
    expect(searchCreated.items[0]!.id).toBe(createdId);
    expect(searchCreated.items[0]!.qty).toBe(5);
    expect(searchCreated.items[0]!.lots.map((l) => l.expiresAt)).toEqual(['2026-12-20', '2027-05']);
    expect(searchCreated.items[0]!.category).toBe('日用品');
    expect(searchCreated.items[0]!.tags).toEqual(['検証']);
    expect(searchCreated.items[0]!.warnDays).toBe(21);

    const docAfterAdd = JSON.parse(fs.readFileSync(sampleFile, 'utf8'));
    expect(validateDocument(docAfterAdd)).toEqual([]);
    const savedItem = docAfterAdd.membership.items.find((x: { id: string }) => x.id === createdId);
    expect(savedItem.qty).toBeUndefined();

    const rawBeforeErrors = fs.readFileSync(sampleFile, 'utf8');

    // 2. 無効な place ID 指定はエラー（黙って NIL_ID にしない）
    const badPlaceRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: { ops: [{ kind: 'add', name: '無効場所品', place: 'non-existent-place-id' }] },
    });
    expect((badPlaceRes.error as { code: number; message: string }).code).toBe(-32000);
    expect((badPlaceRes.error as { message: string }).message).toContain('place');

    // 3. 不正な expiresAt・非整数 qty はエラー（add / add-lot 両方）
    const badExpAdd = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [{ kind: 'add', name: '不正日付品', lots: [{ expiresAt: '2026-02-30', qty: 1 }] }],
      },
    });
    expect((badExpAdd.error as { code: number; message: string }).code).toBe(-32000);
    expect((badExpAdd.error as { message: string }).message).toContain('expiresAt');

    const badFloatQty = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [{ kind: 'add', name: '小数品', qty: 1.5 }],
      },
    });
    expect((badFloatQty.error as { code: number; message: string }).code).toBe(-32000);

    const badExpLot = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [{ kind: 'add-lot', targetItemId: createdId, expiresAt: '来月', qty: 1 }],
      },
    });
    expect((badExpLot.error as { code: number; message: string }).code).toBe(-32000);

    // 4. 収納アイテム（内部クウカン持ち）の delete および自身内部への循環 move は安全エラーで拒否
    const delStorageRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: { ops: [{ kind: 'delete', targetItemId: storagePlace.ownerItemId }] },
    });
    expect((delStorageRes.error as { code: number; message: string }).code).toBe(-32000);
    expect((delStorageRes.error as { message: string }).message).toContain('収納アイテム');

    const cycleMoveRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: {
        ops: [{ kind: 'move', targetItemId: storagePlace.ownerItemId, toPlace: storagePlace.id }],
      },
    });
    expect((cycleMoveRes.error as { code: number; message: string }).code).toBe(-32000);
    expect((cycleMoveRes.error as { message: string }).message).toContain('移動することはできません');

    expect(fs.readFileSync(sampleFile, 'utf8')).toBe(rawBeforeErrors);
    const docAfterErrors = JSON.parse(rawBeforeErrors);
    expect(validateDocument(docAfterErrors)).toEqual([]);

    // 4b. YYYY-MM と YYYY-MM-DD 混在時の FEFO 順（2026-12-10 が 2026-12=月末より先に消費され、全消費で qty: 0）
    const fefoAdd = JSON.parse(
      (
        (
          await client.request('tools/call', {
            name: 'apply_patch',
            arguments: {
              ops: [
                {
                  kind: 'add',
                  name: 'FEFO検証品',
                  place: targetPlace.id,
                  lots: [
                    { expiresAt: '2026-12', qty: 2 },
                    { expiresAt: '2026-12-10', qty: 1 },
                  ],
                  stock: { managed: true, targetQty: 3 },
                },
              ],
            },
          })
        ).result as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { createdIds: string[] };
    const fefoId = fefoAdd.createdIds[0]!;
    await client.request('tools/call', {
      name: 'apply_patch',
      arguments: { ops: [{ kind: 'adjust-qty', targetItemId: fefoId, delta: -1 }] },
    });
    const docAfterFefo1 = JSON.parse(fs.readFileSync(sampleFile, 'utf8'));
    const fefoItem1 = docAfterFefo1.membership.items.find((x: { id: string }) => x.id === fefoId);
    expect(fefoItem1.lots).toEqual([{ expiresAt: '2026-12', qty: 2 }]);
    await client.request('tools/call', {
      name: 'apply_patch',
      arguments: { ops: [{ kind: 'adjust-qty', targetItemId: fefoId, delta: -5 }] },
    });
    const docAfterFefo2 = JSON.parse(fs.readFileSync(sampleFile, 'utf8'));
    const fefoItem2 = docAfterFefo2.membership.items.find((x: { id: string }) => x.id === fefoId);
    expect(fefoItem2.lots).toBeUndefined();
    expect(fefoItem2.qty).toBe(0);
    expect(validateDocument(docAfterFefo2)).toEqual([]);
    await client.request('tools/call', {
      name: 'apply_patch',
      arguments: { ops: [{ kind: 'delete', targetItemId: fefoId }] },
    });

    // 5. drawing.items に含まれる通常アイテムの delete で drawing からも連動削除される
    const drawnNormalItem = (docAfterErrors.drawing?.items || []).find(
      (d: { item: string }) =>
        !docAfterErrors.membership.kuukans.some((k: { owner: string | null }) => k.owner === d.item),
    );
    if (drawnNormalItem) {
      const delDrawnRes = await client.request('tools/call', {
        name: 'apply_patch',
        arguments: { ops: [{ kind: 'delete', targetItemId: drawnNormalItem.item }] },
      });
      const delDrawnJson = JSON.parse(
        (delDrawnRes.result as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { applied: number };
      expect(delDrawnJson.applied).toBe(1);
      const docAfterDelDrawn = JSON.parse(fs.readFileSync(sampleFile, 'utf8'));
      expect(
        docAfterDelDrawn.drawing.items.some((d: { item: string }) => d.item === drawnNormalItem.item),
      ).toBe(false);
      expect(validateDocument(docAfterDelDrawn)).toEqual([]);
    }

    // 6. createdId をそのまま delete して後始末
    const delCreatedRes = await client.request('tools/call', {
      name: 'apply_patch',
      arguments: { ops: [{ kind: 'delete', targetItemId: createdId }] },
    });
    expect(
      JSON.parse((delCreatedRes.result as { content: Array<{ text: string }> }).content[0]!.text).applied,
    ).toBe(1);
    expect(validateDocument(JSON.parse(fs.readFileSync(sampleFile, 'utf8')))).toEqual([]);
  });
});
