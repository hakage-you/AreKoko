<script lang="ts">
  import { autofocus } from '../actions';
  import { getApp } from '../context';
  import type { Kuukan, Id } from '../../core/types';
  import { NIL_ID, UNSET_NAME, NAMELESS_NAME } from '../../core/constants';
  import { itemsDirectlyIn, formatPlacePath, kuukanOfPlace, itemsWithin } from '../../core/places';
  import { renameKuukan, setKuukanIcon } from '../../core/ops/kuukans';
  import type { KuukanIcon } from '../../core/types';
  import { TEMPLATE_LIST } from '../../editor/templates';
  import type { TemplateId } from '../../editor/draft';
  import TemplateThumb from '../components/TemplateThumb.svelte';
  import KuukanThumb from '../components/KuukanThumb.svelte';
  import KuukanIconPickerModal from '../components/KuukanIconPickerModal.svelte';
  import { summarizeAttention } from '../../core/stock';

  const app = getApp();

  let newKuukanName = $state('');
  let editingKuukanId = $state<Id | null>(null);
  let editingKuukanName = $state('');
  let showTemplateDialog = $state(false);
  let showCreateForm = $state(false);
  let openMenuKuukanId = $state<Id | null>(null);
  let collapsedKuukans = $state(new Set<Id>());
  let iconEditingTarget = $state<{
    kuukan: Kuukan;
    displayName: string;
    isStorage: boolean;
  } | null>(null);

  interface KuukanNode {
    kuukan: Kuukan;
    children: KuukanNode[];
    isStorage: boolean;
    ownerItemName: string;
    pathText?: string;
  }

  const topLevelKuukans = $derived.by(() => {
    const doc = $app.doc;
    if (!doc) return [];
    return doc.membership.kuukans.filter((k) => k.owner === null);
  });

  const storageKuukans = $derived.by(() => {
    const doc = $app.doc;
    if (!doc) return [];
    return doc.membership.kuukans.filter((k) => k.owner !== null);
  });

  const unsetKuukan = $derived.by(() => {
    return topLevelKuukans.find((k) => k.id === NIL_ID);
  });

  const customKuukans = $derived.by(() => {
    return topLevelKuukans.filter((k) => k.id !== NIL_ID);
  });

  // 収納は、持ち主のモノが置かれているクウカンの下に出す（未設定に置かれていれば未設定の下。TRS 付録B I-16）
  const kuukanForest = $derived.by<{ roots: KuukanNode[]; unsetChildren: KuukanNode[] }>(() => {
    const doc = $app.doc;
    if (!doc) return { roots: [], unsetChildren: [] };

    const nodes = new Map<Id, KuukanNode>();
    for (const k of doc.membership.kuukans) {
      if (k.id === NIL_ID) continue;
      const isStorage = k.owner !== null;
      let ownerItemName = '';
      let pathText = '';
      if (isStorage) {
        const ownerItem = doc.membership.items.find((i) => i.id === k.owner);
        ownerItemName = ownerItem ? ownerItem.name : (k.name || NAMELESS_NAME);
        if (ownerItem) {
          pathText = formatPlacePath(doc, ownerItem.place);
        }
      } else {
        ownerItemName = k.name || NAMELESS_NAME;
      }
      nodes.set(k.id, {
        kuukan: k,
        children: [],
        isStorage,
        ownerItemName,
        pathText,
      });
    }

    const roots: KuukanNode[] = [];
    const unsetChildren: KuukanNode[] = [];
    for (const node of nodes.values()) {
      if (!node.isStorage) {
        roots.push(node);
      } else {
        const ownerItem = doc.membership.items.find((i) => i.id === node.kuukan.owner);
        if (ownerItem) {
          const parentKuukanId = kuukanOfPlace(doc, ownerItem.place);
          if (parentKuukanId === NIL_ID) {
            unsetChildren.push(node);
            continue;
          }
          const parentNode = nodes.get(parentKuukanId);
          if (parentNode) {
            parentNode.children.push(node);
            continue;
          }
        }
        roots.push(node);
      }
    }
    return { roots, unsetChildren };
  });

  function toggleCollapse(id: Id, e: MouseEvent) {
    e.stopPropagation();
    const next = new Set(collapsedKuukans);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    collapsedKuukans = next;
  }

  // 未設定のほかにクウカンがない（はじめて）。最初の一歩の案内を出す
  const isFirstTime = $derived(customKuukans.length === 0 && storageKuukans.length === 0);

  const attention = $derived(
    $app.doc
      ? summarizeAttention($app.doc.membership.items, $app.defaultWarnDays)
      : { expired: 0, soon: 0, lowStock: 0, total: 0 },
  );

  function hasDrawing(kuukanId: Id): boolean {
    const doc = $app.doc;
    if (!doc) return false;
    return doc.drawing.kuukans.some((k) => k.kuukan === kuukanId);
  }

  function handleCreateKuukan() {
    const trimmed = newKuukanName.trim();
    app.openDraft({ kind: 'new' }, { name: trimmed || '新しいクウカン' });
    newKuukanName = '';
  }

  function handleSelectTemplate(template: TemplateId) {
    showTemplateDialog = false;
    app.openDraft({ kind: 'template', template });
  }

  function handleEditKuukan(id: Id) {
    closeMenu();
    app.openKuukanEditor(id);
  }

  function handleDuplicateKuukan(id: Id) {
    closeMenu();
    app.openDraft({ kind: 'duplicate', source: id });
  }

  function startRename(kuukan: Kuukan) {
    closeMenu();
    editingKuukanId = kuukan.id;
    editingKuukanName = kuukan.name ?? NAMELESS_NAME;
  }

  function commitRename(kuukan: Kuukan) {
    if (editingKuukanId !== kuukan.id) return;
    const trimmed = editingKuukanName.trim();
    if (trimmed && trimmed !== (kuukan.name ?? NAMELESS_NAME)) {
      app.apply((doc) => renameKuukan(doc, kuukan.id, trimmed));
    }
    editingKuukanId = null;
  }

  function handleDeleteKuukan(kuukan: Kuukan) {
    closeMenu();
    app.requestDeleteKuukan(kuukan.id);
  }

  function toggleMenu(id: Id, e: MouseEvent) {
    e.stopPropagation();
    openMenuKuukanId = openMenuKuukanId === id ? null : id;
  }

  function closeMenu() {
    openMenuKuukanId = null;
  }

  function openIconPicker(node: KuukanNode) {
    closeMenu();
    iconEditingTarget = {
      kuukan: node.kuukan,
      displayName: node.isStorage ? node.ownerItemName : (node.kuukan.name || NAMELESS_NAME),
      isStorage: node.isStorage,
    };
  }

  function handleSaveIcon(icon: KuukanIcon | null) {
    if (!iconEditingTarget) return;
    const targetId = iconEditingTarget.kuukan.id;
    app.apply((doc) => setKuukanIcon(doc, targetId, icon));
    iconEditingTarget = null;
  }

  function handleCardClick(id: Id, e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, [role="menu"], [role="menuitem"]')) {
      return;
    }
    closeMenu();
    app.openView(id);
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape') {
      if (openMenuKuukanId !== null) {
        closeMenu();
      }
      if (showTemplateDialog) {
        showTemplateDialog = false;
      }
      if (iconEditingTarget !== null) {
        iconEditingTarget = null;
      }
    }
  }}
  onclick={() => {
    if (openMenuKuukanId !== null) {
      closeMenu();
    }
  }}
