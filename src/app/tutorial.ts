// アプリ内対話型チュートリアルのコース定義・進行判定（UI 非依存の純粋モジュール）。

import type { ArekokoDocument, Id } from '../core/types';
import { itemsDirectlyIn } from '../core/places';
import { searchItems } from '../search/search';
import type { AppState } from './store';

export type TutorialCourseId = 'basic' | 'advanced';

export type TutorialEditorTool =
  | 'select'
  | 'splitX'
  | 'splitY'
  | 'markerPoint'
  | 'markerRect'
  | 'outlineEdge'
  | 'outlineStep'
  | 'markerEdge'
  | 'markerStep';

export interface TutorialUiHint {
  /** 配置モードでリストから配置対象が選択され、図面クリック待ちの状態か。 */
  placingTarget: boolean;
  /** クウカン編集画面で現在選択中のツール。 */
  editorTool: TutorialEditorTool;
}

export interface TutorialBaseline {
  roomAId: Id | null;
  tanaA1ItemId: Id | null;
  tanaA1KuukanId: Id | null;
  initialItemCount: number;
  initialRoomAPlacedCount: number;
  initialRoomAAreaCount: number;
  initialRoomAMarkerCount: number;
}

export interface TutorialState {
  course: TutorialCourseId;
  stepIndex: number;
  completed: boolean;
  collapsed: boolean;
  /** 「戻る」直後に既に条件を満たしていても即座に再進行しないための抑止フラグ。 */
  manualHold: boolean;
  baseline: TutorialBaseline;
  uiHint: TutorialUiHint;
  /** チュートリアル起動前に通常文書が開かれていたか（完了カードの文言切替に利用）。 */
  hadPreviousSession: boolean;
}

export interface TutorialStepCopy {
  title: string;
  body: string;
  hint?: string;
}

export interface TutorialStepContext {
  state: AppState;
  tutorial: TutorialState;
  isMobile: boolean;
  searchResultCount: number;
}

export interface TutorialRecoverActions {
  openKuukans(): void;
  openView(kuukanId: Id): void;
  openViewPlacing(kuukanId: Id): void;
  openKuukanEditor(kuukanId: Id): void;
  openSearch(): void;
}

export interface TutorialStepDef {
  id: string;
  shortLabel: string;
  resolveTargetSelector(ctx: TutorialStepContext): string | null;
  resolveCopy(ctx: TutorialStepContext): TutorialStepCopy;
  isCompleted(ctx: TutorialStepContext): boolean;
  isOffTrack(ctx: TutorialStepContext): boolean;
  recover(actions: TutorialRecoverActions, baseline: TutorialBaseline): void;
}

export interface TutorialCourseDef {
  id: TutorialCourseId;
  title: string;
  subtitle: string;
  durationLabel: string;
  summary: string;
  otherCourseId: TutorialCourseId;
  steps: TutorialStepDef[];
}

export function countPlacedItemsInKuukan(doc: ArekokoDocument | null, kuukanId: Id | null): number {
  if (!doc || !kuukanId) return 0;
  const directIds = new Set(itemsDirectlyIn(doc, kuukanId).map((it) => it.id));
  return doc.drawing.items.filter((d) => directIds.has(d.item)).length;
}

export function countAreasInKuukan(doc: ArekokoDocument | null, kuukanId: Id | null): number {
  if (!doc || !kuukanId) return 0;
  return doc.membership.areas.filter((a) => a.kuukan === kuukanId).length;
}

export function countMarkersInKuukan(doc: ArekokoDocument | null, kuukanId: Id | null): number {
  if (!doc || !kuukanId) return 0;
  return doc.drawing.markers.filter((m) => m.kuukan === kuukanId).length;
}

export function buildTutorialBaseline(doc: ArekokoDocument): TutorialBaseline {
  const roomA = doc.membership.kuukans.find((k) => k.name === 'Room A');
  const tanaA1Item = doc.membership.items.find((it) => it.name === '棚A1');
  const tanaA1Kuukan = tanaA1Item
    ? doc.membership.kuukans.find((k) => k.owner === tanaA1Item.id)
    : undefined;
  const roomAId = roomA?.id ?? null;
  return {
    roomAId,
    tanaA1ItemId: tanaA1Item?.id ?? null,
    tanaA1KuukanId: tanaA1Kuukan?.id ?? null,
    initialItemCount: doc.membership.items.length,
    initialRoomAPlacedCount: countPlacedItemsInKuukan(doc, roomAId),
    initialRoomAAreaCount: countAreasInKuukan(doc, roomAId),
    initialRoomAMarkerCount: countMarkersInKuukan(doc, roomAId),
  };
}

export function computeSearchResultCount(state: AppState): number {
  if (!state.doc || state.screen !== 'search') return 0;
  return searchItems(state.doc, state.query).length;
}

