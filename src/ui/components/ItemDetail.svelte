<script lang="ts">
  import { tick } from 'svelte';
  import { autofocus } from '../actions';
  import { getApp } from '../context';
  import type { Id, Tag } from '../../core/types';
  import {
    updateItem,
    moveItems,
    setItemsCategory,
    addTagToItems,
    removeTagFromItems,
    adjustItemQty,
    addItemLot,
    removeItemLot,
  } from '../../core/ops/items';
  import {
    daysUntilExpiry,
    formatExpiryLabel,
    getEffectiveWarnDays,
    getExpiryStatus,
    getTotalQty,
    isStockLow,
    isValidExpiryDate,
    sortLots,
  } from '../../core/stock';
  import { removeNotice } from '../../core/ops/notices';
  import {
    planRemoveStorage,
    removeStorage,
  } from '../../core/ops/storage';
  import { formatPlacePath, kuukanOfPlace } from '../../core/places';
  import { timestampOfV7 } from '../../core/ids';
  import PlacePicker from './PlacePicker.svelte';
  import CategoryPicker from './CategoryPicker.svelte';
  import TagPicker from './TagPicker.svelte';
  import { getBadgeStyle } from '../color';
  import { tryGetViewUi } from '../view/viewUi.svelte';

  interface Props {
    id: Id;
    onClose: () => void;
  }

  let { id, onClose }: Props = $props();
  const app = getApp();

  const item = $derived($app.doc?.membership.items.find((i) => i.id === id));

  $effect(() => {
    if (!item) {
      onClose();
    }
  });

  let nameInput = $state('');
  let summaryInput = $state('');
  let qtyInput = $state('');

  let isAddingSummary = $state(false);
  let isAddingQty = $state(false);
  let isAddingLot = $state(false);
  let dateGranularity = $state<'month' | 'day'>('month');
  let newExpiryInput = $state('');
  let newLotQtyInput = $state('1');

  let showPlacePicker = $state(false);
  let showCategoryPicker = $state(false);
  let showTagPicker = $state(false);
  let bodyEl = $state<HTMLDivElement | null>(null);

  $effect(() => {
    const _currentId = id;
    isAddingLot = false;
    bodyEl?.scrollTo({ top: 0 });
  });

  $effect(() => {
    if (item) {
      nameInput = item.name;
      summaryInput = item.summary ?? '';
      qtyInput = item.qty !== undefined ? String(item.qty) : '';
    }
  });

  const isConsumable = $derived(Boolean(item?.stock?.managed));
  const isExpiryManaged = $derived(
    Boolean(item && ((item.lots && item.lots.length > 0) || isAddingLot)),
  );
  const totalQty = $derived(item ? getTotalQty(item) : null);
  const expiryStatus = $derived(
    item ? getExpiryStatus(item, $app.defaultWarnDays) : 'none',
  );
  const lowStock = $derived(item ? isStockLow(item) : false);
  const sortedLots = $derived(item?.lots ? sortLots(item.lots) : []);
  const effectiveWarnDays = $derived(
    item ? getEffectiveWarnDays(item, $app.defaultWarnDays) : $app.defaultWarnDays,
  );

  function openAddLot(): void {
    isAddingLot = true;
    const d = new Date();
    d.setMonth(d.getMonth() + 6);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    newExpiryInput = dateGranularity === 'month' ? `${y}-${m}` : `${y}-${m}-${day}`;
    newLotQtyInput = isConsumable ? '1' : '';
  }

  function switchGranularity(next: 'month' | 'day'): void {
    if (dateGranularity === next) return;
    dateGranularity = next;
    if (next === 'month' && newExpiryInput.length >= 7) {
      newExpiryInput = newExpiryInput.slice(0, 7);
    } else if (next === 'day' && /^\d{4}-\d{2}$/.test(newExpiryInput)) {
      newExpiryInput = `${newExpiryInput}-01`;
    }
  }

  function commitAddLot(): void {
    if (!item) return;
    const trimmed = newExpiryInput.trim();
    if (!isValidExpiryDate(trimmed)) {
      app.showToast('error', '期限は YYYY-MM または YYYY-MM-DD 形式で入力してください');
      return;
    }
    const parsedQty =
      isConsumable && String(newLotQtyInput ?? '').trim() !== ''
        ? Math.max(1, Math.floor(Number(newLotQtyInput) || 1))
        : undefined;
    app.apply((doc, ctx) =>
      addItemLot(
        doc,
        id,
        { expiresAt: trimmed, ...(parsedQty !== undefined ? { qty: parsedQty } : {}) },
        ctx,
      ),
    );
    isAddingLot = false;
  }

  function toggleExpiryManaged(enabled: boolean): void {
    if (!item) return;
    if (enabled) {
      openAddLot();
      void tick().then(() => {
        bodyEl?.scrollTo({ top: 0, behavior: 'smooth' });
      });
    } else {
      isAddingLot = false;
      const savedQty = isConsumable ? (totalQty ?? 0) : undefined;
      app.apply((doc, ctx) =>
        updateItem(
          doc,
          id,
          {
            lots: null,
            warnDays: null,
            ...(savedQty !== undefined ? { qty: savedQty } : {}),
          },
          ctx,
        ),
      );
    }
  }

  function toggleConsumable(enabled: boolean): void {
    if (!item) return;
    if (enabled) {
      const nextTarget = item.stock?.targetQty ?? Math.max(1, totalQty ?? 1);
      const nextStock = {
        managed: true,
        targetQty: nextTarget,
        ...(item.stock?.warnDays !== undefined ? { warnDays: item.stock.warnDays } : {}),
      };
      const hasLots = Boolean(item.lots && item.lots.length > 0);
      const needsLotQty = hasLots && !item.lots!.some((l) => typeof l.qty === 'number');
      app.apply((doc, ctx) =>
        updateItem(
          doc,
          id,
          {
            stock: nextStock,
            ...(needsLotQty ? { lots: item.lots!.map((l) => ({ ...l, qty: l.qty ?? 1 })) } : {}),
            ...(!hasLots && typeof item.qty !== 'number' ? { qty: 1 } : {}),
          },
          ctx,
        ),
      );
    } else {
      // 消耗品管理を OFF にする際は、期限ロット内の数量（qty）も除去して幽霊数量や qty 排他違反を防ぐ
      const hasLotQty = Boolean(item.lots?.some((l) => typeof l.qty === 'number'));
      const cleanedLots = hasLotQty
        ? item.lots!
            .filter((l) => Boolean(l.expiresAt))
            .map((l) => ({ expiresAt: l.expiresAt! }))
        : undefined;
      app.apply((doc, ctx) =>
        updateItem(
          doc,
          id,
          {
            stock: null,
            ...(hasLotQty
              ? { lots: cleanedLots && cleanedLots.length > 0 ? cleanedLots : null }
              : {}),
          },
          ctx,
        ),
      );
    }
  }

  function updateTargetQty(value: string): void {
    if (!item) return;
    const trimmed = value.trim();
    if (trimmed === '') {
      const nextStock = {
        managed: true,
        ...(item.stock?.warnDays !== undefined ? { warnDays: item.stock.warnDays } : {}),
      };
      app.apply((doc, ctx) => updateItem(doc, id, { stock: nextStock }, ctx));
      return;
    }
    const num = Math.floor(Number(trimmed));
    if (!Number.isInteger(num) || num < 0) return;
    app.apply((doc, ctx) =>
      updateItem(
        doc,
        id,
        {
          stock: {
            managed: true,
            targetQty: num,
            ...(item.stock?.warnDays !== undefined ? { warnDays: item.stock.warnDays } : {}),
          },
        },
        ctx,
      ),
    );
  }

  function updateWarnDays(value: string): void {
    if (!item) return;
    const trimmed = value.trim();
    if (trimmed === '') {
      app.apply((doc, ctx) => updateItem(doc, id, { warnDays: null }, ctx));
      return;
    }
    const num = Math.floor(Number(trimmed));
    if (!Number.isInteger(num) || num < 1) return;
    app.apply((doc, ctx) => updateItem(doc, id, { warnDays: num }, ctx));
  }

  function commitName() {
    if (!item) return;
    const trimmed = nameInput.trim();
    if (!trimmed) {
      nameInput = item.name;
      return;
    }
    if (trimmed !== item.name) {
      app.apply((doc, ctx) => updateItem(doc, id, { name: trimmed }, ctx));
    }
  }

  function commitSummary() {
    if (!item) return;
    const trimmed = summaryInput.trim();
    if (!trimmed) {
      if (item.summary !== undefined) {
        app.apply((doc, ctx) => updateItem(doc, id, { summary: null }, ctx));
      }
      isAddingSummary = false;
    } else {
      if (trimmed !== item.summary) {
        app.apply((doc, ctx) => updateItem(doc, id, { summary: trimmed }, ctx));
      }
      isAddingSummary = false;
    }
  }

  function commitQty() {
    if (!item) return;
    const trimmed = qtyInput.trim();
    if (!trimmed) {
      if (item.qty !== undefined) {
        app.apply((doc, ctx) => updateItem(doc, id, { qty: null }, ctx));
      }
      isAddingQty = false;
      return;
    }
    const num = Number(trimmed);
    if (!Number.isInteger(num) || num < 0) {
      qtyInput = item.qty !== undefined ? String(item.qty) : '';
      isAddingQty = false;
      return;
    }
    if (num !== item.qty) {
      app.apply((doc, ctx) => updateItem(doc, id, { qty: num }, ctx));
    }
    isAddingQty = false;
  }

  const currentCategory = $derived.by(() => {
    if (!item || item.category === null || !$app.doc) return null;
    return $app.doc.membership.categories.find((c) => c.id === item.category) ?? null;
  });
  const categoryName = $derived(currentCategory ? currentCategory.name : '未分類');

  const tagObjects = $derived.by(() => {
    if (!item || !$app.doc) return [];
    const tagMap = new Map($app.doc.membership.tags.map((t) => [t.id, t]));
    return item.tags
      .map((tid) => tagMap.get(tid))
      .filter((t): t is Tag => t !== undefined);
  });

  const placePathString = $derived.by(() => {
    if (!item || !$app.doc) return '';
    return formatPlacePath($app.doc, item.place);
  });

  const ui = tryGetViewUi();
  const currentKuukan = $derived($app.view?.kuukan ?? null);
  const targetKuukan = $derived.by(() => {
    if (!item || !$app.doc) return null;
    return kuukanOfPlace($app.doc, item.place);
  });
  const hasDrawing = $derived.by(() => {
    if (!targetKuukan || !$app.doc) return false;
    return $app.doc.drawing.kuukans.some((k) => k.kuukan === targetKuukan);
  });
  const hasItemDrawing = $derived.by(() => {
    if (!item || !$app.doc) return false;
    return $app.doc.drawing.items.some((d) => d.item === id);
  });

  function handleStartPlacing(): void {
    if (!item || !targetKuukan || !hasDrawing) return;
    if (ui) {
      ui.detailToRestore = id;
      if (hasItemDrawing) {
        ui.selectedDrawing = id;
        ui.attachTarget = null;
      } else {
        ui.attachTarget = id;
        ui.selectedDrawing = null;
      }
    }
    if (currentKuukan !== targetKuukan) {
      app.openView(targetKuukan);
    }
    app.setPlacing(true);
    app.showDetail(null);
  }

  const storageKuukan = $derived(
    $app.doc?.membership.kuukans.find((k) => k.owner === id),
  );
  const isStorage = $derived(storageKuukan !== undefined);

  function handleMakeStorage() {
    app.openDraft({ kind: 'storage', item: id });
  }

  function handleRemoveStorage() {
    app.requestRemoveStorage(id);
  }

  function handleDeleteItem() {
    // ふつうのモノは確認せずに消す。収納のモノは影響を見せて確認する（設計 7.5・8.4、TRS 付録B I-17）
    app.requestDeleteItem(id, onClose);
  }

  function formatNoticeDate(isoDate: string): string {
    return isoDate.slice(0, 10).replace(/-/g, '/');
  }

  const createdAtFormatted = $derived.by(() => {
    try {
      const ts = timestampOfV7(id);
      const d = new Date(ts);
      return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch {
      return '―';
    }
  });

  const updatedAtFormatted = $derived.by(() => {
    if (!item?.updatedAt) return '―';
    try {
      const d = new Date(item.updatedAt);
      return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch {
      return '―';
    }
  });
</script>

{#if item}
  <aside class="item-detail">
    <div class="header">
      <input
        type="text"
        class="name-input"
        bind:value={nameInput}
        onblur={commitName}
        onkeydown={(e) => {
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            e.stopPropagation();
            nameInput = item?.name ?? '';
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
        placeholder="名前"
      />
      <button type="button" class="close-button ghost" onclick={onClose} aria-label="詳細を閉じる">
        ✕
      </button>
    </div>

    <div class="body" bind:this={bodyEl}>
      <!-- クイック操作カード（消耗品または期限ロットがあるときだけ上部に表示） -->
      {#if isConsumable || (item.lots && item.lots.length > 0)}
        <section class="quick-stock-card">
          <div class="quick-status-row">
            {#if isConsumable}
              {@const isZero = (totalQty ?? 0) === 0}
              <div class="metric">
                <span class="metric-label">現在庫</span>
                <span class="metric-val" class:is-zero={isZero} class:is-low-warn={lowStock && !isZero}>
                  {totalQty ?? 0}
                  {#if typeof item.stock?.targetQty === 'number'}
                    <span class="metric-target">/ 目安 {item.stock.targetQty}</span>
                  {/if}
                </span>
                {#if isZero}
                  <span class="stock-pill danger">在庫 0・要補充</span>
                {:else if lowStock}
                  <span class="stock-pill warning">要補充</span>
                {/if}
              </div>
            {/if}
            {#if sortedLots[0]?.expiresAt}
              <div class="metric">
                <span class="metric-label">最短期限</span>
                <span
                  class="stock-pill"
                  class:danger={expiryStatus === 'expired'}
                  class:warning={expiryStatus === 'soon'}
                  class:neutral={expiryStatus === 'ok'}
                >
                  {formatExpiryLabel(sortedLots[0].expiresAt)}
                </span>
              </div>
            {/if}
          </div>

          <div class="quick-actions">
            {#if isConsumable}
              <button
                type="button"
                class="small step-btn"
                disabled={(totalQty ?? 0) <= 0}
                onclick={() => app.apply((doc, ctx) => adjustItemQty(doc, id, -1, undefined, ctx))}
              >
                −1 消費
              </button>
              <button
                type="button"
                class="small step-btn"
                onclick={() => app.apply((doc, ctx) => adjustItemQty(doc, id, 1, undefined, ctx))}
              >
                +1 補充
              </button>
            {/if}
          </div>
        </section>
      {/if}

      <!-- 期限ごとの在庫（クイック操作カード直下に配置し、消費・補充・ロット追加をスクロールなしで完結） -->
      {#if isExpiryManaged}
        <section class="section">
          <div class="section-header">
            <span class="section-label">期限ごとの在庫</span>
            {#if !isAddingLot}
              <button type="button" class="small ghost" onclick={openAddLot}>
                ＋追加
              </button>
            {/if}
          </div>

          {#if sortedLots.length === 0}
            <p class="muted small">登録された期限はありません</p>
          {:else}
            <ul class="lot-list">
              {#each sortedLots as lot, index (index)}
                {@const days = lot.expiresAt ? daysUntilExpiry(lot.expiresAt) : null}
                {@const isExp = days !== null && days < 0}
                {@const isSoon = days !== null && days >= 0 && days <= effectiveWarnDays}
                <li class="lot-row">
                  <span
                    class="lot-date"
                    class:is-expired={isExp}
                    class:is-soon={isSoon}
                  >
                    {lot.expiresAt ? formatExpiryLabel(lot.expiresAt) : '期限未設定'}
                  </span>
                  <div class="lot-controls">
                    {#if isConsumable}
                      <button
                        type="button"
                        class="mini-step"
                        onclick={() =>
                          app.apply((doc, ctx) =>
                            adjustItemQty(doc, id, -1, { lotIndex: index }, ctx),
                          )}
                        aria-label="このロットを1減らす"
                      >
                        −
                      </button>
                      <span class="lot-qty">{lot.qty ?? 0}</span>
                      <button
                        type="button"
                        class="mini-step"
                        onclick={() =>
                          app.apply((doc, ctx) =>
                            adjustItemQty(doc, id, 1, { lotIndex: index }, ctx),
                          )}
                        aria-label="このロットを1増やす"
                      >
                        +
                      </button>
                    {/if}
                    <button
                      type="button"
                      class="small danger ghost"
                      onclick={() => app.apply((doc, ctx) => removeItemLot(doc, id, index, ctx))}
                    >
                      削除
                    </button>
                  </div>
                </li>
              {/each}
            </ul>
          {/if}

          {#if isAddingLot}
            <div class="add-lot-form">
              <div class="granularity-row">
                <span class="small muted">入力単位:</span>
                <div class="seg-group">
                  <button
                    type="button"
                    class="seg-btn"
                    class:active={dateGranularity === 'month'}
                    onclick={() => switchGranularity('month')}
                  >
                    年月のみ
                  </button>
                  <button
                    type="button"
                    class="seg-btn"
                    class:active={dateGranularity === 'day'}
                    onclick={() => switchGranularity('day')}
                  >
                    年月日
                  </button>
                </div>
              </div>
              <div class="add-lot-inputs">
                {#if dateGranularity === 'month'}
                  <input type="month" bind:value={newExpiryInput} aria-label="期限（年月）" />
                {:else}
                  <input type="date" bind:value={newExpiryInput} aria-label="期限（年月日）" />
                {/if}
                {#if isConsumable}
                  <label class="qty-inline">
                    <span>個数</span>
                    <input type="number" min="1" bind:value={newLotQtyInput} class="narrow-input" />
                  </label>
                {/if}
              </div>
              <div class="add-lot-actions">
                <button type="button" class="small primary" onclick={commitAddLot}>
                  期限を追加
                </button>
                <button type="button" class="small" onclick={() => (isAddingLot = false)}>
                  キャンセル
                </button>
              </div>
            </div>
          {/if}

          <details class="advanced-details">
            <summary class="advanced-summary">
              通知日数の個別設定{#if item.warnDays ?? item.stock?.warnDays}・現在 {item.warnDays ?? item.stock?.warnDays}日前{/if}
            </summary>
            <div class="inline-setting-row">
              <div class="inline-setting-control">
                <input
                  id="item-warn-days"
                  type="number"
                  min="1"
                  max="365"
                  placeholder={`既定: ${$app.defaultWarnDays}`}
                  value={item.warnDays ?? item.stock?.warnDays ?? ''}
                  onchange={(e) => updateWarnDays(e.currentTarget.value)}
                  class="narrow-input"
                  aria-label="何日前から知らせるか"
                />
                <span class="small muted">日前から「間近」として表示</span>
              </div>
            </div>
          </details>
        </section>
      {/if}

      <!-- 置き場 -->
      <section class="section">
        <div class="section-header">
          <span class="section-label">置き場</span>
          <button
            type="button"
            class="small ghost"
            onclick={() => {
              showPlacePicker = true;
            }}
          >
            変更
          </button>
        </div>
        <div class="field-value place-path">
          {placePathString || '未設定'}
        </div>
        {#if hasDrawing}
          <div class="place-drawing-row">
            <button
              type="button"
              class="small place-placing-btn"
              onclick={handleStartPlacing}
              title={hasItemDrawing ? '配置図上の位置を変更します' : '配置図上にこのモノを配置します'}
            >
              {hasItemDrawing ? '位置を変更' : '配置図に配置'}
            </button>
          </div>
        {/if}
      </section>

      <!-- カテゴリ -->
      <section class="section">
        <div class="section-header">
          <span class="section-label">カテゴリ</span>
          <button
            type="button"
            class="small ghost"
            onclick={() => {
              showCategoryPicker = true;
            }}
          >
            変更
          </button>
        </div>
        <div class="field-value">
          <span
            class="chip {item.category === null ? 'muted' : ''}"
            style={getBadgeStyle(currentCategory?.color)}
          >
            {categoryName}
          </span>
        </div>
      </section>

      <!-- タグ -->
      <section class="section">
        <div class="section-header">
          <span class="section-label">タグ</span>
          <button
            type="button"
            class="small ghost"
            onclick={() => {
              showTagPicker = true;
            }}
          >
            ＋タグを追加
          </button>
        </div>
        <div class="tags-list">
          {#if tagObjects.length === 0}
            <span class="muted small">タグなし</span>
          {:else}
            {#each tagObjects as tag (tag.id)}
              <span class="chip" style={getBadgeStyle(tag.color)}>
                {tag.name}
                <button
                  type="button"
                  class="tag-remove"
                  onclick={() => {
                    app.apply((doc, ctx) => removeTagFromItems(doc, [id], tag.id, ctx));
                  }}
                  aria-label="{tag.name}を外す"
                >
                  ✕
                </button>
              </span>
            {/each}
          {/if}
        </div>
      </section>

      <!-- 概要 -->
      {#if item.summary !== undefined || isAddingSummary}
        <section class="section">
          <label for="item-summary" class="section-label">概要</label>
          <textarea
            use:autofocus={isAddingSummary}
            id="item-summary"
            bind:value={summaryInput}
            onblur={commitSummary}
            onkeydown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                summaryInput = item?.summary ?? '';
                isAddingSummary = false;
                (e.currentTarget as HTMLTextAreaElement).blur();
              }
            }}
            placeholder="概要を入力…"
            rows="3"
          ></textarea>
        </section>
      {/if}

      <!-- 数量メモ（消耗品管理OFFのときだけ従来通り表示） -->
      {#if !isConsumable && (item.qty !== undefined || isAddingQty)}
        <section class="section">
          <label for="item-qty" class="section-label">数量メモ</label>
          <input
            use:autofocus={isAddingQty}
            id="item-qty"
            type="number"
            min="0"
            step="1"
            bind:value={qtyInput}
            onblur={commitQty}
            onkeydown={(e) => {
              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
              if (e.key === 'Escape') {
                e.stopPropagation();
                qtyInput = item?.qty !== undefined ? String(item.qty) : '';
                isAddingQty = false;
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            placeholder="数量を入力…"
          />
        </section>
      {/if}

      <!-- ＋項目を追加 -->
      {#if (item.summary === undefined && !isAddingSummary) || (!isConsumable && item.qty === undefined && !isAddingQty)}
        <section class="section add-fields-section">
          <div class="add-fields-header">
            <span class="section-label">＋項目を追加</span>
          </div>
          <div class="add-buttons">
            {#if item.summary === undefined && !isAddingSummary}
              <button
                type="button"
                class="small"
                onclick={() => {
                  isAddingSummary = true;
                  summaryInput = '';
                }}
              >
                ＋概要
              </button>
            {/if}
            {#if !isConsumable && item.qty === undefined && !isAddingQty}
              <button
                type="button"
                class="small"
                onclick={() => {
                  isAddingQty = true;
                  qtyInput = '';
                }}
              >
                ＋数量メモ
              </button>
            {/if}
          </div>
        </section>
      {/if}

      <!-- 管理オプション（独立した2つのオプトイン） -->
      <section class="section">
        <span class="section-label">管理オプション</span>
        <div class="option-toggles">
          <label class="option-toggle">
            <input
              type="checkbox"
              checked={isExpiryManaged}
              onchange={(e) => toggleExpiryManaged(e.currentTarget.checked)}
            />
            <div>
              <span class="toggle-title">期限を管理する</span>
              <span class="toggle-desc">賞味期限や使用期限を年月・年月日で複数登録できます。</span>
            </div>
          </label>
          <label class="option-toggle">
            <input
              type="checkbox"
              checked={isConsumable}
              onchange={(e) => toggleConsumable(e.currentTarget.checked)}
            />
            <div>
              <span class="toggle-title">消耗品として個数管理する</span>
              <span class="toggle-desc">補充の目安とクイック増減を使えるようにします。</span>
            </div>
          </label>
        </div>
      </section>

      <!-- ストック設定 -->
      {#if isConsumable}
        <section class="section">
          <span class="section-label">ストック設定</span>
          <div class="inline-setting-row">
            <label class="small" for="item-target-qty">補充の目安</label>
            <div class="inline-setting-control">
              <input
                id="item-target-qty"
                type="number"
                min="0"
                placeholder="未設定"
                value={item.stock?.targetQty ?? ''}
                onchange={(e) => updateTargetQty(e.currentTarget.value)}
                class="narrow-input"
              />
              <span class="small muted">個未満で要補充</span>
            </div>
          </div>
        </section>
      {/if}

      <!-- 修復メモ -->
      {#if item.notices && item.notices.length > 0}
        <section class="section notices-section">
          <div class="section-label">修復メモ</div>
          <p class="muted small notice-desc">読み込み時の修復でアプリが付けた記録です。</p>
          <div class="notices-list">
            {#each item.notices as notice, index}
              <div class="notice-item">
                <div class="notice-content">
                  <span class="notice-date muted small">{formatNoticeDate(notice.at)}</span>
                  <span class="notice-text">{notice.text}</span>
                </div>
                <button
                  type="button"
                  class="small danger ghost"
                  onclick={() => {
                    app.apply((doc) => removeNotice(doc, 'item', id, index));
                  }}
                >
                  削除
                </button>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      <!-- 収納設定 -->
      <section class="section storage-section">
        <div class="section-header">
          <span class="section-label">収納</span>
          {#if isStorage}
            <span class="chip accent">収納</span>
          {/if}
        </div>
        <div class="storage-actions">
          {#if isStorage && storageKuukan}
            <button
              type="button"
              class="small"
              data-tutorial="detail-open-storage-btn"
              onclick={() => {
                app.openView(storageKuukan.id);
              }}
            >
              中を開く
            </button>
            <button type="button" class="danger small" onclick={handleRemoveStorage}>
              収納設定を削除する
            </button>
          {:else}
            <button type="button" class="small" onclick={handleMakeStorage}>
              収納として設定する
            </button>
          {/if}
        </div>
      </section>

      <!-- 削除とタイムスタンプ -->
      <section class="section footer-actions">
        <button type="button" class="danger" onclick={handleDeleteItem}>
          このモノを削除
        </button>

        <div class="timestamps muted small">
          <div>作成日時: {createdAtFormatted}</div>
          <div>更新日時: {updatedAtFormatted}</div>
        </div>
      </section>
    </div>
  </aside>
{/if}

{#if showPlacePicker && item}
  <PlacePicker
    title="置き場の変更"
    itemIds={[id]}
    current={item.place}
    onSelect={(newPlace) => {
      app.apply((doc, ctx) => moveItems(doc, [id], newPlace, ctx));
      showPlacePicker = false;
    }}
    onClose={() => {
      showPlacePicker = false;
    }}
  />
{/if}

{#if showCategoryPicker && item}
  <CategoryPicker
    title="カテゴリの変更"
    current={item.category}
    allowNone={true}
    allowCreate={true}
    onSelect={(newCat) => {
      app.apply((doc, ctx) => setItemsCategory(doc, [id], newCat, ctx));
      showCategoryPicker = false;
    }}
    onClose={() => {
      showCategoryPicker = false;
    }}
  />
{/if}

{#if showTagPicker && item}
  <TagPicker
    title="タグを追加"
    exclude={item.tags}
    allowCreate={true}
    onSelect={(newTag) => {
      app.apply((doc, ctx) => addTagToItems(doc, [id], newTag, ctx));
      showTagPicker = false;
    }}
    onClose={() => {
      showTagPicker = false;
    }}
  />
{/if}

<style>
  .item-detail {
    width: 100%;
    height: 100%;
    background: var(--surface);
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    overflow: hidden;
  }

  .header {
    display: flex;
    align-items: center;
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--border);
    gap: var(--space-2);
  }

  .name-input {
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-large);
    font-weight: 600;
    border: 1px solid transparent;
    border-bottom: 1px dotted var(--border);
    border-radius: var(--radius-small);
    background: transparent;
    padding: var(--space-1) var(--space-2);
    min-height: auto;
    color: var(--text);
  }

  .name-input:hover {
    background: var(--surface-2);
  }

  .name-input:focus {
    outline: none;
    border: 1px solid var(--focus);
    background: var(--surface);
  }

  .close-button {
    width: 28px;
    height: 28px;
    min-width: 28px;
    min-height: 28px;
    padding: 0;
    font-size: var(--font-size);
  }

  .body {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }

  .section {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }

  .section-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .section-header button {
    min-height: 24px;
    height: 24px;
    padding: 0 var(--space-2);
    margin-right: calc(-1 * var(--space-2));
  }

  .section-label {
    font-size: var(--font-size-small);
    color: var(--text-muted);
    margin: 0;
  }

  .place-path {
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  .field-value {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .chip {
    white-space: normal;
    overflow-wrap: anywhere;
    word-break: break-word;
    max-width: 100%;
    min-height: 28px;
    height: auto;
  }

  .tags-list {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }

  .tag-remove {
    border: none;
    background: transparent;
    padding: 0;
    cursor: pointer;
    font-size: 10px;
    color: var(--text-muted);
    min-height: auto;
    flex-shrink: 0;
  }

  .tag-remove:hover {
    color: var(--danger);
  }

  .add-fields-section {
    padding: var(--space-2) 0;
  }

  .add-buttons {
    display: flex;
    gap: var(--space-2);
    margin-top: var(--space-1);
  }

  .notices-section {
    background: var(--surface-2);
    padding: var(--space-3);
    border-radius: var(--radius);
    min-width: 0;
  }

  .notice-desc {
    margin: var(--space-1) 0;
  }

  .notices-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  .notice-item {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--space-2);
    background: var(--surface);
    padding: var(--space-2);
    border-radius: var(--radius-small);
    border: 1px solid var(--border);
    min-width: 0;
  }

  .notice-content {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
    flex: 1;
  }

  .notice-text {
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  textarea,
  input[type='number'] {
    max-width: 100%;
    min-width: 0;
  }

  .place-drawing-row {
    margin-top: var(--space-2);
  }

  .place-placing-btn {
    width: 100%;
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--text);
    font-size: var(--font-size-small);
    font-weight: 500;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius);
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .place-placing-btn:hover {
    background: var(--surface-3);
    border-color: var(--accent);
  }

  .storage-actions {
    display: flex;
    gap: var(--space-2);
    margin-top: var(--space-1);
    flex-wrap: wrap;
  }

  .footer-actions {
    margin-top: auto;
    padding-top: var(--space-4);
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .timestamps {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    overflow-wrap: anywhere;
  }

  @media (max-width: 767px) {
    .item-detail {
      position: absolute;
      inset: 0;
      width: 100%;
      z-index: 10;
      border-left: none;
    }
  }

  .quick-stock-card {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: var(--space-3);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .quick-status-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-3);
    align-items: center;
    justify-content: space-between;
  }

  .metric {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }

  .metric-label {
    font-size: var(--font-size-small);
    color: var(--text-muted);
  }

  .metric-val {
    font-size: 18px;
    font-weight: 700;
  }

  .metric-val.is-zero {
    color: var(--danger);
  }

  .metric-val.is-low-warn {
    color: var(--warning);
  }

  .metric-target {
    font-size: var(--font-size-small);
    font-weight: 400;
    color: var(--text-muted);
  }

  .quick-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .step-btn {
    font-weight: 600;
  }

  .stock-pill {
    display: inline-flex;
    align-items: center;
    font-size: var(--font-size-tiny);
    font-weight: 600;
    padding: 2px 8px;
    border-radius: var(--radius-pill);
  }

  .stock-pill.danger {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .stock-pill.warning {
    background: var(--warning-soft);
    color: var(--warning);
  }

  .stock-pill.neutral {
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--text-muted);
  }

  .option-toggles {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .option-toggle {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg);
    cursor: pointer;
  }

  .option-toggle input {
    margin-top: 3px;
  }

  .toggle-title {
    display: block;
    font-size: var(--font-size-small);
    font-weight: 600;
  }

  .toggle-desc {
    display: block;
    font-size: var(--font-size-tiny);
    color: var(--text-muted);
  }

  .lot-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .lot-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg);
  }

  .lot-date {
    font-size: var(--font-size-small);
    font-weight: 500;
  }

  .lot-date.is-expired {
    color: var(--danger);
    font-weight: 600;
  }

  .lot-date.is-soon {
    color: var(--warning);
    font-weight: 600;
  }

  .lot-controls {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .mini-step {
    min-width: 30px;
    min-height: 30px;
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-small);
    background: var(--surface);
    color: var(--text);
    font-weight: 600;
    cursor: pointer;
  }

  .lot-qty {
    min-width: 24px;
    text-align: center;
    font-size: var(--font-size-small);
    font-weight: 600;
  }

  .add-lot-form {
    padding: var(--space-3);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface-2);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .granularity-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    flex-wrap: wrap;
  }

  .seg-group {
    display: inline-flex;
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
    overflow: hidden;
  }

  .seg-btn {
    border: none;
    background: var(--surface);
    color: var(--text);
    font-size: var(--font-size-tiny);
    padding: 4px 8px;
    cursor: pointer;
  }

  .seg-btn.active {
    background: var(--accent);
    color: var(--accent-text);
  }

  .add-lot-inputs {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    flex-wrap: wrap;
  }

  .qty-inline {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--font-size-small);
  }

  .narrow-input {
    width: 112px;
    min-height: var(--touch-compact);
    padding: 4px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-small);
    background: var(--surface);
    color: var(--text);
  }

  .add-lot-actions {
    display: flex;
    gap: var(--space-2);
  }

  .inline-setting-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: var(--space-1);
  }

  .inline-setting-control {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .advanced-details {
    margin-top: var(--space-1);
    border-top: 1px dashed var(--border);
    padding-top: var(--space-2);
  }

  .advanced-summary {
    font-size: var(--font-size-small);
    color: var(--text-muted);
    cursor: pointer;
    user-select: none;
  }
</style>
