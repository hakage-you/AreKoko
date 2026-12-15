<script lang="ts">
  import { getApp } from '../context';
  import { searchItems, isEmptyQuery, type SearchQuery, type SearchSort } from '../../search/search';
  import type { SavedSearch } from '../../core/types';
  import SearchBar from '../components/SearchBar.svelte';
  import ItemTable from '../components/ItemTable.svelte';
  import BulkBar from '../components/BulkBar.svelte';
  import ItemDetail from '../components/ItemDetail.svelte';
  import AiRegisterModal from '../components/AiRegisterModal.svelte';
  import AiAskModal from '../components/AiAskModal.svelte';

  const app = getApp();

  let aiRegisterOpen = $state(false);
  let aiAskOpen = $state(false);

  const results = $derived(
    $app.doc
      ? searchItems($app.doc, $app.query, { defaultWarnDays: $app.defaultWarnDays })
      : [],
  );

  const hasStockOrExpiryItems = $derived(
    Boolean(
      $app.doc?.membership.items.some(
        (it) => it.stock?.managed || (it.lots && it.lots.length > 0),
      ),
    ),
  );

  const savedSearches = $derived($app.doc?.savedSearches ?? []);

  const showPresetBar = $derived(
    hasStockOrExpiryItems ||
      savedSearches.length > 0 ||
      !isEmptyQuery($app.query),
  );

  let savingPreset = $state(false);
  let newPresetName = $state('');
  let selectedSavedPresetId = $state<string | null>(null);
  let savedMenuOpen = $state(false);
  let savedTriggerEl = $state<HTMLButtonElement | null>(null);
  let savedMenuEl = $state<HTMLDivElement | null>(null);
  let savedMenuPos = $state({ top: 0, left: 8 });

  function updateSavedMenuPos(): void {
    if (!savedTriggerEl) return;
    const rect = savedTriggerEl.getBoundingClientRect();
    const menuWidth = 264;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
    savedMenuPos = { top: rect.bottom + 4, left };
  }

  function toggleSavedMenu(): void {
    if (savedMenuOpen) {
      savedMenuOpen = false;
      return;
    }
    updateSavedMenuPos();
    savedMenuOpen = true;
  }

  function submitSavePreset(e: Event): void {
    e.preventDefault();
    if (!newPresetName.trim()) return;
    const createdId = app.saveSearchPreset(newPresetName, $app.query);
    if (createdId) {
      selectedSavedPresetId = createdId;
    }
    newPresetName = '';
    savingPreset = false;
  }

  function hasExtraFilter(q: SearchQuery): boolean {
    return Boolean(
      q.text?.trim() ||
        q.category !== undefined ||
        (q.tags && q.tags.ids.length > 0) ||
        q.place !== undefined ||
        q.unsetOnly ||
        q.storageOnly,
    );
  }

  function isBuiltinActive(kind: 'all' | 'expiring' | 'low' | 'managed'): boolean {
    if (activeSavedPreset) return false;
    const q = $app.query;
    if (kind === 'all') {
      return isEmptyQuery(q) && (q.sort ?? 'default') === 'default';
    }
    if (hasExtraFilter(q)) return false;
    if (kind === 'expiring') return q.expiry === 'expired-or-soon' && !q.stock;
    if (kind === 'low') return q.stock === 'low' && !q.expiry;
    return q.stock === 'managed' && !q.expiry;
  }

  function applyBuiltinPreset(kind: 'all' | 'expiring' | 'low' | 'managed'): void {
    selectedSavedPresetId = null;
    if (kind === 'all') app.setQuery({});
    else if (kind === 'expiring') app.setQuery({ expiry: 'expired-or-soon', sort: 'expiry-asc' });
    else if (kind === 'low') app.setQuery({ stock: 'low', sort: 'qty-asc' });
    else app.setQuery({ stock: 'managed', sort: 'expiry-asc' });
  }

  function isSameQuery(a: SearchQuery, b: SearchQuery): boolean {
    const aTags = a.tags ? `${a.tags.mode}:${[...a.tags.ids].sort().join(',')}` : '';
    const bTags = b.tags ? `${b.tags.mode}:${[...b.tags.ids].sort().join(',')}` : '';
    return (
      (a.text ?? '') === (b.text ?? '') &&
      a.category === b.category &&
      aTags === bTags &&
      a.place === b.place &&
      Boolean(a.unsetOnly) === Boolean(b.unsetOnly) &&
      Boolean(a.storageOnly) === Boolean(b.storageOnly) &&
      (a.expiry ?? undefined) === (b.expiry ?? undefined) &&
      (a.stock ?? undefined) === (b.stock ?? undefined) &&
      (a.sort ?? 'default') === (b.sort ?? 'default')
    );
  }

  function isEmptyCondition(q: SearchQuery): boolean {
    return isEmptyQuery(q) && (q.sort ?? 'default') === 'default';
  }

  const activeSavedPreset = $derived.by(() => {
    if (!selectedSavedPresetId) return null;
    const preset = savedSearches.find((p) => p.id === selectedSavedPresetId);
    if (!preset) return null;
    return isSameQuery($app.query, preset.query) ? preset : null;
  });

  $effect(() => {
    if (selectedSavedPresetId !== null && activeSavedPreset === null) {
      selectedSavedPresetId = null;
    }
  });

  function applySavedPreset(preset: SavedSearch): void {
    selectedSavedPresetId = preset.id;
    app.setQuery({
      ...preset.query,
      ...(preset.query.tags
        ? { tags: { mode: preset.query.tags.mode, ids: [...preset.query.tags.ids] } }
        : {}),
    });
    savedMenuOpen = false;
    if (isEmptyCondition(preset.query)) {
      app.showToast('info', `「${preset.name}」には有効な条件がないため、すべて表示します`);
    }
  }

  function removeSavedPreset(id: string): void {
    const remaining = savedSearches.length - 1;
    if (selectedSavedPresetId === id) {
      selectedSavedPresetId = null;
    }
    app.deleteSearchPreset(id);
    if (remaining <= 0) {
      savedMenuOpen = false;
    }
  }

  $effect(() => {
    if (!savedMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (savedTriggerEl?.contains(target) || savedMenuEl?.contains(target))
      ) {
        return;
      }
      savedMenuOpen = false;
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        savedMenuOpen = false;
      }
    };
    const handleReposition = () => {
      updateSavedMenuPos();
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
    };
  });

  function handleSortChange(e: Event): void {
    const sort = (e.currentTarget as HTMLSelectElement).value as SearchSort;
    if (sort === 'default') {
      const next = { ...$app.query };
      delete next.sort;
      app.setQuery(next);
    } else {
      app.setQuery({ ...$app.query, sort });
    }
  }

  function handleSelectAll(): void {
    const next = new Set($app.selection);
    for (const it of results) {
      next.add(it.id);
    }
    app.setSelection(next);
  }

  function handleDeselectAll(): void {
    app.setSelection([]);
  }

  $effect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && $app.detail) {
        app.showDetail(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  });
