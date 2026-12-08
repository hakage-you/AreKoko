import { describe, expect, it } from 'vitest';
import {
  applyPatchOps,
  buildExternalAiPrompt,
  parsePatchText,
} from '../../src/ai/patch';
import { callByokForAsk, callByokForPatch, fetchAvailableModels } from '../../src/ai/byok';
import { NIL_ID } from '../../src/core/constants';
import { addItem } from '../../src/core/ops/items';
import { createKuukan } from '../../src/core/ops/kuukans';
import { validateDocument } from '../../src/core/validate';
import { createBaseDoc, createTestContext, deepFreeze } from '../helpers/ctx';

function createPatchTestDoc() {
  const ctx = createTestContext({ now: '2026-12-08T10:00:00.000Z', startCount: 1 });
  let doc = createBaseDoc();
  const r1 = createKuukan(doc, { name: 'パントリー', areaLabel: '段' }, ctx);
  doc = r1.doc;
  const pantryId = r1.created[0]!;

  const r2 = addItem(
    doc,
    {
      name: '保存水',
      place: pantryId,
      lots: [{ expiresAt: '2027-01', qty: 6 }],
      stock: { managed: true, targetQty: 12 },
    },
    ctx,
  );
  doc = r2.doc;
  const waterId = r2.created[0]!;

  const r3 = addItem(doc, { name: '単3乾電池', place: pantryId, qty: 4 }, ctx);
  doc = r3.doc;
  const batteryId = r3.created[0]!;

  const r4 = addItem(doc, { name: '古い薬', place: NIL_ID }, ctx);
  doc = r4.doc;
  const oldMedId = r4.created[0]!;

  return {
    doc: deepFreeze(doc),
    ctx,
    ids: { pantryId, waterId, batteryId, oldMedId },
  };
}

