<script lang="ts">
  import { getApp } from '../context';
  import { CREDITS } from '../../app/credits';
  import {
    fetchAvailableModels,
    type ByokModelInfo,
    type ByokProvider,
    type ByokThinkingLevel,
  } from '../../ai/byok';

  const app = getApp();

  let availableModels = $state<ByokModelInfo[]>([]);
  let modelsLoading = $state(false);
  let modelsError = $state<string | null>(null);
  let lastFetchedKey = $state('');
  let inFlightSig = $state('');
  let autoFetchedOnMount = $state(false);
  let fetchSeq = 0;

  const isByokKeyMissing = $derived(
    $app.ai.byok && !($app.ai.byokApiKey ?? '').trim(),
  );
  const isByokModelMissing = $derived(
    $app.ai.byok && !($app.ai.byokModel ?? '').trim(),
  );
  const isByokIncomplete = $derived(isByokKeyMissing || isByokModelMissing);
  const selectedModelInfo = $derived(
    availableModels.find((m) => m.id === ($app.ai.byokModel ?? '').trim()),
  );

  // 保存済みキーがある状態で設定画面を開いた初回のみ自動でモデル一覧を取得する
  $effect(() => {
    const enabled = $app.ai.byok;
    const provider = $app.ai.byokProvider ?? 'gemini';
    const key = ($app.ai.byokApiKey ?? '').trim();
    if (!enabled) {
      autoFetchedOnMount = false;
      return;
    }
    if (
      !autoFetchedOnMount &&
      key &&
      availableModels.length === 0 &&
      !modelsLoading &&
      !modelsError
    ) {
      autoFetchedOnMount = true;
      void loadModels(provider, key);
    }
  });

  function saveActiveByokProfile(
    provider: ByokProvider,
    patch: { apiKey?: string; model?: string; thinking?: ByokThinkingLevel },
  ): void {
    const prevProfiles = $app.ai.byokProfiles ?? {};
    const curProf = prevProfiles[provider] ?? {
      apiKey: ($app.ai.byokProvider ?? 'gemini') === provider ? ($app.ai.byokApiKey ?? '') : '',
      model: ($app.ai.byokProvider ?? 'gemini') === provider ? ($app.ai.byokModel ?? '') : '',
      thinking: ($app.ai.byokProvider ?? 'gemini') === provider ? ($app.ai.byokThinking ?? '') : '',
    };
    const nextProf = {
      apiKey: patch.apiKey !== undefined ? patch.apiKey : (curProf.apiKey ?? ''),
      model: patch.model !== undefined ? patch.model : (curProf.model ?? ''),
      thinking: patch.thinking !== undefined ? patch.thinking : (curProf.thinking ?? ''),
    };
    app.setAiSettings({
      ...$app.ai,
      byokProvider: provider,
      byokApiKey: nextProf.apiKey,
      byokModel: nextProf.model,
      byokThinking: nextProf.thinking,
      byokProfiles: {
        ...prevProfiles,
        [provider]: nextProf,
      },
    });
  }

  async function loadModels(
    provider: ByokProvider,
    apiKey: string,
    opts?: { force?: boolean },
  ): Promise<void> {
    const key = apiKey.trim();
    if (!key) {
      fetchSeq += 1;
      availableModels = [];
      modelsError = null;
      lastFetchedKey = '';
      inFlightSig = '';
      modelsLoading = false;
      return;
    }
    const sig = `${provider}:${key}`;
    if (inFlightSig === sig) return;
    if (!opts?.force && lastFetchedKey === sig && availableModels.length > 0) return;

    const mySeq = ++fetchSeq;
    inFlightSig = sig;
    modelsLoading = true;
    modelsError = null;
    try {
      const list = await fetchAvailableModels(provider, key);
      if (mySeq !== fetchSeq) return;
      availableModels = list;
      lastFetchedKey = sig;
      const cur = ($app.ai.byokModel ?? '').trim();
      const matched = cur !== '' ? list.find((m) => m.id === cur) : undefined;
      if (!matched && cur !== '') {
        saveActiveByokProfile(provider, { apiKey: key, model: '', thinking: '' });
      }
    } catch (err) {
      if (mySeq !== fetchSeq) return;
      availableModels = [];
      lastFetchedKey = '';
      modelsError = err instanceof Error ? err.message : 'モデル一覧の取得に失敗しました。';
    } finally {
      if (mySeq === fetchSeq) {
        inFlightSig = '';
        modelsLoading = false;
      }
    }
  }

  // 説明ページの場所（アプリと同じ場所の ai.md。詳細設計 段階7 F3）
  const aiPageUrl = new URL('ai.md', document.baseURI).href;
  const llmsUrl = new URL('llms.txt', document.baseURI).href;
  const askText = `${llmsUrl} を読んで、アレココの文書の編集ルールを確認してください。そのうえで、添付する文書（JSON）に以下の持ち物を追加し、編集後のJSONファイルを返してください。

【追加したいモノのリスト例】
- 名前: ハサミ, 置き場: デスク周り, カテゴリ: 文具, タグ: 仕事
- 名前: 単3乾電池, 置き場: 引き出し1, カテゴリ: 消耗品, 数量: 4
- 名前: 予備のメガネ, 置き場: 未設定`;

  async function copyAsk(): Promise<void> {
    try {
      await navigator.clipboard.writeText(askText);
      app.showToast('info', 'AIへの頼み方をコピーしました');
    } catch {
      app.showToast('error', 'コピーできませんでした。下の文を選んでコピーしてください');
    }
  }
