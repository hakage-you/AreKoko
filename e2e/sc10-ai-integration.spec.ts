// SC-10 AI インテグレーション（Phase 2 E2E）

import { test, expect } from '@playwright/test';
import { expectHealthy, openSample, snapshot } from './support/app';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function makeTinyPng() {
  const NodeBuffer = (
    globalThis as unknown as Record<string, { from(s: string, enc: string): never }>
  ).Buffer;
  return NodeBuffer!.from(TINY_PNG_B64, 'base64');
}

test('SC-10 AI インテグレーション: オプトイン OFF/ON、外部 AI コピペ、BYOK モック/画像/エラー、モバイル&ダーク', async ({
  page,
}) => {
  // クリップボード書き込みをスパイ
  await page.addInitScript(() => {
    (window as unknown as { __copiedTexts: string[] }).__copiedTexts = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as unknown as { __copiedTexts: string[] }).__copiedTexts.push(text);
        },
      },
    });
  });

  await test.step('SC-10-1 初期状態（すべて OFF）では サガシモノ・ItemList ともに AI ボタンが 0 件', async () => {
    await openSample(page);
    await expect(page.getByRole('button', { name: 'AI で登録・更新' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'AI に相談' })).toHaveCount(0);

    await page.getByRole('button', { name: 'サガシモノ', exact: true }).click();
    await expect(page.getByRole('button', { name: 'AI で登録・更新' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'AI に相談' })).toHaveCount(0);
  });

  await test.step('SC-10-2 設定画面で A/B/C を ON にすると MCP 設定例と両画面の AI ボタンが表示される', async () => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    const toggles = page.locator('label.toggle-row input[type="checkbox"]');
    await expect(toggles).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      const cb = toggles.nth(i);
      if (!(await cb.isChecked())) await cb.check();
    }
    await expect(page.locator('pre.mcp-snippet')).toBeVisible();

    // クウカン（Room A の ItemList）側の確認
    await page.getByRole('button', { name: 'クウカン', exact: true }).click();
    await page.getByRole('button', { name: 'Room A', exact: true }).click();
    await expect(page.getByRole('button', { name: 'AI で登録・更新' })).toBeVisible();
  });

  await test.step('SC-10-3 ItemList 側から外部 AI（コピペ）でプロンプトコピー・編集・適用・Undo が動く', async () => {
    await page.getByRole('button', { name: 'AI で登録・更新' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // API 連携タブで BYOK 未設定時は設定画面誘導が出ることを確認
    await dialog.getByRole('tab', { name: /API 連携/ }).click();
    await expect(dialog.getByRole('button', { name: '設定を開く' })).toBeVisible();

    // コピペ連携タブへ切替
    await dialog.getByRole('tab', { name: /コピペ連携/ }).click();
    await dialog.getByRole('button', { name: 'プロンプトをコピー' }).click();
    await expect(dialog.getByRole('button', { name: 'コピーしました' })).toBeVisible();

    const copied = await page.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts.at(-1) ?? '',
    );
    expect(copied).toContain('patchVersion');
    expect(copied).toContain('Room A');

    // コードフェンス付き JSON を貼り付け
    const fenced =
      '```json\n' +
      JSON.stringify({
        patchVersion: 1,
        ops: [{ kind: 'add', name: 'テスト飲料水', qty: 4, reason: 'E2E外部AIテスト' }],
      }) +
      '\n```';
    await dialog.locator('#ai-paste-input').fill(fenced);
    await dialog.getByRole('button', { name: '差分をプレビュー' }).click();

    // 行内編集で名前を変更
    await dialog.getByRole('button', { name: '編集', exact: true }).click();
    await dialog.locator('.op-edit-form input[type="text"]').fill('テスト飲料水（編集済）');
    await dialog.getByRole('button', { name: '完了', exact: true }).click();

    await dialog.getByRole('button', { name: /適用（1件）/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/AIの差分を 1 件適用しました/)).toBeVisible();

    let s = await snapshot(page);
    expect(s.doc!.membership.items.some((i) => i.name === 'テスト飲料水（編集済）')).toBe(true);

    // ヘッダーの Undo で戻る
    await page.locator('header').getByRole('button', { name: '元に戻す', exact: true }).click();
    s = await snapshot(page);
    expect(s.doc!.membership.items.some((i) => i.name === 'テスト飲料水（編集済）')).toBe(false);
  });

  await test.step('SC-10-4 API キー未設定の AI に相談 → 設定を開く遷移 → キー入力後に BYOK 画像添付・モック適用・相談・401 エラー確認', async () => {
    await page.getByRole('button', { name: 'サガシモノ', exact: true }).click();
    await expect(page.getByRole('button', { name: 'AI に相談' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'AI で登録・更新' })).toBeVisible();

    await page.getByRole('button', { name: 'AI に相談' }).click();
    const askDialog = page.getByRole('dialog');
    await expect(askDialog.getByRole('button', { name: '設定を開く' })).toBeVisible();
    await askDialog.getByRole('button', { name: '設定を開く' }).click();

    // Gemini モデル一覧 API と generateContent API をモック
    await page.route('**/generativelanguage.googleapis.com/v1beta/models*', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            models: [
              {
                name: 'models/gemini-3.5-flash-lite',
                displayName: 'Gemini 3.5 Flash-Lite',
                supportedGenerationMethods: ['generateContent'],
                thinking: true,
              },
              {
                name: 'models/gemini-3.5-pro',
                displayName: 'Gemini 3.5 Pro',
                supportedGenerationMethods: ['generateContent'],
                thinking: false,
              },
            ],
          }),
        });
        return;
      }
      await route.continue();
    });

    // 設定画面でダミー API キーを入力 → 未設定強調・自由記入欄なし・動的 Think レベル選択を確認
    await expect(page.locator('.ai-incomplete-banner')).toBeVisible();
    await expect(page.locator('input[aria-label="モデルID"]')).toHaveCount(0);

    const keyInput = page.locator('input[type="password"]');
    await keyInput.fill('test-gemini-key');
    await keyInput.dispatchEvent('change');
    const modelSelect = page.getByLabel('取得済みモデル');
    await expect(modelSelect).toBeVisible();
    await expect(modelSelect).toHaveValue('');
    await expect(page.locator('.ai-incomplete-banner')).toContainText('モデルを選択');

    // thinking: false のモデルでは Think レベル欄が出ない
    await modelSelect.selectOption('gemini-3.5-pro');
    await expect(page.getByLabel('Think レベル')).toHaveCount(0);

    // thinking: true のモデルでは Think レベル欄が出て選択できる
    await modelSelect.selectOption('gemini-3.5-flash-lite');
    await expect(modelSelect).toHaveValue('gemini-3.5-flash-lite');
    await expect(page.locator('.ai-incomplete-banner')).toHaveCount(0);
    const thinkSelect = page.getByLabel('Think レベル');
    await expect(thinkSelect).toBeVisible();
    await thinkSelect.selectOption('low');
    await expect(thinkSelect).toHaveValue('low');

    // プロバイダー切替で旧キーが漏洩・残留せず、戻すと元のキーとモデルが復元されること
    let openAiHit = false;
    await page.route('**/api.openai.com/**', async (route) => {
      openAiHit = true;
      await route.abort();
    });
    const providerSelect = page.getByLabel('プロバイダー');
    await providerSelect.selectOption('openai');
    await expect(keyInput).toHaveValue('');
    expect(openAiHit).toBe(false);
    await providerSelect.selectOption('gemini');
    await expect(keyInput).toHaveValue('test-gemini-key');
    await expect(modelSelect).toHaveValue('gemini-3.5-flash-lite');

    await page.getByRole('button', { name: 'サガシモノ', exact: true }).click();

    // Gemini API（generateContent）を正常応答でモック
    let mockMode: 'patch' | 'ask' | 'error401' = 'patch';
    await page.route('**/generativelanguage.googleapis.com/v1beta/models/*:generateContent*', async (route) => {
      if (mockMode === 'error401') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: { message: 'Invalid API key' } }),
        });
        return;
      }
      const text =
        mockMode === 'patch'
          ? JSON.stringify({
              patchVersion: 1,
              ops: [
                {
                  kind: 'add',
                  name: 'モック栄養ゼリー',
                  categoryName: '非常食テストカテゴリ',
                  tagNames: ['非常用新タグ'],
                  lots: [{ expiry: '2026/12/12', qty: 3 }],
                  reason: '画像から登録',
                },
              ],
            })
          : '期限が近いものは見当たりません（モック回答）。';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          candidates: [{ content: { parts: [{ text }] } }],
        }),
      });
    });

    // 画像添付 → サムネイル確認 → 削除 → 再添付 → BYOK 差分生成 → 期限表示＆編集 → 適用
    await page.getByRole('button', { name: 'AI で登録・更新' }).click();
    const regDialog = page.getByRole('dialog');
    const fileInput = regDialog.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: makeTinyPng(),
    });
    await expect(regDialog.locator('.thumb-item')).toHaveCount(1);
    await regDialog.getByRole('button', { name: '添付画像 1 を削除' }).click();
    await expect(regDialog.locator('.thumb-item')).toHaveCount(0);

    await fileInput.setInputFiles({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: makeTinyPng(),
    });
    // テンプレート挿入チップの動作確認
    await regDialog.getByRole('button', { name: '買い物・補充' }).click();
    await expect(regDialog.locator('#ai-byok-input')).toHaveValue(/買った/);

    await regDialog.locator('#ai-byok-input').fill('ゼリーを3個追加して（2026/12/12）');
    await expect(regDialog.locator('.model-indicator')).toContainText('gemini-3.5-flash-lite');
    await regDialog.getByRole('button', { name: 'AI で差分を作成' }).click();
    await expect(regDialog.getByText('モック栄養ゼリー')).toBeVisible();
    await expect(regDialog.locator('.op-summary')).toContainText('期限: 2026-12-12 (3個)');
    await expect(regDialog.locator('.op-summary')).toContainText('非常食テストカテゴリ（新規作成）');

    // インライン編集で期限を変更して適用できること
    await regDialog.getByRole('button', { name: '編集' }).click();
    await regDialog.getByLabel('ロット 1 の期限').fill('2026-12-24');
    await expect(regDialog.locator('.op-summary')).toContainText('期限: 2026-12-24 (3個)');

    await regDialog.getByRole('button', { name: /適用（1件）/ }).click();
    await expect(regDialog).toBeHidden();

    const s = await snapshot(page);
    const addedJelly = s.doc!.membership.items.find((i) => i.name === 'モック栄養ゼリー');
    expect(addedJelly).toBeDefined();
    expect(addedJelly!.lots).toEqual([{ expiresAt: '2026-12-24', qty: 3 }]);
    expect(s.highlights).toContain(addedJelly!.id);

    // 適用トースト内の「元に戻す」ボタンで 1 クリック巻き戻しできること
    const toastUndo = page.locator('.toast').getByRole('button', { name: '元に戻す' });
    await expect(toastUndo).toBeVisible();
    await toastUndo.click();
    const afterUndo = await snapshot(page);
    expect(afterUndo.doc!.membership.items.some((i) => i.name === 'モック栄養ゼリー')).toBe(false);

    // AI に相談（プリセット質問チップ & 401 エラー）
    mockMode = 'ask';
    await page.getByRole('button', { name: 'AI に相談' }).click();
    const ask2 = page.getByRole('dialog');
    await ask2.getByRole('button', { name: '期限が近いものは何がある？' }).click();
    await expect(ask2.locator('.answer-body')).toContainText('モック回答');

    mockMode = 'error401';
    await ask2.getByRole('button', { name: 'ストックが不足しているものは？' }).click();
    await expect(ask2.locator('.error-box')).toBeVisible();
    await ask2.getByRole('button', { name: '閉じる', exact: true }).first().click();
  });

  await test.step('SC-10-5 ダークテーマ＆モバイル幅（390x844）でモーダルがビューポート内に収まる', async () => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByText('ダーク', { exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });

    await page.getByRole('button', { name: 'サガシモノ', exact: true }).click();
    await page.getByRole('button', { name: 'AI で登録・更新' }).click();
    const regBox = await page.locator('.modal-panel').boundingBox();
    expect(regBox).not.toBeNull();
    expect(regBox!.width).toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: 'キャンセル' }).click();

    await page.getByRole('button', { name: 'AI に相談' }).click();
    const askBox = await page.locator('.modal-panel').boundingBox();
    expect(askBox).not.toBeNull();
    expect(askBox!.width).toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: '閉じる', exact: true }).first().click();
  });

  await test.step('SC-10-6 コンソールエラー 0 件・文書整合性', async () => {
    await expectHealthy(page);
  });
});
