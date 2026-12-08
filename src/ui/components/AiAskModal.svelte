<script lang="ts">
  import { ASK_MAX_ITEMS, callByokForAsk } from '../../ai/byok';
  import { getApp } from '../context';

  const app = getApp();

  interface Props {
    open: boolean;
    onclose: () => void;
  }

  let { open, onclose }: Props = $props();

  const PRESETS = [
    '期限が近いものは何がある？',
    'ストックが不足しているものは？',
    '同じものが別の場所に重複していない？',
  ];

  let question = $state('');
  let answer = $state<string | null>(null);
  let loading = $state(false);
  let errorMsg = $state<string | null>(null);

  const doc = $derived($app.doc);
  const aiSettings = $derived($app.ai);

  function handleClose() {
    if (loading) return;
    errorMsg = null;
    onclose();
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (!open || loading) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      handleClose();
    }
  }

  function openSettings() {
    handleClose();
    app.setScreen('settings');
  }

  async function submitQuestion(text: string) {
    const q = text.trim();
    if (!doc || !q) return;
    question = q;
    loading = true;
    errorMsg = null;
    try {
      answer = await callByokForAsk(
        doc,
        {
          provider: aiSettings.byokProvider ?? 'gemini',
          apiKey: aiSettings.byokApiKey ?? '',
          model: aiSettings.byokModel || undefined,
          thinkingLevel: aiSettings.byokThinking || undefined,
        },
        q,
        { defaultWarnDays: $app.defaultWarnDays },
      );
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'AI への質問に失敗しました。';
    } finally {
      loading = false;
    }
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
      aria-labelledby="ai-ask-title"
    >
      <div class="modal-header">
        <h2 id="ai-ask-title" class="modal-title">AI に相談</h2>
        <button type="button" class="close-btn" onclick={handleClose} aria-label="閉じる">
          ×
        </button>
      </div>

      <div class="modal-body">
        {#if !doc}
          <p class="muted">ドキュメントが開かれていません。</p>
        {:else if !(aiSettings.byokApiKey ?? '').trim() || !(aiSettings.byokModel ?? '').trim()}
          <div class="notice-box">
            <p>AI に相談するには、設定画面で AI API 直接連携の API キーとモデルを設定してください。</p>
            <button type="button" class="secondary-btn" onclick={openSettings}>
              設定を開く
            </button>
          </div>
        {:else}
          <div class="preset-row">
            {#each PRESETS as preset}
              <button
                type="button"
                class="preset-chip"
                disabled={loading}
                onclick={() => submitQuestion(preset)}
              >
                {preset}
              </button>
            {/each}
          </div>

          {#if doc.membership.items.length > ASK_MAX_ITEMS}
            <p class="limit-note">
              登録数 {doc.membership.items.length} 件のうち先頭 {ASK_MAX_ITEMS} 件をもとに回答します。
            </p>
          {/if}

          <form
            class="ask-form"
            onsubmit={(e) => {
              e.preventDefault();
              submitQuestion(question);
            }}
          >
            <textarea
              class="text-input"
              rows="3"
              bind:value={question}
              placeholder="在庫や保管場所について質問を入力..."
            ></textarea>
            <div class="action-row">
              <button
                type="submit"
                class="primary-btn"
                disabled={loading || !question.trim()}
              >
                {loading ? '回答を作成中...' : '質問する'}
              </button>
            </div>
          </form>

          {#if errorMsg}
            <div class="error-box" role="alert">{errorMsg}</div>
          {/if}

          {#if answer !== null}
            <div class="answer-box">
              <div class="answer-label">回答</div>
              <div class="answer-body">{answer}</div>
            </div>
          {/if}
        {/if}
      </div>

      <div class="modal-footer">
        <button type="button" class="secondary-btn" onclick={handleClose}>閉じる</button>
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
    max-width: 620px;
    max-height: 88vh;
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
    gap: 14px;
  }

  .preset-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .preset-chip {
    min-height: 34px;
    padding: 4px 12px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text);
    font-size: 12px;
    cursor: pointer;
  }

  .preset-chip:hover:not(:disabled) {
    border-color: var(--accent);
    color: var(--accent);
  }

  .ask-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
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

  .action-row {
    display: flex;
    justify-content: flex-end;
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
  .error-box,
  .answer-box {
    padding: 12px;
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

  .error-box {
    border: 1px solid var(--danger);
    background: var(--danger-soft);
    color: var(--danger);
  }

  .answer-box {
    border: 1px solid var(--border);
    background: var(--surface-2);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .answer-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-muted);
  }

  .answer-body {
    white-space: pre-wrap;
    line-height: 1.55;
  }

  .modal-footer {
    display: flex;
    justify-content: flex-end;
    padding: 12px 18px;
    border-top: 1px solid var(--border);
  }

  .muted {
    color: var(--text-muted);
  }

  .limit-note {
    margin: 0;
    font-size: 12px;
    color: var(--text-muted);
  }
</style>