describe('ai/patch', () => {
  it('buildExternalAiPrompt: 置き場ID・既存モノID・全5操作テンプレートを含む', () => {
    const { doc, ids } = createPatchTestDoc();
    const prompt = buildExternalAiPrompt(doc, new Date(2026, 11, 8));

    expect(prompt).toContain('2026-12-08');
    expect(prompt).toContain(ids.pantryId);
    expect(prompt).toContain(ids.waterId);
    expect(prompt).toContain('"kind":"add"');
    expect(prompt).toContain('"kind":"add-lot"');
    expect(prompt).toContain('"kind":"adjust-qty"');
    expect(prompt).toContain('"kind":"move"');
    expect(prompt).toContain('"kind":"delete"');
  });

  it('parsePatchText: 説明文除去・文字列数値補正・update正規化・不明置き場フォールバック・未対応kindスキップ', () => {
    const { doc, ids } = createPatchTestDoc();
    const messyResponse = `承知しました！以下の差分を反映してください。

\`\`\`json
{
  "patchVersion": 1,
  "ops": [
    {
      "id": "op-1",
      "kind": "update",
      "itemId": "${ids.batteryId}",
      "name": "単3乾電池",
      "qtyDelta": "2",
      "reason": "電池を2本買い足し"
    },
    {
      "id": "op-2",
      "kind": "add",
      "name": "いちごジャム",
      "kuukanId": "unknown-place-999",
      "category": "食品",
      "tags": ["朝食"],
      "lots": [{ "expiresAt": "2027-05", "qty": "1" }],
      "stock": { "enabled": true, "targetQty": "2" }
    },
    {
      "id": "op-3",
      "kind": "unknown-op",
      "name": "無視される操作"
    }
  ]
}
\`\`\`

よろしくお願いします。`;

    const parsed = parsePatchText(doc, messyResponse);
    expect(parsed.error).toBeUndefined();
    expect(parsed.ops).toHaveLength(2);
    expect(parsed.notes.length).toBeGreaterThanOrEqual(2);
    expect(parsed.warnings).toHaveLength(1);

    const op1 = parsed.ops[0]!;
    expect(op1.kind).toBe('adjust-qty');
    if (op1.kind === 'adjust-qty') {
      expect(op1.targetItemId).toBe(ids.batteryId);
      expect(op1.delta).toBe(2);
    }

    const op2 = parsed.ops[1]!;
    expect(op2.kind).toBe('add');
    if (op2.kind === 'add') {
      expect(op2.place).toBe(NIL_ID);
      expect(op2.needsPlaceFix).toBe(true);
      expect(op2.lots).toEqual([{ expiresAt: '2027-05', qty: 1 }]);
      expect(op2.stock).toEqual({ managed: true, targetQty: 2 });
    }
  });

  it('applyPatchOps: 全5操作を一括適用し、validateDocument がエラー0件で通る', () => {
    const { doc, ctx, ids } = createPatchTestDoc();
    const res = applyPatchOps(
      doc,
      [
        {
          id: 'op-a',
          kind: 'add',
          name: 'ツナ缶',
          place: ids.pantryId,
          categoryName: '缶詰',
          tagNames: ['防災'],
          lots: [{ expiresAt: '2028-04', qty: 3 }],
          stock: { managed: true, targetQty: 3 },
          reason: '新規',
        },
        {
          id: 'op-b',
          kind: 'add-lot',
          targetItemId: ids.waterId,
          targetName: '保存水',
          expiresAt: '2028-06',
          qty: 6,
          reason: '買い足し',
        },
        {
          id: 'op-c',
          kind: 'adjust-qty',
          targetItemId: ids.batteryId,
          targetName: '単3乾電池',
          delta: -1,
          reason: '消費',
        },
        {
          id: 'op-d',
          kind: 'move',
          targetItemId: ids.batteryId,
          targetName: '単3乾電池',
          toPlace: NIL_ID,
          toPlaceLabel: '未設定',
          reason: '移動',
        },
        {
          id: 'op-e',
          kind: 'delete',
          targetItemId: ids.oldMedId,
          targetName: '古い薬',
          reason: '処分',
        },
      ],
      ctx,
    );

    expect(validateDocument(res.doc)).toEqual([]);
    const names = res.doc.membership.items.map((i) => i.name);
    expect(names).toContain('ツナ缶');
    expect(names).not.toContain('古い薬');

    const battery = res.doc.membership.items.find((i) => i.id === ids.batteryId)!;
    expect(battery.qty).toBe(3);
    expect(battery.place).toBe(NIL_ID);

    const water = res.doc.membership.items.find((i) => i.id === ids.waterId)!;
    expect(water.lots).toEqual([
      { expiresAt: '2027-01', qty: 6 },
      { expiresAt: '2028-06', qty: 6 },
    ]);
  });

  it('parsePatchText: 日付表記揺れ・別キー名・トップレベル期限を lots.expiresAt へ正規化する', () => {
    const { doc, ids } = createPatchTestDoc();
    const raw = JSON.stringify({
      patchVersion: 1,
      ops: [
        {
          id: 'op-1',
          kind: 'add',
          name: 'いちごジャム',
          place: ids.pantryId,
          lots: [{ expiry: '2026/12/12', qty: 1 }],
        },
        {
          id: 'op-2',
          kind: 'add',
          name: 'はちみつ',
          place: ids.pantryId,
          qty: 2,
          expirationDate: '2027年6月5日',
        },
        {
          id: 'op-3',
          kind: 'add',
          name: '豆乳',
          place: ids.pantryId,
          lots: [{ expiresAt: '2026-12-20T00:00:00Z', quantity: 3 }],
        },
        {
          id: 'op-4',
          kind: 'add-lot',
          targetItemId: ids.waterId,
          expiryDate: '2028/3',
          qty: 4,
        },
        {
          id: 'op-5',
          kind: 'add',
          name: '不正日付テスト',
          place: ids.pantryId,
          lots: [{ expiresAt: '2026/02/30', qty: 1 }],
        },
      ],
    });

    const parsed = parsePatchText(doc, raw);
    expect(parsed.error).toBeUndefined();
    expect(parsed.ops).toHaveLength(5);
    expect(parsed.warnings.some((w) => w.includes('2026/02/30'))).toBe(true);

    const jam = parsed.ops[0]!;
    expect(jam.kind).toBe('add');
    if (jam.kind === 'add') {
      expect(jam.lots).toEqual([{ expiresAt: '2026-12-12', qty: 1 }]);
    }

    const honey = parsed.ops[1]!;
    expect(honey.kind).toBe('add');
    if (honey.kind === 'add') {
      expect(honey.lots).toEqual([{ expiresAt: '2027-06-05', qty: 2 }]);
    }

    const soy = parsed.ops[2]!;
    expect(soy.kind).toBe('add');
    if (soy.kind === 'add') {
      expect(soy.lots).toEqual([{ expiresAt: '2026-12-20', qty: 3 }]);
    }

    const addLotOp = parsed.ops[3]!;
    expect(addLotOp.kind).toBe('add-lot');
    if (addLotOp.kind === 'add-lot') {
      expect(addLotOp.expiresAt).toBe('2028-03');
      expect(addLotOp.qty).toBe(4);
    }

    const bad = parsed.ops[4]!;
    expect(bad.kind).toBe('add');
    if (bad.kind === 'add') {
      expect(bad.lots).toBeUndefined();
    }
  });

  it('parsePatchText / applyPatchOps: 未登録 UUID のゴミカテゴリ・タグ生成を防ぎ、stock.warnDays をトップレベルへ統合する', () => {
    const { doc, ctx, ids } = createPatchTestDoc();
    const unknownUuid = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    const raw = JSON.stringify({
      patchVersion: 1,
      ops: [
        {
          id: 'op-uuid',
          kind: 'add',
          name: 'UUID検証品',
          place: ids.pantryId,
          category: unknownUuid,
          tags: [unknownUuid, '新規タグ'],
          stock: { managed: true, targetQty: 3, warnDays: 45 },
        },
      ],
    });
    const parsed = parsePatchText(doc, raw);
    expect(parsed.warnings.some((w) => w.includes('カテゴリ ID'))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes('タグ ID'))).toBe(true);
    const op = parsed.ops[0]!;
    expect(op.kind).toBe('add');
    if (op.kind === 'add') {
      expect(op.categoryName).toBeUndefined();
      expect(op.tagNames).toEqual(['新規タグ']);
      expect(op.warnDays).toBe(45);
      expect(op.stock?.warnDays).toBeUndefined();
    }
    const applied = applyPatchOps(doc, parsed.ops, ctx);
    expect(applied.doc.membership.categories.some((c) => c.name === unknownUuid)).toBe(false);
    expect(applied.doc.membership.tags.some((t) => t.name === unknownUuid)).toBe(false);
    expect(validateDocument(applied.doc)).toEqual([]);
  });

  it('defaultPlaceId を渡すとプロンプトの既定置き場になり、place 省略時に自動補完される', () => {
    const { doc, ids } = createPatchTestDoc();
    const prompt = buildExternalAiPrompt(doc, new Date(2026, 11, 8), undefined, ids.pantryId);
    expect(prompt).toContain(`パントリー [${ids.pantryId}]`);
    expect(prompt).toContain('既定の置き場');

    const parsed = parsePatchText(
      doc,
      JSON.stringify({ patchVersion: 1, ops: [{ kind: 'add', name: '塩' }] }),
      ids.pantryId,
    );
    expect(parsed.ops[0]?.kind).toBe('add');
    if (parsed.ops[0]?.kind === 'add') {
      expect(parsed.ops[0].place).toBe(ids.pantryId);
    }
  });
});