const BASIC_STEPS: TutorialStepDef[] = [
  {
    id: 'basic-open-room',
    shortLabel: 'クウカンを開く',
    resolveTargetSelector: ({ tutorial }) =>
      tutorial.baseline.roomAId ? `[data-tutorial="kuukan-link-${tutorial.baseline.roomAId}"]` : null,
    resolveCopy: () => ({
      title: 'クウカンを開いてみる',
      body: '一覧の「Room A」の名前を押すと、部屋の配置図とモノの一覧が開きます。',
    }),
    isCompleted: ({ state, tutorial }) =>
      state.screen === 'view' && state.view?.kuukan === tutorial.baseline.roomAId,
    isOffTrack: ({ state }) => state.screen !== 'kuukans',
    recover: (actions) => actions.openKuukans(),
  },
  {
    id: 'basic-filter-area',
    shortLabel: 'エリアで絞り込む',
    resolveTargetSelector: ({ isMobile }) =>
      isMobile ? '[data-tutorial="view-canvas"]' : '[data-tutorial="view-area-any"]',
    resolveCopy: () => ({
      title: 'エリアでモノを絞り込む',
      body: '配置図の「デスク周り」などのエリアを押すと、その場所のモノだけに絞り込めます。',
    }),
    isCompleted: ({ state, tutorial }) =>
      state.screen === 'view' &&
      state.view?.kuukan === tutorial.baseline.roomAId &&
      state.view.area !== null,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'view' ||
      state.view?.kuukan !== tutorial.baseline.roomAId ||
      Boolean(state.view?.placing),
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openView(baseline.roomAId);
    },
  },
  {
    id: 'basic-open-storage',
    shortLabel: '収納の中を開く',
    resolveTargetSelector: ({ state, tutorial }) => {
      const tanaId = tutorial.baseline.tanaA1ItemId;
      if (!tanaId) return null;
      if (state.detail === tanaId) {
        return '[data-tutorial="detail-open-storage-btn"]';
      }
      return `[data-tutorial="view-storage-open-${tanaId}"], [data-tutorial="view-storage-canvas-${tanaId}"]`;
    },
    resolveCopy: ({ state, tutorial }) => {
      if (state.detail && state.detail === tutorial.baseline.tanaA1ItemId) {
        return {
          title: '詳細の「中を開く」で棚の中へ',
          body: '詳細の下にある「中を開く」を押すと、棚A1の上段・中段・下段を開けます。',
        };
      }
      return {
        title: '収納「棚A1」の中を開いてみる',
        body: '配置図の二重枠「棚A1」か、リスト右端の「開く」を押しましょう。棚の中も段ごとに管理でき、上部の「Room A」を押せば戻れます。',
      };
    },
    isCompleted: ({ state, tutorial }) =>
      state.screen === 'view' && state.view?.kuukan === tutorial.baseline.tanaA1KuukanId,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'view' ||
      state.view?.kuukan !== tutorial.baseline.roomAId ||
      Boolean(state.view?.placing),
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openView(baseline.roomAId);
    },
  },
  {
    id: 'basic-add-item',
    shortLabel: 'モノを追加する',
    resolveTargetSelector: () => '[data-tutorial="view-add-item-btn"]',
    resolveCopy: () => ({
      title: 'モノを1つ登録してみる',
      body: '「＋モノを追加」から好きな名前で追加してみましょう。配置図に描かなくても、リストに入れるだけで管理できます。',
    }),
    isCompleted: ({ state, tutorial }) =>
      Boolean(state.doc && state.doc.membership.items.length > tutorial.baseline.initialItemCount),
    isOffTrack: ({ state }) => state.screen !== 'view' || Boolean(state.view?.placing),
    recover: (actions, baseline) => {
      const target = baseline.tanaA1KuukanId ?? baseline.roomAId;
      if (target) actions.openView(target);
    },
  },
  {
    id: 'basic-open-search',
    shortLabel: 'サガシモノを開く',
    resolveTargetSelector: ({ isMobile }) =>
      isMobile ? '[data-tutorial="nav-search-mobile"]' : '[data-tutorial="nav-search-desktop"]',
    resolveCopy: ({ isMobile }) => ({
      title: '「サガシモノ」で全体から探す',
      body: isMobile
        ? '画面下の「サガシモノ」を押しましょう。部屋や箱をまたいで探したり、「期限切れ・間近」「要補充」を一括で確認できます。'
        : '画面上の「サガシモノ」を押しましょう。部屋や箱をまたいで探したり、「期限切れ・間近」「要補充」を一括で確認できます。',
    }),
    isCompleted: ({ state }) => state.screen === 'search',
    isOffTrack: ({ state }) => state.screen === 'start' || state.screen === 'editor',
    recover: (actions) => actions.openSearch(),
  },
  {
    id: 'basic-search-text',
    shortLabel: '名前で逆引き検索',
    resolveTargetSelector: () => '[data-tutorial="search-input"]',
    resolveCopy: ({ state, searchResultCount }) => {
      const hasText = (state.query.text ?? '').trim().length > 0;
      return {
        title: '箱の奥のモノを名前で探す',
        body: '検索欄に漢字で「電池」と入力してみましょう。時計の中や、棚の箱「BOX1」の奥に入れた電池まで一発で見つかります。',
        hint:
          hasText && searchResultCount === 0
            ? '一致するモノがありません。漢字で「電池」と入れるか、絞り込みを「すべて」に戻してください。'
            : undefined,
      };
    },
    isCompleted: ({ state, searchResultCount }) =>
      state.screen === 'search' &&
      (state.query.text ?? '').trim().length > 0 &&
      searchResultCount > 0,
    isOffTrack: ({ state }) => state.screen !== 'search',
    recover: (actions) => actions.openSearch(),
  },
  {
    id: 'basic-show-in-view',
    shortLabel: '置き場へジャンプ',
    resolveTargetSelector: () => '[data-tutorial="search-show-in-view"]',
    resolveCopy: () => ({
      title: '「クウカンで見る」で置き場へ飛ぶ',
      body: '結果の右端にある「クウカンで見る」を押すと、そのモノが入っている場所の画面へ直接ジャンプできます。',
    }),
    isCompleted: ({ state }) => state.screen === 'view' && state.view?.focus !== null,
    isOffTrack: ({ state }) => state.screen !== 'search',
    recover: (actions) => actions.openSearch(),
  },
];