</script>

<div class="search-screen">
  <div class="main-content">
    <SearchBar />

    {#if showPresetBar}
      <div class="preset-bar">
        <div class="preset-chips">
          {#if hasStockOrExpiryItems}
            <button
              type="button"
              class="preset-chip"
              class:active={isBuiltinActive('all')}
              onclick={() => applyBuiltinPreset('all')}
            >
              すべて
            </button>
            <button
              type="button"
              class="preset-chip"
              class:active={isBuiltinActive('expiring')}
              onclick={() => applyBuiltinPreset('expiring')}
            >
              期限切れ・間近
            </button>
            <button
              type="button"
              class="preset-chip"
              class:active={isBuiltinActive('low')}
              onclick={() => applyBuiltinPreset('low')}
            >
              要補充
            </button>
            <button
              type="button"
              class="preset-chip"
              class:active={isBuiltinActive('managed')}
              onclick={() => applyBuiltinPreset('managed')}
            >
              消耗品すべて
            </button>
          {/if}

          {#if savedSearches.length > 0}
            {#if hasStockOrExpiryItems}
              <span class="preset-divider" aria-hidden="true"></span>
            {/if}
            <button
              type="button"
              class="saved-conditions-btn"
              class:active={Boolean(activeSavedPreset)}
              class:open={savedMenuOpen}
              bind:this={savedTriggerEl}
              aria-expanded={savedMenuOpen}
              aria-haspopup="menu"
              onclick={toggleSavedMenu}
            >
              <svg
                class="preset-bookmark-icon"
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M4 2.5h8a.5.5 0 0 1 .5.5v10.5L8 10.75 3.5 13.5V3a.5.5 0 0 1 .5-.5z" />
              </svg>
              <span class="saved-conditions-label">
                {#if activeSavedPreset}
                  保存した条件: {activeSavedPreset.name}
                {:else}
                  保存した条件 {savedSearches.length}
                {/if}
              </span>
              <span class="saved-caret" aria-hidden="true">▾</span>
            </button>
          {/if}

          {#if !savingPreset}
            <button
              type="button"
              class="ghost small preset-save-link"
              onclick={() => {
                savedMenuOpen = false;
                savingPreset = true;
              }}
            >
              ＋今の条件を保存
            </button>
          {:else}
            <form class="save-preset-form" onsubmit={submitSavePreset}>
              <input
                type="text"
                bind:value={newPresetName}
                placeholder="条件名…"
                class="preset-name-input"
                aria-label="保存する条件名"
              />
              <button type="submit" class="small primary">保存</button>
              <button
                type="button"
                class="small"
                onclick={() => {
                  savingPreset = false;
                  newPresetName = '';
                }}
              >
                キャンセル
              </button>
            </form>
          {/if}
        </div>
      </div>

      {#if savedMenuOpen && savedSearches.length > 0}
        <div
          class="saved-menu"
          role="menu"
          aria-label="保存した条件"
          bind:this={savedMenuEl}
          style="top: {savedMenuPos.top}px; left: {savedMenuPos.left}px;"
        >
          <div class="saved-menu-header">
            <span>保存した条件</span>
            <span class="muted">{savedSearches.length}件</span>
          </div>
          <ul class="saved-menu-list">
            {#each savedSearches as preset (preset.id)}
              {@const isActive = activeSavedPreset?.id === preset.id}
              {@const isEmpty = isEmptyCondition(preset.query)}
              <li class="saved-menu-row" class:active={isActive}>
                <button
                  type="button"
                  class="saved-menu-apply"
                  role="menuitem"
                  title={preset.name}
                  onclick={() => applySavedPreset(preset)}
                >
                  <span class="saved-menu-check" aria-hidden="true">{isActive ? '✓' : ''}</span>
                  <span class="saved-menu-name">{preset.name}</span>
                  {#if isEmpty}
                    <span
                      class="saved-menu-empty-tag"
                      title="参照していたタグ・カテゴリ・置き場が削除されたか、条件が空です"
                    >
                      条件なし
                    </span>
                  {/if}
                </button>
                <button
                  type="button"
                  class="saved-menu-del"
                  aria-label="{preset.name}を削除"
                  onclick={() => removeSavedPreset(preset.id)}
                >
                  削除
                </button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}

    <div class="toolbar">
      <div class="grouping-controls">
        <span class="toolbar-label">まとめ方:</span>
        <div class="button-group" role="group" aria-label="まとめ方">
          <button
            type="button"
            class="group-btn"
            class:active={$app.grouping === 'none'}
            onclick={() => app.setGrouping('none')}
          >
            なし
          </button>
          <button
            type="button"
            class="group-btn"
            class:active={$app.grouping === 'category'}
            onclick={() => app.setGrouping('category')}
          >
            カテゴリ
          </button>
          <button
            type="button"
            class="group-btn"
            class:active={$app.grouping === 'place'}
            onclick={() => app.setGrouping('place')}
          >
            置き場
          </button>
          <button
            type="button"
            class="group-btn"
            class:active={$app.grouping === 'tag'}
            onclick={() => app.setGrouping('tag')}
          >
            タグ
          </button>
        </div>
      </div>

      <div class="toolbar-actions">
        <label class="sort-control">
          <span class="toolbar-label">並び替え:</span>
          <select
            class="sort-select"
            value={$app.query.sort ?? 'default'}
            onchange={handleSortChange}
          >
            <option value="default">登録順</option>
            <option value="expiry-asc">期限が近い順</option>
            <option value="qty-asc">在庫が少ない順</option>
            <option value="name">名前順</option>
            <option value="updated-desc">更新が新しい順</option>
          </select>
        </label>
        <span class="count-label">{results.length}件</span>
        <button
          type="button"
          class="small mobile-select-btn"
          disabled={results.length === 0}
          onclick={handleSelectAll}
        >
          すべて選ぶ
        </button>
        {#if $app.selection.size > 0}
          <button
            type="button"
            class="small ghost mobile-select-btn"
            onclick={handleDeselectAll}
          >
            選択を外す
          </button>
        {/if}
        {#if $app.ai.byok}
          <button
            type="button"
            class="small"
            onclick={() => (aiAskOpen = true)}
          >
            AI に相談
          </button>
        {/if}
        {#if $app.ai.diffPatch || $app.ai.byok}
          <button
            type="button"
            class="small"
            onclick={() => (aiRegisterOpen = true)}
          >
            AI で登録・更新
          </button>
        {/if}
      </div>
    </div>

    <div class="table-area">
      <ItemTable items={results} />
    </div>

    {#if $app.selection.size > 0}
      <BulkBar />
    {/if}
  </div>

  {#if $app.detail}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div
      class="detail-backdrop"
      role="presentation"
      onclick={() => app.showDetail(null)}
    ></div>
    <aside class="detail-drawer" aria-label="モノの詳細">
      <ItemDetail id={$app.detail} onClose={() => app.showDetail(null)} />
    </aside>
  {/if}

  <AiRegisterModal open={aiRegisterOpen} onclose={() => (aiRegisterOpen = false)} />
  <AiAskModal open={aiAskOpen} onclose={() => (aiAskOpen = false)} />
</div>

<style>
  .search-screen {
    display: flex;
    width: 100%;
    height: 100%;
    overflow: hidden;
    position: relative;
    background: var(--bg);
  }

  .main-content {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    height: 100%;
    position: relative;
    overflow: hidden;
  }

  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-2) var(--space-4);
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    gap: var(--space-3);
    flex-wrap: wrap;
    flex-shrink: 0;
  }

  .grouping-controls {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .toolbar-label {
    font-size: var(--font-size-small);
    color: var(--text-muted);
    white-space: nowrap;
  }

  .button-group {
    display: inline-flex;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    background: var(--surface);
  }

  .group-btn {
    min-height: var(--touch);
    padding: 0 var(--space-3);
    border: none;
    border-right: 1px solid var(--border);
    border-radius: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--font-size-small);
    cursor: pointer;
  }

  .group-btn:last-child {
    border-right: none;
  }

  .group-btn:hover:not(.active) {
    background: var(--surface-2);
  }

  .group-btn.active {
    background: var(--accent);
    color: var(--accent-text);
  }

  .toolbar-actions {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    margin-left: auto;
  }

  .count-label {
    font-size: var(--font-size-small);
    color: var(--text-muted);
    font-weight: 500;
    white-space: nowrap;
  }

  .preset-bar {
    display: flex;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    padding: var(--space-2) var(--space-4);
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
    flex-shrink: 0;
  }

  .preset-chips {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }

  .preset-chip {
    min-height: 32px;
    padding: 4px 12px;
    border-radius: var(--radius-pill);
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--text);
    font-size: var(--font-size-small);
    cursor: pointer;
  }

  .preset-chip.active {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
    font-weight: 600;
  }

  .preset-divider {
    width: 1px;
    height: 18px;
    background: var(--border-strong);
    margin: 0 2px;
    flex-shrink: 0;
  }

  .saved-conditions-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 4px 10px;
    border-radius: var(--radius);
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    color: var(--text);
    font-size: var(--font-size-small);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: border-color var(--duration-fast), background var(--duration-fast);
  }

  .saved-conditions-btn:hover,
  .saved-conditions-btn.open {
    background: var(--surface);
    border-color: var(--text-muted);
  }

  .saved-conditions-btn.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }

  .saved-conditions-label {
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .preset-bookmark-icon {
    flex-shrink: 0;
    opacity: 0.8;
  }

  .saved-conditions-btn.active .preset-bookmark-icon {
    opacity: 1;
    fill: currentColor;
  }

  .saved-caret {
    font-size: 11px;
    opacity: 0.75;
    line-height: 1;
  }

  .saved-menu {
    position: fixed;
    z-index: 80;
    width: 264px;
    max-width: calc(100vw - 16px);
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    overflow: hidden;
  }

  .saved-menu-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    font-size: var(--font-size-tiny);
    font-weight: 600;
    color: var(--text-muted);
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
  }

  .saved-menu-list {
    list-style: none;
    margin: 0;
    padding: 4px 0;
    max-height: 280px;
    overflow-y: auto;
  }

  .saved-menu-row {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
  }

  .saved-menu-row:hover {
    background: var(--surface-2);
  }

  .saved-menu-row.active {
    background: var(--accent-soft);
  }

  .saved-menu-apply {
    flex: 1;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    gap: 6px;
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: var(--text);
    font-size: var(--font-size-small);
    text-align: left;
    padding: 7px 6px;
    min-height: 36px;
    cursor: pointer;
  }

  .saved-menu-row.active .saved-menu-apply {
    color: var(--accent);
    font-weight: 600;
  }

  .saved-menu-check {
    width: 14px;
    flex-shrink: 0;
    text-align: center;
    font-size: 12px;
  }

  .saved-menu-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .saved-menu-empty-tag {
    flex-shrink: 0;
    font-size: 10px;
    line-height: 1.2;
    padding: 1px 5px;
    border-radius: var(--radius-small);
    background: var(--warning-soft);
    color: var(--warning);
    border: 1px solid var(--warning);
    font-weight: 500;
  }

  .saved-menu-del {
    flex-shrink: 0;
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: var(--text-muted);
    font-size: var(--font-size-tiny);
    padding: 4px 8px;
    min-height: 28px;
    cursor: pointer;
    transition: background var(--duration-fast), color var(--duration-fast);
  }

  .saved-menu-del:hover {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .preset-save-link {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .save-preset-form {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .preset-name-input {
    width: 140px;
    min-height: 32px;
    padding: 2px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-small);
    background: var(--surface);
    color: var(--text);
    font-size: var(--font-size-small);
  }

  .sort-control {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }

  .sort-select {
    min-height: 34px;
    padding: 0 var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: var(--font-size-small);
  }

  .mobile-select-btn {
    display: none;
  }

  .table-area {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .detail-backdrop {
    position: absolute;
    inset: 0;
    background: var(--overlay);
    z-index: 40;
    opacity: 0.5;
    animation: fadeIn 0.15s ease;
  }

  .detail-drawer {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(440px, 100vw);
    z-index: 50;
    border-left: 1px solid var(--border);
    background: var(--surface);
    box-shadow: -4px 0 24px rgba(0, 0, 0, 0.2);
    overflow-y: auto;
    overflow-x: hidden;
    animation: slideIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  }

  @keyframes slideIn {
    from {
      transform: translateX(100%);
    }
    to {
      transform: translateX(0);
    }
  }

  @keyframes fadeIn {
    from {
      opacity: 0;
    }
    to {
      opacity: 0.5;
    }
  }

  @media (min-width: 1024px) {
    .detail-backdrop {
      display: none;
    }

    .detail-drawer {
      position: static;
      width: 380px;
      flex: 0 0 380px;
      box-shadow: none;
      animation: none;
    }
  }

  @media (max-width: 767.98px) {
    .preset-bar {
      padding: var(--space-2);
      flex-wrap: nowrap;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
    }

    .preset-chips {
      flex-wrap: nowrap;
      white-space: nowrap;
    }

    .preset-chip,
    .saved-conditions-btn,
    .preset-save-link {
      flex-shrink: 0;
    }

    .saved-menu-apply {
      min-height: 44px;
    }

    .saved-menu-del {
      min-height: 36px;
      padding: 4px 10px;
    }

    .toolbar {
      padding: var(--space-2);
    }

    .grouping-controls {
      width: 100%;
      justify-content: space-between;
    }

    .toolbar-actions {
      width: 100%;
      justify-content: flex-end;
      gap: var(--space-2);
    }

    .mobile-select-btn {
      display: inline-flex;
    }

    .detail-drawer {
      width: 100%;
      border-left: none;
    }
  }
</style>
