<script lang="ts">
  import { getApp } from '../context';
  import {
    computeSearchResultCount,
    getCurrentTutorialStep,
    getTutorialCourse,
  } from '../../app/tutorial';

  const app = getApp();

  type DesktopSlot = 'bottom-left' | 'top-left' | 'bottom-right-high';
  type MobileSlot = 'bottom' | 'top';

  interface RectBox {
    top: number;
    left: number;
    width: number;
    height: number;
    bottom: number;
    right: number;
  }

  let viewportW = $state(typeof window !== 'undefined' ? window.innerWidth : 1280);
  let viewportH = $state(typeof window !== 'undefined' ? window.innerHeight : 800);
  let keyboardOpen = $state(false);
  let targetRect = $state<RectBox | null>(null);
  let cardEl = $state<HTMLElement | null>(null);
  let lastScrolledStepKey = $state<string | null>(null);

  const isMobile = $derived(viewportW < 768);
  const tutorial = $derived($app.tutorial);
  const course = $derived(tutorial ? getTutorialCourse(tutorial.course) : null);
  const step = $derived(tutorial ? getCurrentTutorialStep(tutorial) : null);
  const totalSteps = $derived(course ? course.steps.length : 0);
  const searchResultCount = $derived(computeSearchResultCount($app));

  const stepCtx = $derived.by(() => {
    if (!tutorial) return null;
    return {
      state: $app,
      tutorial,
      isMobile,
      searchResultCount,
    };
  });

  const copy = $derived(step && stepCtx ? step.resolveCopy(stepCtx) : null);
  const offTrack = $derived(step && stepCtx ? step.isOffTrack(stepCtx) : false);
  const targetSelector = $derived(
    step && stepCtx && !offTrack ? step.resolveTargetSelector(stepCtx) : null,
  );
  const hasBottomNav = $derived($app.screen !== 'editor' && $app.screen !== 'start');

  // チュートリアル実行中の body クラス（スクロール末尾の余白確保用）
  $effect(() => {
    const active = Boolean(tutorial);
    if (typeof document === 'undefined') return;
    document.body.classList.toggle('tutorial-active', active);
    return () => {
      document.body.classList.remove('tutorial-active');
    };
  });

  // ビューポートとソフトウェアキーボードの監視
  $effect(() => {
    if (typeof window === 'undefined') return;
    const updateViewport = () => {
      viewportW = window.innerWidth;
      viewportH = window.visualViewport?.height ?? window.innerHeight;
      keyboardOpen =
        window.innerWidth < 768 &&
        window.visualViewport !== null &&
        window.visualViewport !== undefined &&
        window.visualViewport.height < window.innerHeight * 0.75;
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
    };
  });

  function findVisibleTarget(selector: string | null): Element | null {
    if (!selector || typeof document === 'undefined') return null;
    const nodes = document.querySelectorAll(selector);
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return el;
      }
    }
    return null;
  }

  // 対象要素の矩形をリアルタイム追従
  $effect(() => {
    const sel = targetSelector;
    const stepKey = tutorial && step ? `${tutorial.course}:${tutorial.stepIndex}:${sel ?? ''}` : null;
    const collapsed = tutorial?.collapsed ?? false;
    void collapsed;

    if (!tutorial || tutorial.completed || !sel || $app.help || $app.dialog || $app.tutorialModalOpen) {
      targetRect = null;
      return;
    }

    let rafId = 0;
    const measure = (allowScrollIntoView: boolean) => {
      const el = findVisibleTarget(sel);
      if (!el) {
        targetRect = null;
        return;
      }
      if (allowScrollIntoView && stepKey && lastScrolledStepKey !== stepKey) {
        const initial = el.getBoundingClientRect();
        const outOfView =
          initial.top < 56 ||
          initial.bottom > viewportH - 56 ||
          initial.left < 0 ||
          initial.right > viewportW;
        if (outOfView && typeof (el as HTMLElement).scrollIntoView === 'function') {
          (el as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        lastScrolledStepKey = stepKey;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        targetRect = null;
        return;
      }
      targetRect = {
        top: r.top,
        left: r.left,
        width: r.width,
        height: r.height,
        bottom: r.bottom,
        right: r.right,
      };
    };

    const schedule = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measure(false);
      });
    };

    // 初期計測（DOM 描画完了直後に 1 回だけ scrollIntoView 許可）
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      measure(true);
    });

    const onScrollOrResize = () => schedule();
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    const observedEl = findVisibleTarget(sel);
    if (resizeObserver && observedEl) {
      resizeObserver.observe(observedEl);
    }

    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => schedule())
        : null;
    if (mutationObserver) {
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'data-tutorial'],
      });
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  });

  function overlapArea(a: RectBox, b: RectBox): number {
    const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return x * y;
  }

  // PC 幅での自動退避スロット計算（既定は左下）
  const desktopSlot = $derived.by<DesktopSlot>(() => {
    if (isMobile || !targetRect || tutorial?.collapsed || tutorial?.completed) {
      return 'bottom-left';
    }
    const cardW = Math.min(360, Math.max(260, viewportW - 32));
    const cardH = cardEl?.offsetHeight || 220;

    const candidates: { slot: DesktopSlot; box: RectBox }[] = [
      {
        slot: 'bottom-left',
        box: {
          left: 16,
          right: 16 + cardW,
          top: viewportH - 16 - cardH,
          bottom: viewportH - 16,
          width: cardW,
          height: cardH,
        },
      },
      {
        slot: 'top-left',
        box: {
          left: 16,
          right: 16 + cardW,
          top: 112,
          bottom: 112 + cardH,
          width: cardW,
          height: cardH,
        },
      },
      {
        slot: 'bottom-right-high',
        box: {
          left: viewportW - 16 - cardW,
          right: viewportW - 16,
          top: viewportH - 68 - cardH,
          bottom: viewportH - 68,
          width: cardW,
          height: cardH,
        },
      },
    ];

    // 既定の左下と重ならなければそのまま
    if (overlapArea(candidates[0]!.box, targetRect) === 0) {
      return 'bottom-left';
    }

    let best: DesktopSlot = 'bottom-left';
    let minArea = Number.POSITIVE_INFINITY;
    for (const c of candidates) {
      const area = overlapArea(c.box, targetRect);
      if (area < minArea) {
        minArea = area;
        best = c.slot;
      }
    }
    return best;
  });

  // スマホ幅での自動退避スロット計算（既定は下部ナビ直上）
  const mobileSlot = $derived.by<MobileSlot>(() => {
    if (!isMobile || tutorial?.collapsed || tutorial?.completed) {
      return 'bottom';
    }
    if (keyboardOpen) return 'top';
    if (targetRect && targetRect.bottom > viewportH * 0.55) {
      return 'top';
    }
    return 'bottom';
  });

  const badgeAbove = $derived(targetRect ? targetRect.top > 36 : true);