describe('ai/byok', () => {
  it('Gemini / OpenAI / Anthropic それぞれへ適切なリクエストを送りレスポンスを解釈する', async () => {
    const { doc, ids } = createPatchTestDoc();
    const jsonPayload = JSON.stringify({
      patchVersion: 1,
      ops: [
        {
          id: 'op-1',
          kind: 'adjust-qty',
          targetItemId: ids.batteryId,
          targetName: '単3乾電池',
          delta: 1,
          reason: '補充',
        },
      ],
    });

    // Gemini（thinkingLevel 指定時は generationConfig.thinkingConfig.thinkingLevel が入る）
    const geminiRes = await callByokForPatch(
      doc,
      {
        provider: 'gemini',
        apiKey: 'test-key',
        model: 'gemini-3.5-flash-lite',
        thinkingLevel: 'low',
      },
      { text: '単3電池を1本補充' },
      async (url, init) => {
        expect(String(url)).toContain('generativelanguage.googleapis.com');
        expect(String(url)).toContain('key=test-key');
        expect(init?.method).toBe('POST');
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          generationConfig?: { responseMimeType?: string; thinkingConfig?: { thinkingLevel?: string } };
        };
        expect(body.generationConfig?.responseMimeType).toBe('application/json');
        expect(body.generationConfig?.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: jsonPayload }] } }],
          }),
          { status: 200 },
        );
      },
    );
    expect(geminiRes.ops).toHaveLength(1);

    // thinkingLevel 未指定時は thinkingConfig を付けない
    await callByokForAsk(
      doc,
      { provider: 'gemini', apiKey: 'test-key', model: 'gemini-3.5-pro' },
      '期限が近いものは？',
      undefined,
      async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          generationConfig?: { thinkingConfig?: unknown };
        };
        expect(body.generationConfig?.thinkingConfig).toBeUndefined();
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ありません' }] } }] }),
          { status: 200 },
        );
      },
    );

    // OpenAI（response_format を強制付与しない）
    const openaiAnswer = await callByokForAsk(
      doc,
      { provider: 'openai', apiKey: 'oa-key', model: 'gpt-4o-mini' },
      '保存水はいくつある？',
      undefined,
      async (url, init) => {
        expect(String(url)).toBe('https://api.openai.com/v1/chat/completions');
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer oa-key');
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        expect(parsedBody.response_format).toBeUndefined();
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '保存水は6本あります。' } }],
          }),
          { status: 200 },
        );
      },
    );
    expect(openaiAnswer).toBe('保存水は6本あります。');

    // Anthropic（max_tokens: 4096）
    const anthropicAnswer = await callByokForAsk(
      doc,
      { provider: 'anthropic', apiKey: 'ant-key', model: 'claude-sonnet-4-0' },
      '電池の場所は？',
      undefined,
      async (url, init) => {
        expect(String(url)).toBe('https://api.anthropic.com/v1/messages');
        const h = init?.headers as Record<string, string>;
        expect(h['x-api-key']).toBe('ant-key');
        expect(h['anthropic-dangerous-direct-browser-access']).toBe('true');
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
        expect(parsedBody.max_tokens).toBe(4096);
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'パントリーにあります。' }],
          }),
          { status: 200 },
        );
      },
    );
    expect(anthropicAnswer).toBe('パントリーにあります。');

    // モデル未選択時はエラー
    await expect(
      callByokForAsk(doc, { provider: 'gemini', apiKey: 'test-key', model: '' }, '質問'),
    ).rejects.toThrow(/モデルが選択されていません/);

    // 503 / 429 は分かりやすい日本語メッセージを返す
    await expect(
      callByokForAsk(
        doc,
        { provider: 'gemini', apiKey: 'test-key', model: 'gemini-3.5-flash-lite' },
        '質問',
        undefined,
        async () => new Response('high demand', { status: 503 }),
      ),
    ).rejects.toThrow(/一時的に混雑しています \(503\)/);

    await expect(
      callByokForAsk(
        doc,
        { provider: 'openai', apiKey: 'oa-key', model: 'gpt-4o-mini' },
        '質問',
        undefined,
        async () => new Response('rate limit', { status: 429 }),
      ),
    ).rejects.toThrow(/利用上限（レート制限）に達しました \(429\)/);
  });

  it('fetchAvailableModels が Gemini（ページング含む）/ OpenAI（非テキスト除外）/ Anthropic のモデル一覧を取得し、エラー時に例外を投げる', async () => {
    let geminiPage = 0;
    const geminiModels = await fetchAvailableModels('gemini', 'gem-key', async (url) => {
      geminiPage++;
      const s = String(url);
      expect(s).toContain('generativelanguage.googleapis.com/v1beta/models');
      if (geminiPage === 1) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-3.5-flash-lite',
                displayName: 'Gemini 3.5 Flash-Lite',
                supportedGenerationMethods: ['generateContent'],
                thinking: true,
              },
              {
                name: 'models/text-embedding-004',
                displayName: 'Embedding',
                supportedGenerationMethods: ['embedContent'],
              },
            ],
            nextPageToken: 'page-2',
          }),
          { status: 200 },
        );
      }
      expect(s).toContain('pageToken=page-2');
      return new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-3.5-pro',
              displayName: 'Gemini 3.5 Pro',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        }),
        { status: 200 },
      );
    });
    expect(geminiModels).toEqual([
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', supportsThinking: true },
      { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro' },
    ]);

    const openaiModels = await fetchAvailableModels('openai', 'oa-key', async (url) => {
      expect(String(url)).toBe('https://api.openai.com/v1/models');
      return new Response(
        JSON.stringify({
          data: [
            { id: 'gpt-4o-mini' },
            { id: 'text-embedding-3-small' },
            { id: 'whisper-1' },
            { id: 'sora-1' },
            { id: 'o5-mini' },
          ],
        }),
        { status: 200 },
      );
    });
    expect(openaiModels.map((m) => m.id)).toEqual(['gpt-4o-mini', 'o5-mini']);

    const antModels = await fetchAvailableModels('anthropic', 'ant-key', async (url) => {
      expect(String(url)).toBe('https://api.anthropic.com/v1/models');
      return new Response(
        JSON.stringify({
          data: [{ id: 'claude-sonnet-4-0', display_name: 'Claude Sonnet 4' }],
        }),
        { status: 200 },
      );
    });
    expect(antModels).toEqual([{ id: 'claude-sonnet-4-0', label: 'Claude Sonnet 4' }]);

    await expect(fetchAvailableModels('gemini', '  ')).rejects.toThrow(/API キー/);
    await expect(
      fetchAvailableModels('gemini', 'bad', async () => new Response('unauthorized', { status: 401 })),
    ).rejects.toThrow(/401/);
  });
});