const ADVANCED_STEPS: TutorialStepDef[] = [
  {
    id: 'adv-enter-placing',
    shortLabel: '配置モードに入る',
    resolveTargetSelector: () => '[data-tutorial="view-placing-btn"]',
    resolveCopy: () => ({
      title: '「モノを配置」モードに入る',
      body: 'リストにあるモノの中から、配置図の上でも位置を示したいモノを置いてみましょう。右上の「モノを配置」を押します。',
    }),
    isCompleted: ({ state, tutorial }) =>
      state.screen === 'view' &&
      state.view?.kuukan === tutorial.baseline.roomAId &&
      state.view.placing === true,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'view' || state.view?.kuukan !== tutorial.baseline.roomAId,
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openView(baseline.roomAId);
    },
  },
  {
    id: 'adv-place-item',
    shortLabel: '未配置モノを図に置く',
    resolveTargetSelector: ({ tutorial }) =>
      tutorial.uiHint.placingTarget
        ? '[data-tutorial="view-canvas"]'
        : '[data-tutorial="view-place-item-btn"]',
    resolveCopy: ({ tutorial }) =>
      tutorial.uiHint.placingTarget
        ? {
            title: '配置図の上に置く',
            body: '配置図の上をドラッグすると四角で置けます。点にしたいときは上の「点で配置」を選んでから配置図を押します。',
          }
        : {
            title: '未配置のモノを選ぶ',
            body: 'リストの先頭にあるウェットティッシュなど、未配置のモノの「配置する」を押します。どのモノでもかまいません。',
          },
    isCompleted: ({ state, tutorial }) =>
      countPlacedItemsInKuukan(state.doc, tutorial.baseline.roomAId) >
      tutorial.baseline.initialRoomAPlacedCount,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'view' ||
      state.view?.kuukan !== tutorial.baseline.roomAId ||
      !state.view?.placing,
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openViewPlacing(baseline.roomAId);
    },
  },
  {
    id: 'adv-exit-placing',
    shortLabel: '配置を終了する',
    resolveTargetSelector: () => '[data-tutorial="view-placing-done-btn"]',
    resolveCopy: () => ({
      title: '配置を終了して確認する',
      body: '配置図の上にモノが追加されました。右上の「配置を終了」を押して通常の画面に戻りましょう。',
    }),
    isCompleted: ({ state, tutorial }) =>
      state.screen === 'view' &&
      state.view?.kuukan === tutorial.baseline.roomAId &&
      !state.view.placing,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'view' || state.view?.kuukan !== tutorial.baseline.roomAId,
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openView(baseline.roomAId);
    },
  },
  {
    id: 'adv-open-editor',
    shortLabel: 'クウカン編集を開く',
    resolveTargetSelector: () => '[data-tutorial="view-edit-btn"]',
    resolveCopy: () => ({
      title: '部屋の配置図を編集してみる',
      body: '配置図の右上にある「クウカン編集」を押すと、エリアの仕切りやマーカーを自由に変えられます。',
    }),
    isCompleted: ({ state, tutorial }) =>
      state.screen === 'editor' &&
      state.editor?.kind === 'kuukan' &&
      state.editor.kuukan === tutorial.baseline.roomAId,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'view' ||
      state.view?.kuukan !== tutorial.baseline.roomAId ||
      Boolean(state.view?.placing),
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openView(baseline.roomAId);
    },
  },
  {
    id: 'adv-split-area',
    shortLabel: 'エリアを仕切る',
    resolveTargetSelector: ({ tutorial }) =>
      tutorial.uiHint.editorTool === 'splitX' || tutorial.uiHint.editorTool === 'splitY'
        ? '[data-tutorial="editor-canvas"]'
        : '[data-tutorial="editor-split-tools"]',
    resolveCopy: ({ tutorial }) =>
      tutorial.uiHint.editorTool === 'splitX' || tutorial.uiHint.editorTool === 'splitY'
        ? {
            title: 'エリアを分ける',
            body: '配置図の下側「フリースペース」など、分けたい場所を押しましょう。',
          }
        : {
            title: '仕切り方を選ぶ',
            body: '上の「左右に分ける」または「上下に分ける」を押します。',
          },
    isCompleted: ({ state, tutorial }) =>
      countAreasInKuukan(state.doc, tutorial.baseline.roomAId) >
      tutorial.baseline.initialRoomAAreaCount,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'editor' ||
      state.editor?.kind !== 'kuukan' ||
      state.editor.kuukan !== tutorial.baseline.roomAId,
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openKuukanEditor(baseline.roomAId);
    },
  },
  {
    id: 'adv-place-marker',
    shortLabel: 'マーカーを置く',
    resolveTargetSelector: ({ tutorial }) =>
      tutorial.uiHint.editorTool === 'markerPoint' || tutorial.uiHint.editorTool === 'markerRect'
        ? '[data-tutorial="editor-canvas"]'
        : '[data-tutorial="editor-marker-tools"]',
    resolveCopy: ({ tutorial }) =>
      tutorial.uiHint.editorTool === 'markerPoint' || tutorial.uiHint.editorTool === 'markerRect'
        ? {
            title: '配置図にマーカーを置く',
            body: '配置図の上を押してマーカーを1つ置きましょう。四角マーカーを選んだときはドラッグで描けます。',
          }
        : {
            title: 'マーカーを選ぶ',
            body: '上のバーにある「目印マーカー」から「点マーカー」か「四角マーカー」を選びます。窓やドア、コンセントなどの目印を置けます。',
          },
    isCompleted: ({ state, tutorial }) =>
      countMarkersInKuukan(state.doc, tutorial.baseline.roomAId) >
      tutorial.baseline.initialRoomAMarkerCount,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'editor' ||
      state.editor?.kind !== 'kuukan' ||
      state.editor.kuukan !== tutorial.baseline.roomAId,
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openKuukanEditor(baseline.roomAId);
    },
  },
  {
    id: 'adv-exit-editor',
    shortLabel: '編集を終了する',
    resolveTargetSelector: () => '[data-tutorial="editor-done-btn"]',
    resolveCopy: () => ({
      title: '「編集を終了」して完成図を見る',
      body: '右上の「編集を終了」を押しましょう。新しく仕切ったエリアも、すぐに絞り込みやモノの置き場として使えます。',
    }),
    isCompleted: ({ state, tutorial }) =>
      state.screen === 'view' && state.view?.kuukan === tutorial.baseline.roomAId,
    isOffTrack: ({ state, tutorial }) =>
      state.screen !== 'editor' ||
      state.editor?.kind !== 'kuukan' ||
      state.editor.kuukan !== tutorial.baseline.roomAId,
    recover: (actions, baseline) => {
      if (baseline.roomAId) actions.openKuukanEditor(baseline.roomAId);
    },
  },
];

export const TUTORIAL_COURSES: Record<TutorialCourseId, TutorialCourseDef> = {
  basic: {
    id: 'basic',
    title: '基本編',
    subtitle: 'クウカン・収納・モノの追加・サガシモノ',
    durationLabel: '約90秒・7手順',
    summary: '場所から辿る見方と、名前から逆引きする探し方をひと通り体験します。',
    otherCourseId: 'advanced',
    steps: BASIC_STEPS,
  },
  advanced: {
    id: 'advanced',
    title: '配置図の編集編',
    subtitle: 'モノの配置・エリアの仕切り・マーカー',
    durationLabel: '約90秒・7手順',
    summary: '配置図にモノのマークを置き、部屋の仕切りやマーカーを編集してみます。',
    otherCourseId: 'basic',
    steps: ADVANCED_STEPS,
  },
};

export function getTutorialCourse(course: TutorialCourseId): TutorialCourseDef {
  return TUTORIAL_COURSES[course];
}

export function getCurrentTutorialStep(tutorial: TutorialState): TutorialStepDef | null {
  if (tutorial.completed) return null;
  const course = TUTORIAL_COURSES[tutorial.course];
  return course.steps[tutorial.stepIndex] ?? null;
}