/>

{#snippet renderNode(node: KuukanNode, level: number)}
  {@const kuukan = node.kuukan}
  {@const hasKids = node.children.length > 0}
  {@const isCollapsed = collapsedKuukans.has(kuukan.id)}
  <div class="kuukan-node" style:--level={level}>
    <!-- svelte-ignore a11y_click_events_have_key_events (キーボードでは名前のボタンで開く) -->
    <div
      class="kuukan-card"
      class:storage-card={node.isStorage}
      role="presentation"
      onclick={(e) => handleCardClick(kuukan.id, e)}
    >
      <div class="kuukan-leading">
        {#if hasKids}
          <button
            type="button"
            class="collapse-btn ghost"
            onclick={(e) => toggleCollapse(kuukan.id, e)}
            aria-label={isCollapsed ? '展開する' : '折りたたむ'}
            title={isCollapsed ? '展開する' : '折りたたむ'}
          >
            {isCollapsed ? '▶' : '▼'}
          </button>
        {:else if level > 0}
          <span class="tree-bullet" aria-hidden="true">└</span>
        {/if}
        <button
          type="button"
          class="thumb-btn"
          aria-label="{node.isStorage ? node.ownerItemName : (kuukan.name || NAMELESS_NAME)}のアイコンを変更"
          title="アイコンを変更"
          onclick={(e) => {
            e.stopPropagation();
            openIconPicker(node);
          }}
        >
          <KuukanThumb doc={$app.doc} kuukanId={kuukan.id} isStorage={node.isStorage} size={36} />
        </button>
      </div>

      <div class="kuukan-info">
        {#if editingKuukanId === kuukan.id}
          <input
            use:autofocus
            type="text"
            bind:value={editingKuukanName}
            onblur={() => commitRename(kuukan)}
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => {
              if (e.key === 'Enter') commitRename(kuukan);
              if (e.key === 'Escape') editingKuukanId = null;
            }}
            class="inline-input"
          />
        {:else}
          {@const directCount = $app.doc ? itemsDirectlyIn($app.doc, kuukan.id).length : 0}
          {@const totalCount = $app.doc ? itemsWithin($app.doc, kuukan.id).length : 0}
          <div class="kuukan-title-block">
            <button
              type="button"
              class="kuukan-name kuukan-name-btn"
              data-tutorial="kuukan-link-{kuukan.id}"
              title={node.isStorage ? node.ownerItemName : (kuukan.name || NAMELESS_NAME)}
              onclick={(e) => {
                e.stopPropagation();
                app.openView(kuukan.id);
              }}
            >
              {node.isStorage ? node.ownerItemName : (kuukan.name || NAMELESS_NAME)}
            </button>
            <span class="chip small muted">モノの数: {directCount}</span>
            {#if totalCount > directCount}
              <span class="chip small muted total-count-chip">収納内を含めた合計: {totalCount}</span>
            {/if}
          </div>
          {#if node.pathText}
            <span class="storage-path muted small">
              {node.pathText}
            </span>
          {/if}
        {/if}
      </div>

      <div class="kuukan-actions">
        {#if editingKuukanId !== kuukan.id}
          <div class="menu-container">
            <button
              type="button"
              class="small ghost menu-trigger-btn"
              aria-label="ほかの操作"
              aria-haspopup="menu"
              aria-expanded={openMenuKuukanId === kuukan.id}
              onclick={(e) => toggleMenu(kuukan.id, e)}
            >
              …
            </button>
            {#if openMenuKuukanId === kuukan.id}
              <div
                class="menu-dropdown"
                role="menu"
                tabindex="-1"
              >
                <button
                  type="button"
                  class="menu-item"
                  role="menuitem"
                  onclick={() => handleEditKuukan(kuukan.id)}
                >
                  かたちを編集
                </button>
                <button
                  type="button"
                  class="menu-item"
                  role="menuitem"
                  onclick={() => handleDuplicateKuukan(kuukan.id)}
                >
                  複製
                </button>
                <button
                  type="button"
                  class="menu-item"
                  role="menuitem"
                  onclick={() => openIconPicker(node)}
                >
                  アイコンを変更
                </button>
                {#if !node.isStorage}
                  <button
                    type="button"
                    class="menu-item"
                    role="menuitem"
                    onclick={() => startRename(kuukan)}
                  >
                    名前の変更
                  </button>
                  <button
                    type="button"
                    class="menu-item danger"
                    role="menuitem"
                    onclick={() => handleDeleteKuukan(kuukan)}
                  >
                    削除
                  </button>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </div>

    {#if hasKids && !isCollapsed}
      <div class="kuukan-children">
        {#each node.children as child (child.kuukan.id)}
          {@render renderNode(child, level + 1)}
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

<div class="kuukan-screen">
  <div class="screen-header">
    <div class="header-main-row">
      <div class="title-row">
        <h2>クウカン</h2>
        <button type="button" class="help-mini" onclick={() => app.openHelp('kuukans')} aria-label="クウカンとは（ヘルプ）" title="クウカンとは">？</button>
      </div>
      {#if !isFirstTime}
        <div class="header-actions">
          <button
            type="button"
            class="primary small"
            onclick={() => (showCreateForm = !showCreateForm)}
          >
            {showCreateForm ? '閉じる' : '＋クウカンを追加'}
          </button>
        </div>
      {/if}
    </div>
    <p class="description">
      部屋や物置、棚の中など、モノを置く場所を<strong>クウカン</strong>と呼びます。クウカンを開くと、中のモノを見たり追加したりできます。
    </p>
  </div>

  {#if $app.isSample && !$app.sampleBannerDismissed && !$app.tutorial}
    <section class="sample-guide-banner" aria-label="チュートリアルのご案内" data-sample-guide-banner="true">
      <div class="sample-guide-copy">
        <span class="sample-guide-pill">お試し中</span>
        <span class="sample-guide-text">見本データを開いています。チュートリアルで操作を試すこともできます。</span>
      </div>
      <div class="sample-guide-actions">
        <button
          type="button"
          class="small sample-guide-primary"
          data-tutorial-course="basic"
          onclick={() => void app.startTutorial('basic')}
        >
          基本編を始める
        </button>
        <button
          type="button"
          class="small sample-guide-secondary"
          data-tutorial-course="advanced"
          onclick={() => void app.startTutorial('advanced')}
        >
          配置図の編集編
        </button>
        <button
          type="button"
          class="ghost small sample-guide-dismiss"
          onclick={() => app.dismissSampleBanner()}
          aria-label="チュートリアル案内を閉じる"
        >
          閉じる
        </button>
      </div>
    </section>
  {/if}

  {#if attention.total > 0}
    <div class="attention-bar" role="status">
      <div class="attention-items">
        {#if attention.expired > 0 || attention.soon > 0}
          <button
            type="button"
            class="ghost attention-link"
            onclick={() => app.openAttentionInSearch('expiring')}
          >
            <svg class="attention-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 15" />
            </svg>
            <span>
              {#if attention.expired > 0}期限切れ {attention.expired}件{/if}
              {#if attention.expired > 0 && attention.soon > 0}・{/if}
              {#if attention.soon > 0}間近 {attention.soon}件{/if}
            </span>
            <span class="attention-action">確認する →</span>
          </button>
        {/if}

        {#if attention.lowStock > 0}
          <button
            type="button"
            class="ghost attention-link"
            onclick={() => app.openAttentionInSearch('low')}
          >
            <svg class="attention-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
            </svg>
            <span>要補充 {attention.lowStock}件</span>
            <span class="attention-action">確認する →</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}

  {#if isFirstTime}
    <!-- はじめて：最初の一歩だけを示す（レビュー2） -->
    <section class="onboarding" aria-labelledby="onboarding-title">
      <h3 id="onboarding-title">はじめに：モノを置く場所を作りましょう</h3>
      <p class="onboarding-lead">
        まず、リビング・寝室・物置など、家の中の場所をクウカンとして1つ作ります。作ったクウカンを開いて、モノを追加していきます。
      </p>
      <div class="start-options">
        <button type="button" class="start-option" onclick={() => (showTemplateDialog = true)}>
          <strong>テンプレートから作る</strong>
          <span>6畳間・L字のリビング・棚などのかたちから選びます。配置図の上でエリアに分けて使えます。</span>
          <span class="option-action">かたちを選ぶ →</span>
        </button>
        <div class="start-option">
          <strong>名前だけで作る</strong>
          <span>配置図なしですぐ始められます。かたちは後から作れます。</span>
          <div class="start-name-row">
            <input
              type="text"
              bind:value={newKuukanName}
              placeholder="例：リビング"
              aria-label="クウカンの名前"
              onkeydown={(e) => {
                if (e.key === 'Enter') handleCreateKuukan();
              }}
            />
            <button type="button" class="primary" onclick={handleCreateKuukan} disabled={!newKuukanName.trim()}>作る</button>
          </div>
        </div>
      </div>
    </section>
  {:else if showCreateForm}
    <div class="create-form" role="group" aria-label="クウカンを作る">
      <input
        use:autofocus
        type="text"
        bind:value={newKuukanName}
        placeholder="例：リビング"
        aria-label="新しいクウカンの名前"
        onkeydown={(e) => {
          if (e.key === 'Enter') handleCreateKuukan();
          if (e.key === 'Escape') showCreateForm = false;
        }}
      />
      <button type="button" class="primary" onclick={handleCreateKuukan} disabled={!newKuukanName.trim()}>作る</button>
      <button type="button" onclick={() => (showTemplateDialog = true)}>テンプレートから作る</button>
    </div>
  {/if}

  <div class="kuukans-list">
    <!-- 未設定（常に最初） -->
    {#if unsetKuukan && $app.doc}
      {@const unsetKids = kuukanForest.unsetChildren}
      {@const unsetCollapsed = collapsedKuukans.has(NIL_ID)}
      <div class="kuukan-node">
        <!-- svelte-ignore a11y_click_events_have_key_events (キーボードでは名前のボタンで開く) -->
        <div
          class="kuukan-card unset-card"
          role="presentation"
          onclick={(e) => handleCardClick(NIL_ID, e)}
        >
          <div class="kuukan-leading">
            {#if unsetKids.length > 0}
              <button
                type="button"
                class="collapse-btn ghost"
                onclick={(e) => toggleCollapse(NIL_ID, e)}
                aria-label={unsetCollapsed ? '展開する' : '折りたたむ'}
                title={unsetCollapsed ? '展開する' : '折りたたむ'}
              >
                {unsetCollapsed ? '▶' : '▼'}
              </button>
            {/if}
            <KuukanThumb doc={$app.doc} kuukanId={NIL_ID} size={36} />
          </div>
          <div class="kuukan-info">
            <div class="kuukan-title-block">
              <button
                type="button"
                class="kuukan-name kuukan-name-btn"
                onclick={(e) => {
                  e.stopPropagation();
                  app.openView(NIL_ID);
                }}
              >
                {UNSET_NAME}
              </button>
              <span class="chip small muted">
                モノの数: {itemsDirectlyIn($app.doc, unsetKuukan.id).length}
              </span>
              <button
                type="button"
                class="help-mini"
                onclick={(e) => {
                  e.stopPropagation();
                  app.openHelp('unset');
                }}
                aria-label="未設定とは（ヘルプ）"
                title="未設定とは"
              >？</button>
            </div>
            <span class="unset-note">置き場がまだ決まっていないモノが入ります</span>
          </div>
          <div class="kuukan-actions">
            <!-- クリックで開くため、右端の重複ボタンは省略 -->
          </div>
        </div>
        {#if unsetKids.length > 0 && !unsetCollapsed}
          <div class="kuukan-children">
            {#each unsetKids as child (child.kuukan.id)}
              {@render renderNode(child, 1)}
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <!-- クウカンと収納の階層ツリー -->
    {#if $app.doc}
      {#each kuukanForest.roots as rootNode (rootNode.kuukan.id)}
        {@render renderNode(rootNode, 0)}
      {/each}
    {/if}
  </div>
</div>

{#if showTemplateDialog}
  <div
    class="dialog-overlay"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) showTemplateDialog = false;
    }}
  >
    <div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="template-dialog-title"
      tabindex="-1"
    >
      <div class="dialog-header" id="template-dialog-title">
        テンプレートから作成
      </div>
      <div class="dialog-body">
        <div class="template-list">
          {#each TEMPLATE_LIST as template (template.id)}
            <button
              type="button"
              class="template-card"
              onclick={() => handleSelectTemplate(template.id)}
            >
              <TemplateThumb templateId={template.id} />
              <div class="template-text">
                <div class="template-name">{template.name}</div>
                <div class="template-desc muted small">{template.description}</div>
              </div>
            </button>
          {/each}
        </div>
      </div>
      <div class="dialog-footer">
        <button
          type="button"
          onclick={() => {
            showTemplateDialog = false;
          }}
        >
          キャンセル
        </button>
      </div>
    </div>
  </div>
{/if}

{#if iconEditingTarget && $app.doc}
  <KuukanIconPickerModal
    doc={$app.doc}
    kuukan={iconEditingTarget.kuukan}
    displayName={iconEditingTarget.displayName}
    isStorage={iconEditingTarget.isStorage}
    onSave={handleSaveIcon}
    onClose={() => (iconEditingTarget = null)}
  />
{/if}

<style>
  .kuukan-screen {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding: var(--space-4);
    max-width: 800px;
    margin: 0 auto;
    width: 100%;
    height: 100%;
    overflow-y: auto;
  }

  .screen-header {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .header-main-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .screen-header h2 {
    margin: 0;
    font-size: var(--font-size-large);
  }

  .description {
    margin: 0;
    line-height: var(--line-height);
    color: var(--text-muted);
  }

  .sample-guide-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    background: var(--surface);
    border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
    border-left: 3px solid var(--accent);
    border-radius: var(--radius);
  }

  .sample-guide-copy {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2);
    min-width: 0;
    flex: 1 1 240px;
  }

  .sample-guide-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    color: var(--accent);
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
  }

  .sample-guide-text {
    font-size: var(--font-size-small);
    color: var(--text);
    line-height: 1.5;
  }

  .sample-guide-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .sample-guide-primary {
    min-height: 40px;
    padding: 0 var(--space-3);
    background: var(--surface-2);
    border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
    color: var(--accent);
    font-weight: 600;
  }

  .sample-guide-primary:hover {
    background: var(--accent-soft);
    border-color: var(--accent);
  }

  .sample-guide-secondary {
    min-height: 40px;
    padding: 0 var(--space-3);
  }

  .sample-guide-dismiss {
    min-height: 40px;
    padding: 0 var(--space-2);
    color: var(--text-muted);
  }

  .create-form {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
    background: var(--surface-2);
    border: 1px solid var(--border);
    padding: var(--space-3);
    border-radius: var(--radius);
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .help-mini {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    min-width: 24px;
    height: 24px;
    min-height: 24px;
    padding: 0;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 700;
    color: var(--accent);
    border: 1px solid var(--border);
    background: transparent;
  }

  .unset-note {
    font-size: var(--font-size-small);
    color: var(--text-muted);
  }

  .onboarding {
    padding: var(--space-4);
    border: 1px solid var(--accent);
    border-radius: var(--radius);
    background: var(--accent-soft);
  }

  .onboarding h3 {
    margin: 0 0 var(--space-2);
    font-size: var(--font-size-large);
  }

  .onboarding-lead {
    margin: 0 0 var(--space-3);
    line-height: var(--line-height);
  }

  .start-options {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-3);
  }

  .start-option {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-1);
    padding: var(--space-3);
    min-height: 0;
    text-align: left;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    line-height: var(--line-height);
    white-space: normal;
  }

  button.start-option:hover {
    border-color: var(--accent);
  }

  .start-option strong {
    font-size: var(--font-size);
  }

  .start-option span {
    font-size: var(--font-size-small);
    color: var(--text-muted);
  }

  .start-option .option-action {
    margin-top: auto;
    align-self: flex-end;
    padding: 6px var(--space-3);
    border-radius: var(--radius-small);
    background: var(--accent);
    color: var(--accent-text);
    font-weight: 600;
  }

  .start-name-row {
    display: flex;
    gap: var(--space-2);
    width: 100%;
    margin-top: var(--space-1);
  }

  .start-name-row input {
    flex: 1;
    min-width: 0;
  }

  @media (max-width: 767.98px) {
    .start-options {
      grid-template-columns: 1fr;
    }
  }

  .create-form input {
    flex: 1;
    min-width: 200px;
  }

  .kuukans-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .kuukan-node {
    display: flex;
    flex-direction: column;
  }

  .kuukan-children {
    margin-left: 28px;
    border-left: 2px solid var(--border);
    padding-left: var(--space-2);
    margin-top: var(--space-2);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .kuukan-leading {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
  }

  .thumb-btn {
    background: transparent;
    border: none;
    padding: 0;
    margin: 0;
    cursor: pointer;
    display: inline-flex;
    border-radius: var(--radius-small);
    transition: transform var(--duration-fast), box-shadow var(--duration-fast);
  }

  .thumb-btn:hover {
    transform: scale(1.08);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }

  .thumb-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .collapse-btn {
    width: 24px;
    height: 24px;
    min-width: 24px;
    min-height: 24px;
    padding: 0;
    font-size: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-small);
    color: var(--text-muted);
  }

  .collapse-btn:hover {
    color: var(--text);
    background: var(--surface-2);
  }

  .tree-bullet {
    color: var(--text-muted);
    font-size: 14px;
    width: 14px;
    text-align: center;
    line-height: 1;
  }

  .kuukan-title-block {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
    min-width: 0;
    max-width: 100%;
  }

  .kuukan-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: var(--touch);
    padding: var(--space-2) var(--space-3);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    gap: var(--space-3);
    cursor: pointer;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .kuukan-card:hover {
    border-color: var(--accent);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
  }

  .storage-card {
    border-style: dashed;
  }

  .unset-card {
    background: var(--surface-2);
  }

  .kuukan-info {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    flex: 1;
    min-width: 0;
  }

  .kuukan-name {
    font-weight: 600;
  }

  .kuukan-name-btn {
    display: block;
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    border: none;
    background: transparent;
    padding: 0;
    min-height: auto;
    font-weight: 600;
    font-size: inherit;
    color: var(--accent);
    cursor: pointer;
    text-align: left;
    border-radius: var(--radius-small);
    text-decoration: underline;
    text-underline-offset: 4px;
    text-decoration-color: var(--accent);
    transition: filter 0.15s ease;
  }

  .kuukan-name-btn:hover,
  .kuukan-card:hover .kuukan-name-btn {
    background: transparent;
    filter: brightness(1.2);
  }

  .inline-input {
    flex: 1;
    min-height: 32px;
    cursor: text;
  }

  .kuukan-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
    flex-wrap: wrap;
  }

  .menu-container {
    position: relative;
    display: inline-flex;
  }

  .menu-trigger-btn {
    min-width: 32px;
    padding: 0 var(--space-2);
    font-weight: bold;
    font-size: var(--font-size);
    line-height: 1;
  }

  .menu-dropdown {
    position: absolute;
    right: 0;
    top: calc(100% + var(--space-1));
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    z-index: 50;
    display: flex;
    flex-direction: column;
    min-width: 120px;
    padding: var(--space-1);
    gap: 2px;
  }

  .menu-item {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 32px;
    padding: var(--space-1) var(--space-3);
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--font-size-small);
    text-align: left;
    cursor: pointer;
    justify-content: flex-start;
  }

  .menu-item:hover {
    background: var(--surface-2);
  }

  .menu-item.danger {
    color: var(--danger);
  }

  .menu-item.danger:hover {
    background: var(--danger-soft);
  }

  .storage-path {
    font-size: var(--font-size-small);
    text-align: left;
    overflow-wrap: anywhere;
    word-break: break-word;
    min-width: 0;
    max-width: 100%;
  }

  .template-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .template-card {
    display: flex;
    flex-direction: row;
    align-items: center;
    padding: var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    text-align: left;
    gap: var(--space-3);
    cursor: pointer;
    white-space: normal;
    justify-content: flex-start;
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
  }

  .template-card:hover {
    background: var(--surface-2);
  }

  .template-card :global(.template-thumb),
  .template-card :global(svg) {
    flex-shrink: 0;
  }

  .template-text {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    flex: 1;
    min-width: 0;
    text-align: left;
  }

  .template-name {
    font-weight: 600;
    white-space: normal;
  }

  .template-desc {
    line-height: var(--line-height);
    white-space: normal;
    word-break: break-word;
  }

  @media (max-width: 767.98px) {
    .kuukan-card {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);
      padding: var(--space-2) var(--space-3);
    }

    .kuukan-info {
      flex: 1;
      min-width: 0;
    }

    .kuukan-title-block {
      gap: var(--space-1);
      flex-wrap: wrap;
    }

    .total-count-chip {
      display: none;
    }

    .kuukan-name-btn {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }

    .kuukan-children {
      margin-left: 14px;
      padding-left: var(--space-1);
    }

    .kuukan-actions {
      flex-shrink: 0;
      gap: var(--space-1);
    }

    .kuukan-actions button {
      min-height: 32px;
      padding: 0 var(--space-2);
      font-size: var(--font-size-small);
    }

    .menu-trigger-btn {
      min-height: 32px;
      min-width: 32px;
      padding: 0 var(--space-1);
    }

    .menu-item {
      min-height: 36px;
      padding: var(--space-1) var(--space-2);
      font-size: var(--font-size-small);
    }

    .create-form {
      flex-direction: column;
    }

    .create-form input {
      min-width: 0;
      width: 100%;
    }

    .template-card {
      padding: var(--space-2) var(--space-3);
      gap: var(--space-2);
    }

    :global(.dialog-container) {
      padding: var(--space-2);
    }

    :global(.dialog) {
      width: 100%;
      max-width: 100%;
    }

    :global(.dialog-body) {
      padding: var(--space-2) var(--space-3);
    }
  }
  .attention-bar {
    background: var(--surface);
    border: 1px solid var(--border);
    border-left: 3px solid var(--warning);
    border-radius: var(--radius);
    padding: var(--space-1) var(--space-3);
  }

  .attention-items {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    align-items: center;
  }

  .attention-link {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--touch);
    padding: 4px 6px;
    font-size: var(--font-size-small);
    color: var(--text);
  }

  .attention-svg {
    width: 16px;
    height: 16px;
    color: var(--warning);
    flex-shrink: 0;
  }

  .attention-action {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 4px;
    font-weight: 600;
  }
</style>
