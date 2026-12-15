<script lang="ts">
  import { getApp } from '../context';
  import { TUTORIAL_COURSES, type TutorialCourseId } from '../../app/tutorial';

  const app = getApp();

  const open = $derived($app.tutorialModalOpen);
  const isSampleWelcome = $derived($app.isSample && !$app.tutorial);
  const courses = [TUTORIAL_COURSES.basic, TUTORIAL_COURSES.advanced];

  $effect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        app.closeTutorialModal();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  function choose(id: TutorialCourseId): void {
    void app.startTutorial(id);
  }
</script>

{#if open}
  <div
    class="tutorial-modal-backdrop"
    role="presentation"
    onclick={() => app.closeTutorialModal()}
  ></div>
  <div
    class="tutorial-modal"
    role="dialog"
    aria-modal="true"
    aria-labelledby="tutorial-modal-title"
  >
    <div class="modal-head">
      <div>
        <h2 id="tutorial-modal-title">アレココ操作チュートリアル</h2>
        <p class="modal-lead">
          {isSampleWelcome
            ? '見本データで操作を順を追って試すか、そのまま自由に触ってみることができます。'
            : '見本データを使って、実際の画面を操作しながら学べます。'}
        </p>
      </div>
      {#if !isSampleWelcome}
        <button
          type="button"
          class="ghost close-btn"
          onclick={() => app.closeTutorialModal()}
          aria-label="チュートリアル選択を閉じる"
        >
          閉じる
        </button>
      {/if}
    </div>

    <div class="course-grid">
      {#each courses as course (course.id)}
        <button
          type="button"
          class="course-card"
          data-tutorial-course={course.id}
          onclick={() => choose(course.id)}
        >
          <div class="course-top">
            <span class="course-icon" aria-hidden="true">
              {#if course.id === 'basic'}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                  <polyline points="9 22 9 12 15 12 15 22" />
                </svg>
              {:else}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="12" y1="3" x2="12" y2="12" />
                </svg>
              {/if}
            </span>
            <div class="course-meta">
              <span class="course-title">{course.title}</span>
              <span class="course-duration">{course.durationLabel}</span>
            </div>
          </div>
          <p class="course-subtitle">{course.subtitle}</p>
          <p class="course-summary">{course.summary}</p>
          <span class="course-cta" class:is-primary={course.id === 'basic'}>このコースを始める</span>
        </button>
      {/each}
    </div>

    {#if isSampleWelcome}
      <button
        type="button"
        class="free-explore-btn"
        onclick={() => app.closeTutorialModal()}
      >
        見本を自由に触る
      </button>
    {/if}

    {#if $app.doc && !$app.tutorial && !$app.isSample}
      <p class="safety-note">
        現在開いているファイルはいったん脇に置いてお試しします。終了すると元の画面と内容へそのまま戻り、元のファイルには一切保存されません。
      </p>
    {:else}
      <p class="safety-note">
        チュートリアル中の操作は見本データだけで行われ、端末にファイルは作られません。
      </p>
    {/if}
  </div>
{/if}

<style>
  .tutorial-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 120;
    background: rgba(0, 0, 0, 0.35);
  }

  .tutorial-modal {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 121;
    width: min(560px, calc(100vw - 24px));
    max-height: calc(100vh - 32px);
    overflow-y: auto;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    padding: var(--space-5);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    box-sizing: border-box;
  }

  .modal-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-3);
  }

  h2 {
    margin: 0;
    font-size: var(--font-size-large);
    color: var(--text);
  }

  .modal-lead {
    margin: var(--space-1) 0 0;
    font-size: var(--font-size-small);
    color: var(--text-muted);
    line-height: 1.5;
  }

  .close-btn {
    min-height: 40px;
    padding: 0 var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
    color: var(--text);
    flex-shrink: 0;
  }

  .course-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-3);
  }

  .course-card {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    text-align: left;
    white-space: normal;
    gap: var(--space-2);
    padding: var(--space-4);
    min-height: 44px;
    background: var(--surface-2);
    border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--border));
    border-radius: var(--radius);
    color: var(--text);
    cursor: pointer;
    transition: border-color var(--duration-fast), background-color var(--duration-fast);
  }

  .course-card:hover,
  .course-card:focus-visible {
    background: var(--accent-soft);
    border-color: var(--accent);
    outline: none;
  }

  .course-card:focus-visible {
    box-shadow: 0 0 0 2px var(--focus);
  }

  .course-top {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .course-icon {
    width: 36px;
    height: 36px;
    border-radius: var(--radius-small);
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--accent);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .course-icon svg {
    width: 20px;
    height: 20px;
  }

  .course-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .course-title {
    font-size: var(--font-size);
    font-weight: 700;
    color: var(--text);
  }

  .course-duration {
    font-size: 12px;
    color: var(--text-muted);
  }

  .course-subtitle {
    margin: 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--accent);
  }

  .course-summary {
    margin: 0;
    font-size: var(--font-size-small);
    color: var(--text-muted);
    line-height: 1.5;
    flex: 1;
  }

  .course-cta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 40px;
    margin-top: var(--space-1);
    padding: 0 var(--space-3);
    border-radius: var(--radius-small);
    background: var(--surface);
    border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
    color: var(--accent);
    font-size: var(--font-size-small);
    font-weight: 600;
  }

  .course-cta.is-primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }

  .free-explore-btn {
    width: 100%;
    min-height: 44px;
    padding: 0 var(--space-4);
    border-radius: var(--radius-small);
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    font-size: var(--font-size-small);
    font-weight: 600;
    cursor: pointer;
  }

  .free-explore-btn:hover {
    background: var(--surface-2);
  }

  .safety-note {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    background: var(--surface-2);
    border-left: 3px solid var(--accent);
    border-radius: var(--radius-small);
    font-size: var(--font-size-small);
    color: var(--text-muted);
    line-height: 1.5;
  }

  @media (max-width: 600px) {
    .tutorial-modal {
      padding: var(--space-4);
    }

    .course-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
