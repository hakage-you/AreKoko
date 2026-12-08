<script lang="ts">
  import { callByokForPatch, type ImageAttachment } from '../../ai/byok';
  import {
    applyPatchOps,
    buildExternalAiPrompt,
    normalizeExpiryDate,
    parsePatchText,
    type ParsedPatchResult,
    type PatchOp,
  } from '../../ai/patch';
  import { getApp } from '../context';
  import { NIL_ID } from '../../core/constants';
  import { formatPlacePath } from '../../core/places';
  import type { ArekokoDocument, Id, ItemLot } from '../../core/types';

  const app = getApp();

  interface Props {
    open: boolean;
    onclose: () => void;
    defaultPlaceId?: Id;
  }

  let { open, onclose, defaultPlaceId }: Props = $props();

  type Mode = 'external' | 'byok';

  let mode = $state<Mode>('external');
  let copied = $state(false);
  let copyError = $state<string | null>(null);
  let pasteText = $state('');
  let byokText = $state('');

  const INPUT_TEMPLATES: Array<{ label: string; text: string }> = [
    { label: '買い物・補充', text: '・（品名）を1個買った（期限 YYYY-MM-DD、置き場: ）' },
    { label: '消費・使い切り', text: '・（品名）を1個使った' },
    { label: '置き場の移動', text: '・（品名）を（移動先）へ移動した' },
  ];

  function insertTemplate(snippet: string) {
    byokText = byokText.trim() ? `${byokText.replace(/\s+$/, '')}\n${snippet}` : snippet;
  }
  let images = $state<ImageAttachment[]>([]);
  let loading = $state(false);
  let apiError = $state<string | null>(null);

  let parsed = $state<ParsedPatchResult | null>(null);
  let ops = $state<PatchOp[]>([]);
  let selectedIds = $state<Record<string, boolean>>({});
  let editingOpId = $state<string | null>(null);

  const doc = $derived($app.doc);
  const aiSettings = $derived($app.ai);
  const hasExternal = $derived(aiSettings.diffPatch);
  const hasByok = $derived(aiSettings.byok);

  $effect(() => {
    if (!open) return;
    if (hasByok && !hasExternal) {
      mode = 'byok';
    } else if (hasExternal && !hasByok) {
      mode = 'external';
    } else if (hasByok && aiSettings.byokApiKey) {
      mode = 'byok';
    } else {
      mode = 'external';
    }
  });

  function resetPreview() {
    parsed = null;
    ops = [];
    selectedIds = {};
    editingOpId = null;
    apiError = null;
  }

  function handleClose() {
    if (loading) return;
    resetPreview();
    copied = false;
    copyError = null;
    onclose();
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (!open || loading) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      handleClose();
    }
  }

  function setParsedResult(result: ParsedPatchResult) {
    parsed = result;
    ops = result.ops.map((op) =>
      op.kind === 'add' && op.lots
        ? { ...op, lots: op.lots.map((l) => ({ ...l })) }
        : { ...op },
    );
    const nextSelected: Record<string, boolean> = {};
    for (const op of result.ops) {
      nextSelected[op.id] = true;
    }
    selectedIds = nextSelected;
    editingOpId = null;
  }

  function formatLotsPreview(lots: readonly ItemLot[]): string {
    return lots
      .map((l) => {
        const exp = l.expiresAt?.trim() || '期限未設定';
        return typeof l.qty === 'number' ? `${exp} (${l.qty}個)` : exp;
      })
      .join(' / ');
  }

  async function handleCopyPrompt() {
    if (!doc) return;
    copyError = null;
    try {
      const promptText = buildExternalAiPrompt(doc, new Date(), undefined, defaultPlaceId);
      await navigator.clipboard.writeText(promptText);
      copied = true;
      setTimeout(() => {
        copied = false;
      }, 2500);
    } catch {
      copyError = 'クリップボードへのコピーに失敗しました。';
    }
  }

  function handleParsePaste() {
    if (!doc) return;
    apiError = null;
    const result = parsePatchText(doc, pasteText, defaultPlaceId);
    setParsedResult(result);
  }

  async function compressImageDataUrl(
    dataUrl: string,
    fallbackMime: string,
  ): Promise<ImageAttachment> {
    const commaIdx = dataUrl.indexOf(',');
    const fallbackBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = dataUrl;
      });
      const maxEdge = 1600;
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return { mimeType: fallbackMime, base64: fallbackBase64 };
      const scale = Math.min(1, maxEdge / Math.max(w, h));
      const targetW = Math.max(1, Math.round(w * scale));
      const targetH = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { mimeType: fallbackMime, base64: fallbackBase64 };
      // 透過 PNG / WebP を JPEG 変換したときに背景が黒潰れするのを防ぐ
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const outUrl = canvas.toDataURL('image/jpeg', 0.85);
      const outComma = outUrl.indexOf(',');
      if (outComma < 0) return { mimeType: fallbackMime, base64: fallbackBase64 };
      return { mimeType: 'image/jpeg', base64: outUrl.slice(outComma + 1) };
    } catch {
      return { mimeType: fallbackMime, base64: fallbackBase64 };
    }
  }

  async function handleFilesChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0) return;

    const added: ImageAttachment[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
        reader.readAsDataURL(file);
      });
      added.push(await compressImageDataUrl(dataUrl, file.type || 'image/jpeg'));
    }
    images = [...images, ...added];
    input.value = '';
  }

  function removeImage(index: number) {
    images = images.filter((_, i) => i !== index);
  }

  async function handleGenerateByok() {
    if (!doc) return;
    apiError = null;
    loading = true;
    try {
      const result = await callByokForPatch(
        doc,
        {
          provider: aiSettings.byokProvider ?? 'gemini',
          apiKey: aiSettings.byokApiKey ?? '',
          model: aiSettings.byokModel || undefined,
          thinkingLevel: aiSettings.byokThinking || undefined,
        },
        { text: byokText, images, defaultPlaceId },
      );
      setParsedResult(result);
    } catch (err) {
      apiError = err instanceof Error ? err.message : 'AI 呼び出しに失敗しました。';
    } finally {
      loading = false;
    }
  }

  function getPlaceOptions(d: ArekokoDocument): Array<{ id: Id; label: string }> {
    const list: Array<{ id: Id; label: string }> = [{ id: NIL_ID, label: '（未指定）' }];
    for (const k of d.membership.kuukans) {
      list.push({ id: k.id, label: formatPlacePath(d, k.id) });
    }
    for (const a of d.membership.areas) {
      list.push({ id: a.id, label: formatPlacePath(d, a.id) });
    }
    return list;
  }

  function toggleOp(id: string) {
    selectedIds = { ...selectedIds, [id]: !selectedIds[id] };
  }

  function updateOp(id: string, updater: (op: PatchOp) => PatchOp) {
    ops = ops.map((op) => (op.id === id ? updater(op) : op));
  }

  const selectedOps = $derived(ops.filter((op) => selectedIds[op.id]));

  const providerLabel = $derived.by(() => {
    switch (aiSettings.byokProvider ?? 'gemini') {
      case 'openai':
        return 'OpenAI';
      case 'anthropic':
        return 'Anthropic Claude';
      default:
        return 'Google Gemini';
    }
  });

  const activeModelSummary = $derived.by(() => {
    const model = (aiSettings.byokModel ?? '').trim();
    if (!model) return '';
    const think = (aiSettings.byokThinking ?? '').trim();
    return `${providerLabel} / ${model}${think ? ` (Think: ${think})` : ''}`;
  });

  function isNewCategoryName(d: ArekokoDocument, name: string): boolean {
    const clean = name.trim().toLowerCase();
    return !d.membership.categories.some(
      (c) => c.id === name.trim() || c.name.trim().toLowerCase() === clean,
    );
  }

  function isNewTagName(d: ArekokoDocument, name: string): boolean {
    const clean = name.trim().toLowerCase();
    return !d.membership.tags.some(
      (t) => t.id === name.trim() || t.name.trim().toLowerCase() === clean,
    );
  }

  function isStorageItem(d: ArekokoDocument, itemId: Id): boolean {
    return d.membership.kuukans.some((k) => k.owner === itemId);
  }

  function kindLabel(kind: PatchOp['kind']): string {
    switch (kind) {
      case 'add':
        return '追加';
      case 'add-lot':
        return '期限追加';
      case 'adjust-qty':
        return '数量変更';
      case 'move':
        return '移動';
      case 'delete':
        return '削除';
    }
  }

  function handleApply() {
    if (selectedOps.length === 0) return;
    apiError = null;

    // 編集フォームで変更された内容を正規化・検証する
    const normalizedOps: PatchOp[] = [];
    for (const op of selectedOps) {
      if (op.kind === 'add') {
        const cleanName = op.name.trim();
        if (!cleanName) {
          apiError = '追加するモノの名前を入力してください。';
          return;
        }
        if (op.lots && op.lots.length > 0) {
          const nextLots: ItemLot[] = [];
          for (const lot of op.lots) {
            const rawExp = lot.expiresAt?.trim() ?? '';
            if (rawExp) {
              const norm = normalizeExpiryDate(rawExp);
              if (!norm) {
                apiError = `「${cleanName}」の期限「${rawExp}」は YYYY-MM または YYYY-MM-DD 形式で入力してください。`;
                return;
              }
              nextLots.push({
                expiresAt: norm,
                ...(typeof lot.qty === 'number' ? { qty: lot.qty } : {}),
              });
            } else if (typeof lot.qty === 'number') {
              nextLots.push({ qty: lot.qty });
            }
          }
          const hasAnyExpiry = nextLots.some((l) => Boolean(l.expiresAt));
          if (hasAnyExpiry) {
            const hasLotQty = nextLots.some((l) => typeof l.qty === 'number');
            normalizedOps.push({
              ...op,
              name: cleanName,
              lots: nextLots,
              ...(hasLotQty ? { qty: undefined } : {}),
            });
          } else {
            const fallbackQty = nextLots.reduce((s, l) => s + (l.qty ?? 0), 0);
            normalizedOps.push({
              ...op,
              name: cleanName,
              lots: undefined,
              ...(fallbackQty > 0 ? { qty: fallbackQty } : {}),
            });
          }
        } else {
          normalizedOps.push({ ...op, name: cleanName });
        }
      } else if (op.kind === 'add-lot') {
        const norm = normalizeExpiryDate(op.expiresAt);
        if (!norm) {
          apiError = `「${op.targetName}」の期限「${op.expiresAt}」は YYYY-MM または YYYY-MM-DD 形式で入力してください。`;
          return;
        }
        normalizedOps.push({ ...op, expiresAt: norm });
      } else if (op.kind === 'adjust-qty') {
        if (!Number.isInteger(op.delta) || op.delta === 0) {
          apiError = `「${op.targetName}」の増減数は 0 以外の整数を指定してください。`;
          return;
        }
        normalizedOps.push(op);
      } else if (op.kind === 'move') {
        if (!op.toPlace || op.toPlace === NIL_ID) {
          apiError = `「${op.targetName}」の移動先を「編集」から選択してください。`;
          return;
        }
        normalizedOps.push(op);
      } else {
        normalizedOps.push(op);
      }
    }

    const count = normalizedOps.length;
    try {
      const res = app.apply((d, ctx) => applyPatchOps(d, normalizedOps, ctx));
      if (res) {
        const affectedIds: Id[] = [...res.created];
        for (const op of normalizedOps) {
          if (op.kind !== 'add' && op.kind !== 'delete') {
            affectedIds.push(op.targetItemId);
          }
        }
        app.setHighlights(affectedIds);
        pasteText = '';
        byokText = '';
        images = [];
        app.showToast('info', `AIの差分を ${count} 件適用しました`, {
          label: '元に戻す',
          onClick: () => app.undo(),
        });
        handleClose();
      }
    } catch (err) {
      apiError = err instanceof Error ? err.message : '差分の適用に失敗しました。';
    }
  }

  function openSettings() {
    handleClose();
    app.setScreen('settings');
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if open}
  <div
    class="modal-backdrop"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget && !loading) handleClose();
    }}
  >
    <div
      class="modal-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-register-title"
    >
      <div class="modal-header">
        <h2 id="ai-register-title" class="modal-title">AI で登録・更新</h2>
        <button type="button" class="close-btn" onclick={handleClose} aria-label="閉じる">
          ×
        </button>
      </div>

      <div class="modal-body">
        {#if !doc}
          <p class="muted">ドキュメントが開かれていません。</p>
        {:else}
          {#if hasExternal && hasByok}
            <div class="mode-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'byok'}
                class="mode-tab"
                class:active={mode === 'byok'}
                onclick={() => {
                  mode = 'byok';
                  resetPreview();
                }}
              >
                API 連携（画像・メモ）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'external'}
                class="mode-tab"
                class:active={mode === 'external'}
                onclick={() => {
                  mode = 'external';
                  resetPreview();
                }}
              >
                コピペ連携（外部チャット）
              </button>
            </div>
          {/if}

          {#if mode === 'external'}
            <div class="section-block">
              <div class="step-row">
                <span class="step-label">1. 今の棚リストと手順をコピーして外部 AI に渡す</span>
                <button type="button" class="secondary-btn" onclick={handleCopyPrompt}>
                  {copied ? 'コピーしました' : 'プロンプトをコピー'}
                </button>
              </div>
              {#if copyError}
                <p class="error-text">{copyError}</p>
              {/if}
            </div>

            <div class="section-block">
              <label class="field-label" for="ai-paste-input">
                2. 外部 AI が返した JSON（または返答全文）を貼り付け
              </label>
              <textarea
                id="ai-paste-input"
                class="text-input"
                rows="6"
                bind:value={pasteText}
                placeholder={'{"patchVersion": 1, "ops": [...]}'}
              ></textarea>
              <div class="action-row">
                <button
                  type="button"
                  class="primary-btn"
                  disabled={!pasteText.trim()}
                  onclick={handleParsePaste}
                >
                  差分をプレビュー
                </button>
              </div>
            </div>
          {:else if !(aiSettings.byokApiKey ?? '').trim() || !(aiSettings.byokModel ?? '').trim()}
            <div class="notice-box">
              <p>API 連携を使うには、設定画面で API キーとモデルを設定してください。</p>
              <button type="button" class="secondary-btn" onclick={openSettings}>
                設定を開く
              </button>
            </div>
          {:else}
            <div class="section-block">
              <label class="field-label" for="ai-byok-input">
                登録・変更したい内容をメモ（写真・レシート画像も添付できます）
              </label>
              <div class="template-row">
                <span class="muted small">テンプレートを挿入:</span>
                {#each INPUT_TEMPLATES as tpl}
                  <button
                    type="button"
                    class="template-chip"
                    onclick={() => insertTemplate(tpl.text)}
                  >
                    {tpl.label}
                  </button>
                {/each}
              </div>
              <textarea
                id="ai-byok-input"
                class="text-input"
                rows="4"
                bind:value={byokText}
                placeholder="例：単3電池を4本補充、牛乳（期限 2026-12-20）を冷蔵庫に追加"
              ></textarea>

              <div class="attach-row">
                <label class="secondary-btn file-btn">
                  画像を添付
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    onchange={handleFilesChange}
                    class="sr-only"
                  />
                </label>
                {#if images.length > 0}
                  <span class="muted small">{images.length} 枚添付中</span>
                {/if}
              </div>

              {#if images.length > 0}
                <div class="thumb-list">
                  {#each images as img, idx}
                    <div class="thumb-item">
                      <img
                        src={`data:${img.mimeType};base64,${img.base64}`}
                        alt={`添付画像 ${idx + 1}`}
                        class="thumb-img"
                      />
                      <button
                        type="button"
                        class="thumb-remove"
                        onclick={() => removeImage(idx)}
                        aria-label={`添付画像 ${idx + 1} を削除`}
                      >
                        ×
                      </button>
                    </div>
                  {/each}
                </div>
              {/if}

              <div class="action-row action-row-between">
                {#if activeModelSummary}
                  <span class="muted small model-indicator">使用モデル: {activeModelSummary}</span>
                {:else}
                  <span></span>
                {/if}
                <button
                  type="button"
                  class="primary-btn"
                  disabled={loading || (!byokText.trim() && images.length === 0)}
                  onclick={handleGenerateByok}
                >
                  {loading ? 'AI が解析中...' : 'AI で差分を作成'}
                </button>
              </div>
            </div>
          {/if}

          {#if apiError}
            <div class="error-box" role="alert">{apiError}</div>
          {/if}

          {#if parsed}
            <div class="preview-section">
              <h3 class="preview-title">差分プレビュー</h3>

              {#if parsed.error}
                <div class="error-box" role="alert">{parsed.error}</div>
              {/if}

              {#if parsed.warnings.length > 0}
                <div class="warn-box">
                  {#each parsed.warnings as w}
                    <div>{w}</div>
                  {/each}
                </div>
              {/if}

              {#if parsed.notes.length > 0}
                <ul class="notes-list">
                  {#each parsed.notes as n}
                    <li>{n}</li>
                  {/each}
                </ul>
              {/if}

              {#if ops.length === 0 && !parsed.error}
                <p class="muted">適用できる変更がありませんでした。</p>
              {:else if ops.length > 0}
                {@const places = getPlaceOptions(doc)}
                <div class="op-list">
                  {#each ops as op (op.id)}
                    <div class="op-card" class:unchecked={!selectedIds[op.id]}>
                      <div class="op-row">
                        <label class="op-check-label">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedIds[op.id])}
                            onchange={() => toggleOp(op.id)}
                          />
                          <span class="kind-badge" data-kind={op.kind}>{kindLabel(op.kind)}</span>
                        </label>

                        <div class="op-summary">
                          {#if op.kind === 'add'}
                            <strong>{op.name}</strong>
                            <span class="op-meta">
                              場所: {#if op.place === NIL_ID}<span class="warn-inline">未指定（要確認）</span>{:else}{formatPlacePath(doc, op.place)}{/if}
                              {#if op.qty !== undefined && (!op.lots || op.lots.length === 0)}
                                · 数量 {op.qty}
                              {/if}
                              {#if op.lots && op.lots.length > 0}
                                · 期限: {formatLotsPreview(op.lots)}
                              {/if}
                            </span>
                            {#if op.categoryName || (op.tagNames && op.tagNames.length > 0)}
                              <span class="op-meta">
                                {#if op.categoryName}
                                  カテゴリ: {op.categoryName}{#if isNewCategoryName(doc, op.categoryName)}<span class="new-badge">（新規作成）</span>{/if}
                                {/if}
                                {#if op.categoryName && op.tagNames && op.tagNames.length > 0}
                                  ·
                                {/if}
                                {#if op.tagNames && op.tagNames.length > 0}
                                  タグ: {#each op.tagNames as tn, ti}{#if ti > 0}, {/if}{tn}{#if isNewTagName(doc, tn)}<span class="new-badge">（新規作成）</span>{/if}{/each}
                                {/if}
                              </span>
                            {/if}
                          {:else if op.kind === 'add-lot'}
                            <strong>{op.targetName}</strong>
                            <span class="op-meta">
                              期限 {op.expiresAt}{#if op.qty !== undefined} · 数量 {op.qty}{/if}
                            </span>
                          {:else if op.kind === 'adjust-qty'}
                            <strong>{op.targetName}</strong>
                            <span class="op-meta">
                              数量 {op.delta >= 0 ? `+${op.delta}` : op.delta}
                            </span>
                          {:else if op.kind === 'move'}
                            <strong>{op.targetName}</strong>
                            <span class="op-meta">
                              移動先: {op.toPlace === NIL_ID
                                ? '未指定（要確認）'
                                : formatPlacePath(doc, op.toPlace)}
                            </span>
                          {:else if op.kind === 'delete'}
                            <strong>{op.targetName}</strong>
                            <span class="op-meta">削除</span>
                            {#if isStorageItem(doc, op.targetItemId)}
                              <div class="op-danger-note">
                                注意: 収納アイテムです。削除すると中身のモノは「未設定」へ移動し、内部の図面は消えます。
                              </div>
                            {/if}
                          {/if}
                          {#if op.reason}
                            <div class="op-reason">{op.reason}</div>
                          {/if}
                        </div>

                        {#if op.kind !== 'delete'}
                          <button
                            type="button"
                            class="inline-edit-btn"
                            onclick={() => {
                              editingOpId = editingOpId === op.id ? null : op.id;
                            }}
                          >
                            {editingOpId === op.id ? '完了' : '編集'}
                          </button>
                        {/if}
                      </div>

                      {#if editingOpId === op.id}
                        <div class="op-edit-form">
                          {#if op.kind === 'add'}
                            <label class="edit-field">
                              <span>名前</span>
                              <input
                                type="text"
                                value={op.name}
                                oninput={(e) => {
                                  const v = e.currentTarget.value;
                                  updateOp(op.id, (cur) =>
                                    cur.kind === 'add' ? { ...cur, name: v } : cur,
                                  );
                                }}
                              />
                            </label>
                            <label class="edit-field">
                              <span>場所</span>
                              <select
                                value={op.place}
                                onchange={(e) => {
                                  const v = e.currentTarget.value as Id;
                                  updateOp(op.id, (cur) =>
                                    cur.kind === 'add'
                                      ? { ...cur, place: v, needsPlaceFix: v === NIL_ID }
                                      : cur,
                                  );
                                }}
                              >
                                {#each places as p}
                                  <option value={p.id}>{p.label}</option>
                                {/each}
                              </select>
                            </label>
                            {#if !op.lots || op.lots.length === 0}
                              <label class="edit-field">
                                <span>数量</span>
                                <input
                                  type="number"
                                  min="0"
                                  placeholder="未指定"
                                  value={op.qty ?? ''}
                                  oninput={(e) => {
                                    const raw = e.currentTarget.value.trim();
                                    if (raw === '') {
                                      updateOp(op.id, (cur) =>
                                        cur.kind === 'add' ? { ...cur, qty: undefined } : cur,
                                      );
                                      return;
                                    }
                                    const n = Number(raw);
                                    if (Number.isFinite(n) && n >= 0) {
                                      updateOp(op.id, (cur) =>
                                        cur.kind === 'add' ? { ...cur, qty: Math.trunc(n) } : cur,
                                      );
                                    }
                                  }}
                                />
                              </label>
                              <div class="edit-lots-block">
                                <button
                                  type="button"
                                  class="inline-edit-btn"
                                  onclick={() => {
                                    updateOp(op.id, (cur) =>
                                      cur.kind === 'add'
                                        ? {
                                            ...cur,
                                            lots: [
                                              {
                                                expiresAt: '',
                                                ...(cur.qty !== undefined ? { qty: cur.qty } : {}),
                                              },
                                            ],
                                            qty: undefined,
                                          }
                                        : cur,
                                    );
                                  }}
                                >
                                  ＋ 期限を設定
                                </button>
                              </div>
                            {:else}
                              <div class="edit-lots-block">
                                <span class="edit-lots-heading">期限ロット（YYYY-MM または YYYY-MM-DD）</span>
                                {#each op.lots as lot, lotIdx}
                                  <div class="edit-lot-row">
                                    <input
                                      type="text"
                                      class="edit-lot-exp"
                                      placeholder="例: 2026-12-12"
                                      aria-label={`ロット ${lotIdx + 1} の期限`}
                                      value={lot.expiresAt ?? ''}
                                      oninput={(e) => {
                                        const v = e.currentTarget.value;
                                        updateOp(op.id, (cur) => {
                                          if (cur.kind !== 'add' || !cur.lots) return cur;
                                          const next = cur.lots.map((l, i) =>
                                            i === lotIdx ? { ...l, expiresAt: v } : l,
                                          );
                                          return { ...cur, lots: next };
                                        });
                                      }}
                                    />
                                    <input
                                      type="number"
                                      class="edit-lot-qty"
                                      min="0"
                                      placeholder="未指定"
                                      aria-label={`ロット ${lotIdx + 1} の数量`}
                                      value={lot.qty ?? ''}
                                      oninput={(e) => {
                                        const raw = e.currentTarget.value.trim();
                                        updateOp(op.id, (cur) => {
                                          if (cur.kind !== 'add' || !cur.lots) return cur;
                                          if (raw === '') {
                                            const next = cur.lots.map((l, i) =>
                                              i === lotIdx ? { expiresAt: l.expiresAt } : l,
                                            );
                                            return { ...cur, lots: next };
                                          }
                                          const n = Number(raw);
                                          if (!Number.isFinite(n) || n < 0) return cur;
                                          const next = cur.lots.map((l, i) =>
                                            i === lotIdx ? { ...l, qty: Math.trunc(n) } : l,
                                          );
                                          return { ...cur, lots: next };
                                        });
                                      }}
                                    />
                                    <button
                                      type="button"
                                      class="inline-edit-btn"
                                      aria-label={`ロット ${lotIdx + 1} を削除`}
                                      onclick={() => {
                                        updateOp(op.id, (cur) => {
                                          if (cur.kind !== 'add' || !cur.lots) return cur;
                                          const next = cur.lots.filter((_, i) => i !== lotIdx);
                                          return {
                                            ...cur,
                                            lots: next.length > 0 ? next : undefined,
                                          };
                                        });
                                      }}
                                    >
                                      削除
                                    </button>
                                  </div>
                                {/each}
                                <div>
                                  <button
                                    type="button"
                                    class="inline-edit-btn"
                                    onclick={() => {
                                      updateOp(op.id, (cur) =>
                                        cur.kind === 'add'
                                          ? {
                                              ...cur,
                                              lots: [...(cur.lots ?? []), { expiresAt: '', qty: 1 }],
                                            }
                                          : cur,
                                      );
                                    }}
                                  >
                                    ＋ ロットを追加
                                  </button>
                                </div>
                              </div>
                            {/if}
                          {:else if op.kind === 'add-lot'}
                            <label class="edit-field">
                              <span>期限 (YYYY-MM または YYYY-MM-DD)</span>
                              <input
                                type="text"
                                value={op.expiresAt}
                                oninput={(e) => {
                                  const v = e.currentTarget.value;
                                  updateOp(op.id, (cur) =>
                                    cur.kind === 'add-lot' ? { ...cur, expiresAt: v } : cur,
                                  );
                                }}
                              />
                            </label>
                            <label class="edit-field">
                              <span>数量</span>
                              <input
                                type="number"
                                min="0"
                                placeholder="未指定"
                                value={op.qty ?? ''}
                                oninput={(e) => {
                                  const raw = e.currentTarget.value.trim();
                                  if (raw === '') {
                                    updateOp(op.id, (cur) =>
                                      cur.kind === 'add-lot' ? { ...cur, qty: undefined } : cur,
                                    );
                                    return;
                                  }
                                  const n = Number(raw);
                                  if (Number.isFinite(n) && n >= 0) {
                                    updateOp(op.id, (cur) =>
                                      cur.kind === 'add-lot' ? { ...cur, qty: Math.trunc(n) } : cur,
                                    );
                                  }
                                }}
                              />
                            </label>
                          {:else if op.kind === 'adjust-qty'}
                            <label class="edit-field">
                              <span>増減数（例: -1, 2）</span>
                              <input
                                type="number"
                                value={op.delta}
                                oninput={(e) => {
                                  const raw = e.currentTarget.value.trim();
                                  if (raw === '' || raw === '-') return;
                                  const n = Number(raw);
                                  if (Number.isFinite(n)) {
                                    updateOp(op.id, (cur) =>
                                      cur.kind === 'adjust-qty'
                                        ? { ...cur, delta: Math.trunc(n) }
                                        : cur,
                                    );
                                  }
                                }}
                              />
                            </label>
                          {:else if op.kind === 'move'}
                            <label class="edit-field">
                              <span>移動先</span>
                              <select
                                value={op.toPlace}
                                onchange={(e) => {
                                  const v = e.currentTarget.value as Id;
                                  updateOp(op.id, (cur) =>
                                    cur.kind === 'move'
                                      ? {
                                          ...cur,
                                          toPlace: v,
                                          toPlaceLabel: formatPlacePath(doc, v),
                                          needsPlaceFix: v === NIL_ID,
                                        }
                                      : cur,
                                  );
                                }}
                              >
                                <option value={NIL_ID} disabled>-- 移動先を選択してください --</option>
                                {#each places.filter((p) => p.id !== NIL_ID) as p}
                                  <option value={p.id}>{p.label}</option>
                                {/each}
                              </select>
                            </label>
                          {/if}
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
        {/if}
      </div>

      <div class="modal-footer">
        <button type="button" class="secondary-btn" onclick={handleClose}>キャンセル</button>
        {#if ops.length > 0}
          <button
            type="button"
            class="primary-btn"
            disabled={selectedOps.length === 0}
            onclick={handleApply}
          >
            適用（{selectedOps.length}件）
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: var(--overlay, rgba(0, 0, 0, 0.45));
  }

  .modal-panel {
    width: 100%;
    max-width: 680px;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: var(--shadow);
    overflow: hidden;
  }

  .modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 18px;
    border-bottom: 1px solid var(--border);
  }

  .modal-title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }

  .close-btn {
    min-width: 36px;
    min-height: 36px;
    border: none;
    background: transparent;
    color: var(--text-muted);
    font-size: 20px;
    cursor: pointer;
    border-radius: 6px;
  }

  .close-btn:hover {
    background: var(--surface-2);
    color: var(--text);
  }

  .modal-body {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .mode-tabs {
    display: flex;
    gap: 8px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 8px;
  }

  .mode-tab {
    min-height: 36px;
    padding: 6px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text-muted);
    font-size: 13px;
    cursor: pointer;
  }

  .mode-tab.active {
    background: var(--accent-soft);
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  .section-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .step-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .step-label,
  .field-label {
    font-size: 13px;
    font-weight: 600;
  }

  .text-input {
    width: 100%;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    resize: vertical;
  }

  .attach-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .file-btn {
    display: inline-flex;
    align-items: center;
    cursor: pointer;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
  }

  .thumb-list {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .thumb-item {
    position: relative;
    width: 64px;
    height: 64px;
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
  }

  .thumb-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .thumb-remove {
    position: absolute;
    top: 2px;
    right: 2px;
    width: 20px;
    height: 20px;
    border: none;
    border-radius: 50%;
    background: var(--surface);
    color: var(--text);
    font-size: 12px;
    cursor: pointer;
  }

  .action-row {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 10px;
  }

  .action-row-between {
    justify-content: space-between;
    flex-wrap: wrap;
  }

  .model-indicator {
    min-width: 0;
    word-break: break-all;
  }

  .warn-inline {
    color: var(--warning);
    font-weight: 600;
  }

  .new-badge {
    color: var(--accent);
    font-weight: 600;
  }

  .op-danger-note {
    margin-top: 2px;
    font-size: 12px;
    color: var(--danger);
    font-weight: 600;
  }

  .primary-btn,
  .secondary-btn {
    min-height: var(--touch, 40px);
    padding: 0 14px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .primary-btn {
    border: none;
    background: var(--accent);
    color: var(--accent-text);
  }

  .primary-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .secondary-btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
  }

  .notice-box,
  .warn-box,
  .error-box {
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 13px;
  }

  .notice-box {
    border: 1px solid var(--border);
    background: var(--surface-2);
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: flex-start;
  }

  .warn-box {
    border: 1px solid var(--warning);
    background: var(--warning-soft);
    color: var(--text);
  }

  .error-box,
  .error-text {
    border: 1px solid var(--danger);
    background: var(--danger-soft);
    color: var(--danger);
  }

  .preview-section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }

  .preview-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }

  .notes-list {
    margin: 0;
    padding-left: 18px;
    font-size: 12px;
    color: var(--text-muted);
  }

  .op-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .op-card {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    background: var(--surface-2);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .op-card.unchecked {
    opacity: 0.55;
  }

  .op-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }

  .op-check-label {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    flex-shrink: 0;
  }

  .op-check-label input[type='checkbox'] {
    accent-color: var(--accent);
  }

  .kind-badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 6px;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
  }

  .kind-badge[data-kind='delete'] {
    border-color: var(--danger);
    color: var(--danger);
  }

  .op-summary {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
  }

  .op-meta {
    font-size: 12px;
    color: var(--text-muted);
  }

  .op-reason {
    font-size: 12px;
    color: var(--text-muted);
  }

  .inline-edit-btn {
    flex-shrink: 0;
    min-height: 32px;
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
    font-size: 12px;
    cursor: pointer;
  }

  .op-edit-form {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }

  .edit-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
    color: var(--text-muted);
  }

  .edit-field input,
  .edit-field select {
    min-height: 34px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
  }

  .edit-lots-block {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .edit-lots-heading {
    font-size: 12px;
    color: var(--text-muted);
  }

  .edit-lot-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .edit-lot-exp {
    flex: 1 1 140px;
    min-width: 0;
    min-height: 34px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
  }

  .edit-lot-qty {
    width: 72px;
    min-height: 34px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
  }

  .modal-footer {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    padding: 12px 18px;
    border-top: 1px solid var(--border);
  }

  .muted {
    color: var(--text-muted);
  }

  .small {
    font-size: 12px;
  }

  .template-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .template-chip {
    min-height: 30px;
    padding: 2px 10px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text);
    font-size: 12px;
    cursor: pointer;
  }

  .template-chip:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
</style>
