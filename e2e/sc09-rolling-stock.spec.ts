// SC-09 ローリングストック・期限管理（Phase 1 E2E）

import { test, expect, type Page } from '@playwright/test';
import { expectHealthy, openSample, snapshot } from './support/app';

function itemRows(page: Page) {
  return page.getByRole('table').getByRole('row').filter({ has: page.getByRole('checkbox') });
}

test('SC-09 ローリングストックの期限・在庫操作、プリセット絞り込み、PC/モバイルのドロワー切替', async ({ page }) => {
  await test.step('SC-09-1 PC幅（1280x800）でサガシモノから詳細を開くと 2ペイン（backdrop 非表示）になる', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openSample(page);
    await page.getByRole('button', { name: 'サガシモノ', exact: true }).click();
    await expect(page.getByRole('table')).toBeVisible();

    await itemRows(page).filter({ hasText: '単3電池' }).first().click();
    const drawer = page.locator('aside.detail-drawer');
    await expect(drawer).toBeVisible();
    await expect(page.locator('.detail-backdrop')).toBeHidden();
  });

  await test.step('SC-09-2 詳細画面で期限管理・消耗品管理を ON にして目標数・別期限を追加し、補充・消費を行う', async () => {
    const drawer = page.locator('aside.detail-drawer');
    const stockToggle = drawer.getByLabel(/消耗品として個数管理する/);
    if (!(await stockToggle.isChecked())) {
      await stockToggle.check();
    }

    // 目標在庫数を設定（現在庫8より大きくして「要補充」対象にする）
    const targetInput = drawer.locator('#item-target-qty');
    await targetInput.fill('10');
    await targetInput.dispatchEvent('change');

    const expiryToggle = drawer.getByLabel(/期限を管理する/);
    if (!(await expiryToggle.isChecked())) {
      await expiryToggle.check();
    }

    // 期限を追加（toggleExpiryManaged(true) でフォームが開いていない場合のみ「＋ 追加」を押す）
    const addBtn = drawer.getByRole('button', { name: '＋ 追加' });
    if (await addBtn.isVisible()) {
      await addBtn.click();
    }
    await drawer.getByRole('button', { name: '年月日', exact: true }).click();
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await drawer.getByLabel('期限（年月日）').fill(tomorrow);
    await drawer.locator('.add-lot-inputs input[type="number"]').fill('3');
    await drawer.getByRole('button', { name: '期限を追加', exact: true }).click();

    // +1 補充 → −1 消費
    await drawer.getByRole('button', { name: '+1 補充' }).click();
    await drawer.getByRole('button', { name: '−1 消費' }).click();

    const s = await snapshot(page);
    const denchi = s.doc!.membership.items.find((i) => i.name === '単3電池');
    expect(denchi).toBeDefined();
    expect(denchi?.stock?.managed).toBe(true);
    expect(denchi?.stock?.targetQty).toBe(10);
    expect(denchi?.lots?.some((l) => l.expiresAt === tomorrow)).toBe(true);

    // プリセット絞り込み（期限切れ・間近 / 要補充）
    await page.getByRole('button', { name: '期限切れ・間近', exact: true }).click();
    await expect(itemRows(page).filter({ hasText: '単3電池' })).toHaveCount(1);

    await page.getByRole('button', { name: '要補充', exact: true }).click();
    await expect(itemRows(page).filter({ hasText: '単3電池' })).toHaveCount(1);

    await page.getByRole('button', { name: 'すべて', exact: true }).click();
  });

  await test.step('SC-09-3 モバイル幅（390x844）では詳細ドロワーがオーバーレイ（backdrop 表示）になり背景クリックで閉じる', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    const backdrop = page.locator('.detail-backdrop');
    await expect(backdrop).toBeVisible();
    await backdrop.click({ position: { x: 10, y: 10 }, force: true });
    await expect(page.locator('aside.detail-drawer')).toBeHidden();
  });

  await test.step('SC-09-4 コンソールエラー 0 件・文書整合性', async () => {
    await expectHealthy(page);
  });
});