</script>

<div class="settings-screen">
  <div class="settings-container">
    <h1 class="settings-title">設定</h1>

    <section class="settings-section">
      <h2 class="section-title">外観</h2>

      <div class="setting-item">
        <span class="setting-field-label">テーマ</span>
        <div class="theme-switcher" role="group" aria-label="テーマの切り替え">
          <button
            type="button"
            class="theme-btn"
            class:active={$app.theme === 'system'}
            onclick={() => app.setTheme('system')}
          >
            システム連動
          </button>
          <button
            type="button"
            class="theme-btn"
            class:active={$app.theme === 'light'}
            onclick={() => app.setTheme('light')}
          >
            ライト
          </button>
          <button
            type="button"
            class="theme-btn"
            class:active={$app.theme === 'dark'}
            onclick={() => app.setTheme('dark')}
          >
            ダーク
          </button>
        </div>
        <p class="setting-description">
          画面の配色（ライト・ダークモード）を切り替えます。この設定はこのブラウザに保存されます。
        </p>
      </div>
    </section>

    <section class="settings-section">
      <h2 class="section-title">保存</h2>

      <div class="setting-item">
        <label class="autosave-label">
          <input
            type="checkbox"
            checked={$app.autosave}
            onchange={(e) => app.setAutosave(e.currentTarget.checked)}
          />
          <span class="checkbox-text">自動保存</span>
        </label>
        <p class="setting-description">
          変更してから約1秒後に、開いているファイルへ自動で書き込みます。この設定はこのブラウザに保存されます。
        </p>
      </div>

      <div class="setting-item">
        <button
          type="button"
          onclick={() => void app.saveAs()}
        >
          別の名前で保存
        </button>
      </div>
    </section>

    <section class="settings-section">
      <h2 class="section-title">期限・ストック管理</h2>

      <div class="setting-item">
        <label class="setting-field-label" for="settings-warn-days">
          期限が近いと知らせる日数（既定）
        </label>
        <div class="warn-days-row">
          <input
            id="settings-warn-days"
            type="number"
            min="1"
            max="365"
            value={$app.defaultWarnDays}
            onchange={(e) => app.setDefaultWarnDays(Number(e.currentTarget.value))}
            class="warn-days-input"
          />
          <span class="muted small">日前から「間近」として表示</span>
        </div>
        <p class="setting-description">
          期限の何日前から警告や絞り込み対象に含めるかを決めます。モノの詳細画面でモノごとに上書きもできます。
        </p>
      </div>
    </section>

    <section class="settings-section">
      <h2 class="section-title">AI インテグレーション（オプトイン）</h2>
      <p class="setting-description">
        すべて初期状態ではオフです。有効にした機能だけ画面にボタンが表示されます。
      </p>

      <div class="setting-item">
        <label class="toggle-row">
          <input
            type="checkbox"
            checked={$app.ai.diffPatch}
            onchange={(e) =>
              app.setAiSettings({ ...$app.ai, diffPatch: e.currentTarget.checked })}
          />
          <span class="setting-field-label">外部 AI 連携（差分パッチのコピペ）</span>
        </label>
        <p class="setting-description">
          ChatGPT / Gemini / Claude などの外部 AI に渡すプロンプトをコピーし、返ってきた JSON 差分をプレビュー付きで取り込みます。
        </p>
      </div>

      <div class="setting-item">
        <label class="toggle-row">
          <input
            type="checkbox"
            checked={$app.ai.byok}
            onchange={(e) =>
              app.setAiSettings({ ...$app.ai, byok: e.currentTarget.checked })}
          />
          <span class="setting-field-label">AI API 直接連携（自分の API キーを使用）</span>
        </label>
        <p class="setting-description">
          API キーをブラウザ（localStorage）に保存し、Gemini / OpenAI / Anthropic の外部 API へ直接送信して画像付き登録や在庫相談を行います。
        </p>

        {#if $app.ai.byok}
          <div class="ai-subconfig">
            {#if isByokIncomplete}
              <div class="ai-incomplete-banner" role="status">
                設定未完了：{isByokKeyMissing
                  ? 'API キーを入力してください'
                  : 'モデルを選択してください'}
              </div>
            {/if}

            <label class="ai-field">
              <span>プロバイダー</span>
              <select
                value={$app.ai.byokProvider ?? 'gemini'}
                onchange={(e) => {
                  const prevProvider = $app.ai.byokProvider ?? 'gemini';
                  const nextProvider = e.currentTarget.value as ByokProvider;
                  fetchSeq += 1;
                  availableModels = [];
                  modelsError = null;
                  lastFetchedKey = '';
                  inFlightSig = '';
                  modelsLoading = false;
                  autoFetchedOnMount = true;

                  // 切替前プロバイダーの値を確実にプロファイルへ保存したうえで、切替先プロバイダー専用プロファイルを復元する
                  const nextProfiles = {
                    ...($app.ai.byokProfiles ?? {}),
                    [prevProvider]: {
                      apiKey: ($app.ai.byokApiKey ?? '').trim(),
                      model: ($app.ai.byokModel ?? '').trim(),
                      thinking: $app.ai.byokThinking ?? '',
                    },
                  };
                  const restored = nextProfiles[nextProvider] ?? {};
                  const restoredKey = (restored.apiKey ?? '').trim();
                  app.setAiSettings({
                    ...$app.ai,
                    byokProvider: nextProvider,
                    byokApiKey: restoredKey,
                    byokModel: restored.model ?? '',
                    byokThinking: restored.thinking ?? '',
                    byokProfiles: nextProfiles,
                  });
                  // 切替先プロバイダー自身の保存済みキーがある場合のみモデル一覧を取得する
                  if (restoredKey) {
                    void loadModels(nextProvider, restoredKey);
                  }
                }}
              >
                <option value="gemini">Google Gemini</option>
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic Claude</option>
              </select>
            </label>

            <label class="ai-field">
              <span>API キー</span>
              <input
                type="password"
                class:is-incomplete={isByokKeyMissing}
                value={$app.ai.byokApiKey ?? ''}
                placeholder="API キーを入力"
                oninput={(e) => {
                  const key = e.currentTarget.value.trim();
                  autoFetchedOnMount = true;
                  saveActiveByokProfile($app.ai.byokProvider ?? 'gemini', { apiKey: key });
                  if (!key) {
                    fetchSeq += 1;
                    availableModels = [];
                    modelsError = null;
                    lastFetchedKey = '';
                    inFlightSig = '';
                    modelsLoading = false;
                  }
                }}
                onchange={(e) => {
                  const key = e.currentTarget.value.trim();
                  if (key) {
                    void loadModels($app.ai.byokProvider ?? 'gemini', key);
                  }
                }}
              />
            </label>

            <div class="ai-field">
              <div class="ai-model-header">
                <span>モデル</span>
                <button
                  type="button"
                  class="small"
                  disabled={modelsLoading || !($app.ai.byokApiKey ?? '').trim()}
                  onclick={() =>
                    loadModels($app.ai.byokProvider ?? 'gemini', $app.ai.byokApiKey ?? '', {
                      force: true,
                    })}
                >
                  {modelsLoading ? '取得中…' : '利用可能なモデルを取得'}
                </button>
              </div>
              {#if availableModels.length > 0}
                <select
                  aria-label="取得済みモデル"
                  class:is-incomplete={isByokModelMissing}
                  value={$app.ai.byokModel ?? ''}
                  onchange={(e) => {
                    const modelId = e.currentTarget.value;
                    const info = availableModels.find((m) => m.id === modelId);
                    saveActiveByokProfile($app.ai.byokProvider ?? 'gemini', {
                      model: modelId,
                      thinking: info?.supportsThinking ? ($app.ai.byokThinking ?? '') : '',
                    });
                  }}
                >
                  <option value="">-- モデルを選択してください --</option>
                  {#each availableModels as m}
                    <option value={m.id}>
                      {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                    </option>
                  {/each}
                </select>
              {:else}
                <select
                  aria-label="取得済みモデル"
                  disabled
                  class:is-incomplete={isByokModelMissing}
                >
                  <option value="">
                    {($app.ai.byokModel ?? '').trim()
                      ? $app.ai.byokModel
                      : '-- 先に「利用可能なモデルを取得」を押してください --'}
                  </option>
                </select>
              {/if}
              {#if modelsError}
                <p class="ai-model-error" role="alert">{modelsError}</p>
              {/if}
            </div>

            {#if selectedModelInfo?.supportsThinking}
              <label class="ai-field">
                <span>Think レベル</span>
                <select
                  aria-label="Think レベル"
                  value={$app.ai.byokThinking ?? ''}
                  onchange={(e) =>
                    saveActiveByokProfile($app.ai.byokProvider ?? 'gemini', {
                      thinking: e.currentTarget.value as ByokThinkingLevel,
                    })}
                >
                  <option value="">指定しない（モデル既定）</option>
                  <option value="minimal">minimal</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
              </label>
            {/if}
          </div>
        {/if}
      </div>

      <div class="setting-item">
        <label class="toggle-row">
          <input
            type="checkbox"
            checked={$app.ai.mcp}
            onchange={(e) =>
              app.setAiSettings({ ...$app.ai, mcp: e.currentTarget.checked })}
          />
          <span class="setting-field-label">ローカル MCP サーバー案内を表示</span>
        </label>
        <p class="setting-description">
          Claude Desktop や Cursor などの MCP クライアントからローカルの JSON ファイルを直接読み書きする設定例を表示します。
        </p>

        {#if $app.ai.mcp}
          <div class="ai-subconfig">
            <div class="small muted">提供ツール: list_places / search_items / check_expiring / apply_patch</div>
            <pre class="mcp-snippet"><code>{JSON.stringify(
  {
    mcpServers: {
      arekoko: {
        command: 'node',
        args: ['mcp/server.mjs', '/path/to/your/arekoko.json'],
      },
    },
  },
  null,
  2,
)}</code></pre>
          </div>
        {/if}
      </div>
    </section>

    <section class="settings-section">
      <h2 class="section-title">AIに持ち物を登録させたい方向けのガイド</h2>
      <details class="ai-guide-details">
        <summary class="ai-guide-summary">手順と指示文のテンプレートを見る</summary>
        <div class="ai-guide-content">
          <p class="ai-lead">
            ChatGPTなどの外部AIサービスをご自身でお使いの方で、持ち物データをまとめて追加したい場合の手順です。<br />
            <span class="muted small">※ 本アプリ自体が外部AIと通信したり、データを学習に利用したりすることはありません。</span>
          </p>

          <div class="ai-steps">
            <div class="ai-step">
              <span class="step-num">STEP 1</span>
              <div class="step-body">
                <strong>ファイルの複製（バックアップ）を取る</strong>
                <p class="step-desc">
                  編集前の安全のため、上の「別の名前で保存」などを使って、現在のファイルのバックアップを手元に残しておいてください。
                </p>
              </div>
            </div>

            <div class="ai-step">
              <span class="step-num">STEP 2</span>
              <div class="step-body">
                <strong>手元のAIに指示文とファイル（JSON）を渡す</strong>
                <p class="step-desc">
                  下のボタンで指示文をコピーし、追加したいモノを書き添えて、保存したファイル（JSON）と一緒にAIへ渡します。
                </p>
              </div>
            </div>

            <div class="ai-step">
              <span class="step-num">STEP 3</span>
              <div class="step-body">
                <strong>AIが編集したファイルを本アプリで開く</strong>
                <p class="step-desc">
                  AIから返ってきたJSONファイルを、アレココの「ファイルを開く」で読み込みます。AIが追加した内容は、読み込み時に一覧で確認できます。
                </p>
              </div>
            </div>
          </div>

          <div class="ai-template-box">
            <div class="ai-template-header">
              <span class="template-label">AIへの指示文（プロンプト）</span>
              <button type="button" class="primary small" onclick={copyAsk}>指示文をコピー</button>
            </div>
            <pre class="ai-ask">{askText}</pre>
          </div>

          <div class="ai-more-info">
            <a class="ai-spec-link" href={aiPageUrl} target="_blank" rel="noopener">
              詳しい仕様書（ai.md）を開く ↗
            </a>
          </div>
        </div>
      </details>
    </section>

    <section class="settings-section">
      <h2 class="section-title">クレジット</h2>
      <dl class="credits-grid">
        <div class="credit-row">
          <dt>アプリ名</dt>
          <dd>{CREDITS.appName}</dd>
        </div>
        <div class="credit-row">
          <dt>作者</dt>
          <dd>{CREDITS.author ?? '未設定'}</dd>
        </div>
        <div class="credit-row">
          <dt>ライセンス</dt>
          <dd>{CREDITS.license ?? '未設定'}</dd>
        </div>
      </dl>

      <h3 class="libraries-heading">使っているライブラリ</h3>
      <ul class="libraries-list">
        {#each CREDITS.libraries as lib}
          <li class="library-item">
            <span class="lib-name">{lib.name}</span>
            <span class="lib-license muted">({lib.license})</span>
          </li>
        {/each}
      </ul>
    </section>
  </div>
</div>

<style>
  .settings-screen {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-5) var(--space-4);
  }

  .settings-container {
    max-width: 600px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }

  .settings-title {
    margin: 0;
    font-size: var(--font-size-large);
    font-weight: 700;
  }

  .settings-section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding-bottom: var(--space-5);
    border-bottom: 1px solid var(--border);
  }

  .settings-section:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }

  .section-title {
    margin: 0;
    font-size: var(--font-size);
    font-weight: 600;
  }

  .setting-item {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .setting-field-label {
    display: block;
    font-size: var(--font-size);
    font-weight: 600;
    margin-bottom: var(--space-2);
  }

  .theme-switcher {
    display: inline-flex;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 3px;
    gap: 3px;
    margin-bottom: var(--space-2);
  }

  .theme-btn {
    border: none;
    background: transparent;
    border-radius: var(--radius-small);
    padding: var(--space-1) var(--space-3);
    font-size: var(--font-size-small);
    font-weight: 500;
    color: var(--text-muted);
    cursor: pointer;
    min-height: 32px;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .theme-btn:hover:not(.active) {
    color: var(--text);
  }

  .theme-btn.active {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
    font-weight: 600;
  }

  .autosave-label {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--touch);
    cursor: pointer;
    font-weight: 500;
    color: var(--text);
  }

  .autosave-label input[type='checkbox'] {
    width: 18px;
    height: 18px;
    cursor: pointer;
  }

  .setting-description {
    margin: 0;
    font-size: var(--font-size-small);
    color: var(--text-muted);
    line-height: var(--line-height);
  }

  .credits-grid {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .credit-row {
    display: flex;
    gap: var(--space-4);
    font-size: var(--font-size-small);
  }

  .credit-row dt {
    width: 80px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .credit-row dd {
    margin: 0;
    font-weight: 500;
  }

  .libraries-heading {
    margin: var(--space-3) 0 0;
    font-size: var(--font-size-small);
    font-weight: 600;
    color: var(--text-muted);
  }

  .libraries-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .library-item {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--font-size-small);
  }

  .lib-name {
    font-weight: 500;
  }

  /* AIガイドのアコーディオン */
  .ai-guide-details {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }

  .ai-guide-summary {
    padding: var(--space-3) var(--space-4);
    font-weight: 500;
    cursor: pointer;
    user-select: none;
    background: var(--surface-2);
    transition: background var(--duration-fast);
  }

  .ai-guide-summary:hover {
    background: var(--surface-hover, var(--border));
  }

  .ai-guide-content {
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    border-top: 1px solid var(--border);
  }

  .ai-lead {
    margin: 0;
    line-height: var(--line-height);
    font-size: var(--font-size);
  }

  .ai-steps {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    background: var(--surface-2);
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-small);
  }

  .ai-step {
    display: flex;
    gap: var(--space-3);
    align-items: flex-start;
  }

  .step-num {
    font-size: 11px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--radius-small);
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--text-muted);
    flex-shrink: 0;
    line-height: 1.2;
    margin-top: 2px;
  }

  .step-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--font-size-small);
  }

  .step-desc {
    margin: 0;
    color: var(--text-muted);
  }

  .ai-template-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .ai-template-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .template-label {
    font-weight: 600;
    font-size: var(--font-size-small);
  }

  .ai-ask {
    margin: 0;
    padding: var(--space-3);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 12px;
    line-height: 1.5;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
    user-select: all;
    font-family: inherit;
  }

  .ai-more-info {
    font-size: var(--font-size-small);
  }

  .ai-spec-link {
    color: var(--accent);
    text-decoration: underline;
  }

  .warn-days-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .warn-days-input {
    width: 84px;
    min-height: var(--touch);
    padding: 0 var(--space-2);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-small);
    background: var(--bg);
    color: var(--text);
  }

  .toggle-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--touch);
    cursor: pointer;
  }

  .ai-subconfig {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
    background: var(--surface-2);
  }

  .ai-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--font-size-small);
    color: var(--text-muted);
  }

  .ai-field input,
  .ai-field select {
    min-height: var(--touch);
    padding: 0 var(--space-2);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-small);
    background: var(--bg);
    color: var(--text);
  }

  .mcp-snippet {
    margin: 0;
    padding: var(--space-2);
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
    background: var(--bg);
    font-size: 12px;
    line-height: 1.45;
  }

  .ai-model-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }

  .ai-model-error {
    margin: 0;
    font-size: var(--font-size-small);
    color: var(--danger);
  }

  .ai-incomplete-banner {
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--warning);
    border-radius: var(--radius-small);
    background: var(--warning-soft);
    color: var(--warning);
    font-size: var(--font-size-small);
    font-weight: 600;
  }

  .ai-field input.is-incomplete,
  .ai-field select.is-incomplete {
    border-color: var(--warning);
  }
</style>