</script>

{#if tutorial && course}
  {#if targetRect && !tutorial.completed && !$app.help && !$app.dialog && !$app.tutorialModalOpen}
    <div
      class="tutorial-spotlight"
      style:top="{Math.max(2, targetRect.top - 4)}px"
      style:left="{Math.max(2, targetRect.left - 4)}px"
      style:width="{targetRect.width + 8}px"
      style:height="{targetRect.height + 8}px"
      aria-hidden="true"
    >
      <span class="spotlight-tag" class:below={!badgeAbove}>
        手順 {tutorial.stepIndex + 1}
      </span>
    </div>
  {/if}

  <aside
    bind:this={cardEl}
    class="tutorial-card"
    class:is-mobile={isMobile}
    class:is-collapsed={tutorial.collapsed}
    class:has-bottom-nav={hasBottomNav}
    class:slot-bottom-left={!isMobile && desktopSlot === 'bottom-left'}
    class:slot-top-left={!isMobile && desktopSlot === 'top-left'}
    class:slot-bottom-right-high={!isMobile && desktopSlot === 'bottom-right-high'}
    class:mobile-top={isMobile && mobileSlot === 'top'}
    class:mobile-bottom={isMobile && mobileSlot === 'bottom'}
    aria-label="アレココ操作チュートリアル"
    data-tutorial-card="true"
  >
    {#if tutorial.collapsed && !tutorial.completed && step}
      <div class="collapsed-bar">
        <span class="collapsed-progress">{tutorial.stepIndex + 1}/{totalSteps}</span>
        <span class="collapsed-label">{step.shortLabel}</span>
        <div class="collapsed-actions">
          <button
            type="button"
            class="card-btn compact"
            onclick={() => app.tutorialToggleCollapsed()}
            aria-label="チュートリアルを展開"
          >
            展開
          </button>
          <button
            type="button"
            class="card-btn compact"
            onclick={() => app.exitTutorial('restore')}
            aria-label="チュートリアルを終了"
          >
            終了
          </button>
        </div>
      </div>
    {:else if tutorial.completed}
      <div class="card-head">
        <div class="card-meta">
          <span class="course-pill">{course.title}</span>
          <span class="step-counter">完了</span>
        </div>
        <button
          type="button"
          class="icon-btn"
          onclick={() => app.exitTutorial('restore')}
          aria-label="チュートリアルを閉じる"
          title="閉じる"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      <h3 class="card-title">{course.title}を完了しました</h3>
      <p class="card-body">
        {#if tutorial.course === 'basic'}
          場所から辿る見方と、名前から逆引きする探し方を体験しました。次は配置図の編集やモノの配置を試してみることもできます。
        {:else}
          配置図へのマーク追加と、エリアの仕切り・マーカー編集を体験しました。いつでも「？ヘルプ」からやり直せます。
        {/if}
      </p>

      <div class="complete-actions">
        <button
          type="button"
          class="card-btn primary-btn"
          onclick={() => void app.startTutorial(course.otherCourseId)}
        >
          {tutorial.course === 'basic' ? '続けて配置図の編集編へ' : '基本編を体験する'}
        </button>
        <button
          type="button"
          class="card-btn"
          onclick={() => app.exitTutorial('keep-sample')}
        >
          このまま見本を自由に触る
        </button>
        <button
          type="button"
          class="card-btn"
          onclick={() => app.exitTutorial('restore')}
        >
          {tutorial.hadPreviousSession ? '終了して元の画面へ' : '最初の画面へ戻る'}
        </button>
      </div>
    {:else if step && copy}
      <div class="card-head">
        <div class="card-meta">
          <span class="course-pill">{course.title}</span>
          <span class="step-counter">{tutorial.stepIndex + 1} / {totalSteps}</span>
        </div>
        <div class="head-controls">
          <button
            type="button"
            class="icon-btn"
            onclick={() => app.tutorialToggleCollapsed()}
            aria-label="チュートリアルを小さく畳む"
            title="小さく畳む"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          <button
            type="button"
            class="icon-btn"
            onclick={() => app.exitTutorial('restore')}
            aria-label="チュートリアルを終了"
            title="終了"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      <h3 class="card-title">{copy.title}</h3>
      <p class="card-body">{copy.body}</p>

      {#if copy.hint}
        <p class="card-hint" role="status">{copy.hint}</p>
      {/if}

      {#if offTrack}
        <div class="offtrack-box">
          <p class="offtrack-text">別の画面へ移動しています。元の画面へ戻って続けられます。</p>
          <button
            type="button"
            class="card-btn recover-btn"
            onclick={() => app.tutorialRecoverStep()}
          >
            この手順の画面へ戻る
          </button>
        </div>
      {/if}

      <div class="card-footer">
        <button
          type="button"
          class="card-btn"
          disabled={tutorial.stepIndex === 0}
          onclick={() => app.tutorialPrevStep()}
        >
          戻る
        </button>
        <button
          type="button"
          class="card-btn"
          onclick={() => app.tutorialNextStep()}
        >
          次へ
        </button>
      </div>
    {/if}
  </aside>
{/if}

<style>
  :global(body.tutorial-active .list-pane),
  :global(body.tutorial-active .item-list),
  :global(body.tutorial-active .table-body),
  :global(body.tutorial-active .kuukan-screen),
  :global(body.tutorial-active .detail-region) {
    padding-bottom: 168px;
  }

  .tutorial-spotlight {
    position: fixed;
    z-index: 80;
    pointer-events: none;
    border-radius: var(--radius-small);
    border: 2.5px solid var(--accent);
    box-shadow:
      inset 0 0 0 2px var(--surface),
      0 0 0 2px var(--surface),
      0 0 0 5px color-mix(in srgb, var(--accent) 26%, transparent);
    transition:
      top 150ms ease-out,
      left 150ms ease-out,
      width 150ms ease-out,
      height 150ms ease-out;
  }

  @media (prefers-reduced-motion: reduce) {
    .tutorial-spotlight {
      transition: none;
    }
  }

  .spotlight-tag {
    position: absolute;
    top: -24px;
    left: 0;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 11px;
    font-weight: 700;
    line-height: 1.4;
    white-space: nowrap;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.22);
  }

  .spotlight-tag.below {
    top: auto;
    bottom: -24px;
  }

  .tutorial-card {
    position: fixed;
    z-index: 85;
    width: min(360px, calc(100vw - 32px));
    background: var(--surface);
    border: 1.5px solid color-mix(in srgb, var(--accent) 55%, var(--border));
    border-radius: var(--radius);
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
    padding: var(--space-3) var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    box-sizing: border-box;
    color: var(--text);
  }

  .tutorial-card.is-collapsed {
    padding: var(--space-1) var(--space-2);
  }

  .tutorial-card.slot-bottom-left {
    left: 16px;
    bottom: 16px;
  }

  .tutorial-card.slot-top-left {
    left: 16px;
    top: 112px;
  }

  .tutorial-card.slot-bottom-right-high {
    right: 16px;
    bottom: 68px;
  }

  .tutorial-card.is-mobile {
    width: auto;
    left: 8px;
    right: 8px;
  }

  .tutorial-card.is-mobile.mobile-bottom {
    bottom: 8px;
  }

  .tutorial-card.is-mobile.mobile-bottom.has-bottom-nav {
    bottom: calc(var(--bottom-nav-h, 56px) + env(safe-area-inset-bottom, 0px) + 8px);
  }

  .tutorial-card.is-mobile.mobile-top {
    top: 56px;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }

  .card-meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }

  .course-pill {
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

  .step-counter {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-muted);
    white-space: nowrap;
  }

  .head-controls {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex-shrink: 0;
  }

  .icon-btn {
    width: 40px;
    height: 40px;
    min-width: 40px;
    min-height: 40px;
    padding: 0;
    border-radius: var(--radius-small);
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .icon-btn svg {
    width: 18px;
    height: 18px;
  }

  .card-title {
    margin: 0;
    font-size: var(--font-size);
    font-weight: 700;
    line-height: 1.4;
    color: var(--text);
  }

  .card-body {
    margin: 0;
    font-size: var(--font-size-small);
    line-height: 1.55;
    color: var(--text);
  }

  .card-hint {
    margin: 0;
    padding: var(--space-2);
    border-radius: var(--radius-small);
    background: var(--surface-2);
    border-left: 3px solid var(--accent);
    font-size: 12px;
    line-height: 1.45;
    color: var(--text);
  }

  .offtrack-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-2);
    border-radius: var(--radius-small);
    background: var(--surface-2);
    border: 1px solid var(--border);
  }

  .offtrack-text {
    margin: 0;
    font-size: 12px;
    color: var(--text-muted);
    line-height: 1.4;
  }

  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    margin-top: var(--space-1);
  }

  .complete-actions {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-top: var(--space-1);
  }

  .card-btn {
    min-height: 40px;
    padding: 0 var(--space-3);
    border-radius: var(--radius-small);
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    font-size: var(--font-size-small);
    font-weight: 600;
    cursor: pointer;
    flex: 1;
  }

  .card-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .card-btn.primary-btn {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }

  .card-btn.recover-btn {
    background: var(--accent-soft);
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    color: var(--accent);
  }

  .card-btn.compact {
    flex: 0 0 auto;
    padding: 0 var(--space-2);
    font-size: 12px;
  }

  .collapsed-bar {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 44px;
  }

  .collapsed-progress {
    font-size: 12px;
    font-weight: 700;
    color: var(--accent);
    white-space: nowrap;
  }

  .collapsed-label {
    font-size: var(--font-size-small);
    font-weight: 600;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
  }

  .collapsed-actions {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex-shrink: 0;
  }
</style>
