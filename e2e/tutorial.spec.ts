import { test, expect } from '@playwright/test';

test.describe('対話型チュートリアル', () => {
  test('見本データ起動時のウェルカムモーダルから基本編(全7手順)→応用編(全7手順)を実操作で完走できる', async ({ page }) => {
    await page.goto('/');

    // 1. スタート画面から見本データを開くと、チュートリアルモーダルが自動で開く
    await page.getByRole('button', { name: /見本データですぐ触ってみる/ }).click();
    const modal = page.getByRole('dialog', { name: 'アレココ操作チュートリアル' });
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('button', { name: 'チュートリアル選択を閉じる' })).toBeHidden();
    await modal.locator('[data-tutorial-course="basic"]').click();

    const card = page.locator('[data-tutorial-card="true"]');
    await expect(card).toBeVisible();
    await expect(page.locator('[data-tutorial-badge="true"]')).toContainText('チュートリアル中・保存されません');
    await expect(card).toContainText('1 / 7');

    // Step 1: Room A を開く
    await page.getByRole('button', { name: 'Room A', exact: true }).click();
    await expect(card).toContainText('2 / 7');

    // 脱線テスト: 管理画面へ移動すると「この手順の画面へ戻る」が出る
    await page.getByRole('button', { name: '管理', exact: true }).click();
    await expect(card.getByRole('button', { name: 'この手順の画面へ戻る' })).toBeVisible();
    await card.getByRole('button', { name: 'この手順の画面へ戻る' }).click();
    await expect(card.getByRole('button', { name: 'この手順の画面へ戻る' })).toBeHidden();

    // Step 2: 配置図のエリアを押して絞り込む
    const areaPoly = page.locator('[data-tutorial="view-area-any"]').first();
    await areaPoly.click({ position: { x: 40, y: 40 } });
    await expect(card).toContainText('3 / 7');

    // Step 3: 棚A1 を開く（右リストの「開く」ボタン）
    await page.locator('[data-tutorial^="view-storage-open-"]').last().click();
    await expect(card).toContainText('4 / 7');

    // Step 4: モノを1つ追加する
    await page.locator('[data-tutorial="view-add-item-btn"]').click();
    const addInput = page.getByPlaceholder('モノの名前', { exact: true });
    await addInput.fill('チュートリアル電池');
    await page.getByRole('button', { name: '追加', exact: true }).click();
    // 「モノの追加」モーダルが出た場合は「追加」を押す
    const createModal = page.getByRole('dialog', { name: 'モノの追加' });
    await createModal.waitFor({ state: 'visible', timeout: 3000 });
    await createModal.getByRole('button', { name: '追加', exact: true }).click();
    await expect(card).toContainText('5 / 7');

    // Step 5: サガシモノを開く
    await page.locator('[data-tutorial="nav-search-desktop"]').click();
    await expect(card).toContainText('6 / 7');

    // Step 6: 0件検索ではヒント表示、漢字「電池」で進行
    const searchInput = page.locator('[data-tutorial="search-input"]');
    await searchInput.fill('存在しないキーワードXYZ');
    await expect(card).toContainText('一致するモノがありません');
    await expect(card).toContainText('6 / 7');
    await searchInput.fill('電池');
    await expect(card).toContainText('7 / 7');

    // Step 7: 「クウカンで見る」でジャンプ -> 基本編完了
    await page.locator('[data-tutorial="search-show-in-view"]').first().click();
    await expect(card).toContainText('基本編を完了しました');

    // 完了カードから「続けて配置図の編集編へ」
    await card.getByRole('button', { name: /続けて配置図の編集編/ }).click();
    await expect(card).toContainText('配置図の編集編');
    await expect(card).toContainText('1 / 7');

    // 折り畳み・展開チェック
    await card.getByRole('button', { name: 'チュートリアルを小さく畳む' }).click();
    await expect(card.getByRole('button', { name: 'チュートリアルを展開' })).toBeVisible();
    await card.getByRole('button', { name: 'チュートリアルを展開' }).click();

    // 応用 Step 1: モノを配置
    await page.locator('[data-tutorial="view-placing-btn"]').click();
    await expect(card).toContainText('2 / 7');

    // 応用 Step 2: 未配置モノを選んで図の上に四角ドラッグ配置
    await page.locator('[data-tutorial="view-place-item-btn"]').first().click();
    await expect(card).toContainText('配置図の上に置く');
    const viewCanvas = page.locator('[data-tutorial="view-canvas"] svg').first();
    const box = await viewCanvas.boundingBox();
    expect(box).not.toBeNull();
    const sx = box!.x + box!.width * 0.28;
    const sy = box!.y + box!.height * 0.72;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 60, sy + 40, { steps: 5 });
    await page.mouse.up();
    await expect(card).toContainText('3 / 7');

    // 応用 Step 3: 配置を終了
    await page.locator('[data-tutorial="view-placing-done-btn"]').click();
    await expect(card).toContainText('4 / 7');

    // 応用 Step 4: クウカン編集を開く
    await page.locator('[data-tutorial="view-edit-btn"]').click();
    await expect(card).toContainText('5 / 7');

    // 応用 Step 5: 左右に分ける -> フリースペース付近をクリック
    await page.locator('[data-tutorial="editor-split-tools"]').getByRole('button', { name: '左右に分ける' }).click();
    await expect(card).toContainText('エリアを分ける');
    const editorSvg = page.locator('[data-tutorial="editor-canvas"] svg').first();
    const eBox = await editorSvg.boundingBox();
    expect(eBox).not.toBeNull();
    await page.mouse.click(eBox!.x + eBox!.width * 0.5, eBox!.y + eBox!.height * 0.75);
    await expect(card).toContainText('6 / 7');

    // 応用 Step 6: マーカー（点） -> 図をクリック
    await page.locator('[data-tutorial="editor-marker-tools"]').getByRole('button', { name: '点マーカー' }).click();
    await expect(card).toContainText('配置図にマーカーを置く');
    const eBox2 = await editorSvg.boundingBox();
    expect(eBox2).not.toBeNull();
    await editorSvg.click({ position: { x: Math.round(eBox2!.width * 0.55), y: Math.round(eBox2!.height * 0.72) } });
    await expect(card).toContainText('7 / 7');

    // 応用 Step 7: 編集を終了 -> 完了（ずれ確認ダイアログが出た場合は確定して出る）
    await page.locator('[data-tutorial="editor-done-btn"]').click();
    const relocateBtn = page.getByRole('button', { name: '置き場を変えて出る' });
    if (await relocateBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
      await relocateBtn.click();
    }
    await expect(card).toContainText('配置図の編集編を完了しました');

    // 終了して元の見本画面へ戻る
    await card.getByRole('button', { name: '終了して元の画面へ' }).click();
    await expect(card).toBeHidden();
    await expect(page.locator('[data-sample-guide-banner="true"]')).toBeVisible();
    // 案内バナーを閉じられることも確認
    await page.locator('[data-sample-guide-banner="true"]').getByRole('button', { name: 'チュートリアル案内を閉じる' }).click();
    await expect(page.locator('[data-sample-guide-banner="true"]')).toBeHidden();
  });

  test('「見本を自由に触る」で閉じた後、ヘルプから起動・終了すると元の画面へ復元される', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /見本データですぐ触ってみる/ }).click();
    const welcomeModal = page.getByRole('dialog', { name: 'アレココ操作チュートリアル' });
    await expect(welcomeModal).toBeVisible();
    await welcomeModal.getByRole('button', { name: '見本を自由に触る' }).click();
    await expect(welcomeModal).toBeHidden();

    await page.getByRole('button', { name: '物置', exact: true }).click();
    await expect(page.getByRole('heading', { name: /物置 のモノ/ })).toBeVisible();

    // ヘルプを開いてコース選択モーダルの開閉と起動を確認
    await page.getByRole('button', { name: /ヘルプ/ }).click();
    await page.getByRole('button', { name: 'チュートリアルを始める' }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    await page.getByRole('button', { name: /ヘルプ/ }).click();
    await page.getByRole('button', { name: 'チュートリアルを始める' }).click();
    await page.getByRole('dialog').locator('[data-tutorial-course="basic"]').click();

    const card = page.locator('[data-tutorial-card="true"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText('1 / 7');

    // 途中終了 -> 元の「物置」画面へ戻る
    await card.getByRole('button', { name: 'チュートリアルを終了' }).click();
    await expect(card).toBeHidden();
    await expect(page.getByRole('heading', { name: /物置 のモノ/ })).toBeVisible();
  });
});
