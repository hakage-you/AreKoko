// 画面の状態と操作の流れ。詳細設計UI 4.1, 4.3、設計 8章 / 10章。
// Svelte に依存せず、ブラウザのAPIも直接は使わない（差し込み可能）。

import type { ArekokoDocument, Id } from '../core/types';
import type { LoadContext, LoadResult, Refusal, RepairEntry } from '../core/load/index';
import { analyzeDocument } from '../core/load/index';
import { createEmptyDocument } from '../core/document';
import { serializeDocument } from '../core/serialize';
import { History } from '../core/history';
import { OpError } from '../core/ops/common';
import { displayName, formatPlacePath, kuukanOfPlace, isValidLeafArea } from '../core/places';
import { getIndexes } from '../core/indexes';
import { addItem, deleteItems, planDeleteItems } from '../core/ops/items';
import { planRemoveStorage, removeStorage } from '../core/ops/storage';
import { deleteKuukan, planDeleteKuukan } from '../core/ops/kuukans';
import { deleteTag } from '../core/ops/tags';
import { deleteLine, planDeleteLine } from '../core/ops/areas';
import { describeRelocations } from './impact';
import { NIL_ID } from '../core/constants';
import type { OpContext, OpResult } from '../core/ops/common';
import type { FileBackend, FileStat } from '../file/backend';
import { MemoryBackend, openDroppedFile as defaultOpenDroppedFile } from '../file/backend';
import type { SaveStatus, Timers } from '../file/session';
import { DocumentSession } from '../file/session';
import type { RecentEntry } from '../file/recent';
import {
  DEFAULT_AI_SETTINGS,
  type AiSettings,
  type AppSettings,
  type ThemeMode,
} from '../file/settings';
import { addSavedSearch, deleteSavedSearch, pruneQueryForDoc } from '../core/ops/savedSearches';
import { DEFAULT_WARN_DAYS } from '../core/stock';
import { sampleDocument } from '../core/sample';
import {
  buildTutorialBaseline,
  computeSearchResultCount,
  getCurrentTutorialStep,
  getTutorialCourse,
  type TutorialCourseId,
  type TutorialState,
  type TutorialUiHint,
} from './tutorial';
import type { SearchQuery } from '../search/search';
import type { Point } from '../core/types';
import type { Relocation } from '../core/ops/common';
import {
  type Draft,
  type DraftOrigin,
  newDraft,
  templateDraft,
  duplicateDraft,
  storageDraft,
  redrawDraft,
  setDraftOutline,
} from '../editor/draft';
import { type ConfirmMode, planConfirm, confirmDraft as confirmDraftOp } from '../editor/confirm';
import { autoAssignItemPlaces } from '../editor/autoAssign';

export type Screen = 'start' | 'kuukans' | 'view' | 'search' | 'editor' | 'manage' | 'settings';

/** ヘルプの項目（詳細設計 レビュー1 1章）。 */
export type HelpTopic =
  | 'start' | 'kuukans' | 'unset' | 'view' | 'placing' | 'editor' | 'draft' | 'search' | 'manage' | 'settings' | 'words';

/** クウカンビューで開いているもの（詳細設計 段階6 5章）。 */
export interface ViewTarget {
  kuukan: Id;
  /** 選んでいるエリア。 */
  area: Id | null;
  /** 簡易検索の文字。 */
  quick: string;
  /** サガシモノから来たときに強めにハイライトするモノ。 */
  focus: Id | null;
  /** 配置モード。 */
  placing: boolean;
}

/** クウカン編集で開いているもの（詳細設計 段階5 7章）。 */
export type EditorTarget =
  | { kind: 'draft'; draft: Draft; canUndo: boolean; canRedo: boolean }
  | { kind: 'kuukan'; kuukan: Id };
export type Grouping = 'none' | 'category' | 'place' | 'tag';

export type ConfirmDialog = {
  kind: 'confirm';
  title: string;
  message: string;
  details: string[];
  confirmLabel: string;
  danger: boolean;
  onConfirm: () => void;
  /** もう1つの選び方（例：「変えずに出る」）。押されたら閉じて呼ぶ。キャンセルは今までどおり何もしない。 */
  secondary?: { label: string; onSelect: () => void };
};

export type Dialog =
  | { kind: 'repair'; fileName: string; repairs: RepairEntry[] }
  | { kind: 'refused'; fileName: string; reasons: Refusal[] }
  | { kind: 'conflict' }
  | ConfirmDialog;

export interface AppState {
  screen: Screen;
  doc: ArekokoDocument | null;
  fileName: string | null;
  saveStatus: SaveStatus | null;
  dirty: boolean;
  hasBackend: boolean;
  canOverwrite: boolean;
  autosave: boolean;
  canUndo: boolean;
  canRedo: boolean;
  highlights: ReadonlySet<Id>;
  dialog: Dialog | null;
  toast: {
    kind: 'info' | 'error';
    text: string;
    action?: { label: string; onClick: () => void };
  } | null;
  query: SearchQuery;
  grouping: Grouping;
  detail: Id | null;
  selection: ReadonlySet<Id>;
  recent: RecentEntry[];
  supportsOverwrite: boolean;
  theme: ThemeMode;
  defaultWarnDays: number;
  ai: AiSettings;
  editor: EditorTarget | null;     // screen が 'editor' のときだけ
  view: ViewTarget | null;         // screen が 'view' のとき（と、そこから開いたクウカン編集の間）だけ
  help: HelpTopic | null;          // 開いているヘルプ
  tutorialModalOpen: boolean;      // チュートリアルコース選択モーダル
  tutorial: TutorialState | null;  // 実行中のチュートリアル
  isSample: boolean;               // 見本データでお試し中か
  sampleBannerDismissed: boolean;  // 見本ガイドバナーを閉じたか
}

interface SavedTutorialSession {
  session: DocumentSession | null;
  backend: FileBackend | null;
  history: History;
  draftHistory: History;
  editorReturnScreen: Exclude<Screen, 'start' | 'editor'>;
  doc: ArekokoDocument | null;
  fileName: string | null;
  saveStatus: SaveStatus | null;
  dirty: boolean;
  hasBackend: boolean;
  canOverwrite: boolean;
  canUndo: boolean;
  canRedo: boolean;
  screen: Screen;
  view: ViewTarget | null;
  editor: EditorTarget | null;
  detail: Id | null;
  query: SearchQuery;
  grouping: Grouping;
  selection: ReadonlySet<Id>;
  highlights: ReadonlySet<Id>;
  isSample: boolean;
  sampleBannerDismissed: boolean;
}

export interface AppDeps {
  pickFileToOpen(): Promise<{ backend: FileBackend; text: string; stat: FileStat } | null>;
  pickFileToSave(suggestedName: string): Promise<FileBackend | null>;
  openDroppedFile?(dataTransfer: DataTransfer): Promise<{ backend: FileBackend; text: string; stat: FileStat } | null>;
  supportsFileSystemAccess(): boolean;
  listRecent(): Promise<RecentEntry[]>;
  addRecent(backend: FileBackend): Promise<void>;
  openRecent(entry: RecentEntry): Promise<{ backend: FileBackend; text: string; stat: FileStat } | null>;
  removeRecent(entry: RecentEntry): Promise<void>;
  loadSettings(): AppSettings;
  saveSettings(s: AppSettings): void;
  newId(): Id;
  now(): string;
  timers?: Timers;
}

export class AppStore {
  private deps: AppDeps;
  private _state: AppState;
  private listeners: Set<(s: AppState) => void> = new Set();
  private session: DocumentSession | null = null;
  private currentBackend: FileBackend | null = null;
  private unsubscribeSession: (() => void) | null = null;
  private history: History = new History();
  private pendingRepair: { backend: FileBackend; stat: FileStat; doc: ArekokoDocument } | null = null;
  // 下書きは文書の外にあるので、文書とは別の履歴を持つ（E6）
  private draftHistory: History = new History();
  // 下書きを取り消したときに戻る画面
  private editorReturnScreen: Exclude<Screen, 'start' | 'editor'> = 'kuukans';
  // チュートリアル中に一時退避している利用者の文書セッション
  private savedTutorialSession: SavedTutorialSession | null = null;

  constructor(deps: AppDeps) {
    this.deps = deps;
    this._state = {
      screen: 'start',
      doc: null,
      fileName: null,
      saveStatus: null,
      dirty: false,
      hasBackend: false,
      canOverwrite: false,
      autosave: true,
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
      dialog: null,
      toast: null,
      query: {},
      grouping: 'none',
      detail: null,
      selection: new Set(),
      recent: [],
      supportsOverwrite: deps.supportsFileSystemAccess(),
      theme: 'system',
      defaultWarnDays: DEFAULT_WARN_DAYS,
      ai: { ...DEFAULT_AI_SETTINGS },
      editor: null,
      view: null,
      help: null,
      tutorialModalOpen: false,
      tutorial: null,
      isSample: false,
      sampleBannerDismissed: false,
    };
  }

  get state(): AppState {
    return this._state;
  }

  subscribe(run: (s: AppState) => void): () => void {
    this.listeners.add(run);
    run(this._state);
    return () => {
      this.listeners.delete(run);
    };
  }

  private updateState(patch: Partial<AppState>): void {
    this._state = {
      ...this._state,
      ...patch,
    };
    this.evaluateTutorialProgress();
    for (const listener of this.listeners) {
      listener(this._state);
    }
  }

  private evaluateTutorialProgress(): void {
    const tut = this._state.tutorial;
    if (!tut || tut.completed) return;
    const step = getCurrentTutorialStep(tut);
    if (!step) return;
    const searchResultCount = computeSearchResultCount(this._state);
    const done = step.isCompleted({
      state: this._state,
      tutorial: tut,
      isMobile: false,
      searchResultCount,
    });
    if (tut.manualHold) {
      if (!done) {
        this._state = {
          ...this._state,
          tutorial: { ...tut, manualHold: false },
        };
      }
      return;
    }
    if (!done) return;
    const course = getTutorialCourse(tut.course);
    const nextIndex = tut.stepIndex + 1;
    if (nextIndex >= course.steps.length) {
      this._state = {
        ...this._state,
        tutorial: {
          ...tut,
          completed: true,
          collapsed: false,
          manualHold: false,
        },
      };
    } else {
      this._state = {
        ...this._state,
        tutorial: {
          ...tut,
          stepIndex: nextIndex,
          manualHold: false,
          uiHint: {
            placingTarget: false,
            editorTool: this._state.screen === 'editor' ? tut.uiHint.editorTool : 'select',
          },
        },
      };
    }
  }

  private subscribeToSession(): void {
    this.unsubscribeSession?.();
    this.unsubscribeSession =
      this.session?.onChange(() => {
        if (!this.session) return;
        const isConflict = this.session.status === 'conflict';
        let dialog = this._state.dialog;
        if (isConflict) {
          dialog = { kind: 'conflict' };
        } else if (dialog?.kind === 'conflict') {
          dialog = null;
        }
        this.updateState({
          saveStatus: this.session.status,
          dirty: this.session.dirty,
          dialog,
        });
      }) ?? null;
  }

  async init(): Promise<void> {
    const settings = this.deps.loadSettings();
    const theme = settings.theme ?? 'system';
    this.applyTheme(theme);
    let recent: RecentEntry[] = [];
    try {
      recent = await this.deps.listRecent();
    } catch {
      // ignore
    }
    this.updateState({
      autosave: settings.autosave,
      theme,
      defaultWarnDays: settings.defaultWarnDays ?? DEFAULT_WARN_DAYS,
      ai: settings.ai ? { ...settings.ai } : { ...DEFAULT_AI_SETTINGS },
      recent,
      supportsOverwrite: this.deps.supportsFileSystemAccess(),
    });
  }

  async newDocument(): Promise<void> {
    const backend = await this.deps.pickFileToSave('arekoko.json');
    if (!backend) return;

    const doc = createEmptyDocument();
    this.unsubscribeSession?.();
    this.session?.dispose();
    this.currentBackend = backend;

    // 上書きできる保存先なら、空の文書をすぐ書いてから始める（選んだファイルを0バイトのまま残さない）。
    // 書き出ししかできない環境では、最初の保存（書き出し）まで何も書かない。
    let baseline: FileStat | null = null;
    if (backend.canOverwrite) {
      try {
        baseline = await backend.write(serializeDocument(doc));
      } catch {
        this.showToast('error', 'ファイルに書き込めませんでした');
        return;
      }
    }

    this.session = new DocumentSession({
      backend,
      doc,
      baseline,
      autosave: this._state.autosave,
      timers: this.deps.timers,
    });
    this.subscribeToSession();

    this.history.clear();
    this.pendingRepair = null;
    this.updateState({
      screen: 'kuukans',
      view: null,
      doc,
      fileName: backend.name,
      saveStatus: this.session.status,
      dirty: this.session.dirty,
      hasBackend: true,
      canOverwrite: backend.canOverwrite,
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
      dialog: null,
      detail: null,
      selection: new Set(),
      isSample: false,
      sampleBannerDismissed: false,
    });

    await this.deps.addRecent(backend);
  }

  async openSampleDocument(): Promise<void> {
    const doc = sampleDocument(new Date());
    const text = serializeDocument(doc);
    const backend = new MemoryBackend('見本.json', text, false);
    const stat: FileStat = { lastModified: Date.now() };
    await this.processOpenedContent(backend, text, stat, { isSample: true });
  }

  async openFile(): Promise<void> {
    const result = await this.deps.pickFileToOpen();
    if (!result) return;
    await this.processOpenedContent(result.backend, result.text, result.stat);
  }

  async openDroppedFile(dataTransfer: DataTransfer): Promise<void> {
    try {
      const result = this.deps.openDroppedFile
        ? await this.deps.openDroppedFile(dataTransfer)
        : await defaultOpenDroppedFile(dataTransfer);
      if (!result) return;
      await this.processOpenedContent(result.backend, result.text, result.stat);
    } catch {
      this.showToast('error', 'ドロップされたファイルを読み込めませんでした');
    }
  }

  async openRecent(entry: RecentEntry): Promise<void> {
    const result = await this.deps.openRecent(entry);
    if (!result) {
      this.showToast('error', 'ファイルのアクセスが許可されませんでした');
      return;
    }
    await this.processOpenedContent(result.backend, result.text, result.stat);
  }

  async removeRecent(entry: RecentEntry): Promise<void> {
    await this.deps.removeRecent(entry);
    try {
      const recent = await this.deps.listRecent();
      this.updateState({ recent });
    } catch {
      // ignore
    }
  }

  private async processOpenedContent(
    backend: FileBackend,
    text: string,
    stat: FileStat,
    opts?: { isSample?: boolean },
  ): Promise<void> {
    const ctx: LoadContext = {
      newId: () => this.deps.newId(),
      now: () => this.deps.now(),
    };
    const loadResult = analyzeDocument(text, ctx);

    if (loadResult.kind === 'ok') {
      this.discardSavedTutorialSession();
      this.unsubscribeSession?.();
      this.session?.dispose();
      this.currentBackend = backend;
      this.session = new DocumentSession({
        backend,
        doc: loadResult.doc,
        baseline: stat,
        autosave: this._state.autosave,
        timers: this.deps.timers,
      });
      this.subscribeToSession();
      this.history.clear();
      this.pendingRepair = null;

      this.updateState({
        screen: 'kuukans',
      view: null,
        doc: loadResult.doc,
        fileName: backend.name,
        saveStatus: this.session.status,
        dirty: this.session.dirty,
        hasBackend: true,
        canOverwrite: backend.canOverwrite,
        canUndo: false,
        canRedo: false,
        highlights: new Set(),
        dialog: null,
        detail: null,
        selection: new Set(),
        tutorial: null,
        tutorialModalOpen: Boolean(opts?.isSample),
        isSample: Boolean(opts?.isSample),
        sampleBannerDismissed: false,
      });

      if (!opts?.isSample) {
        await this.deps.addRecent(backend);
      }
    } else if (loadResult.kind === 'repair') {
      this.pendingRepair = { backend, stat, doc: loadResult.doc };
      this.updateState({
        dialog: {
          kind: 'repair',
          fileName: backend.name,
          repairs: loadResult.repairs,
        },
      });
    } else if (loadResult.kind === 'refused') {
      this.pendingRepair = null;
      this.updateState({
        dialog: {
          kind: 'refused',
          fileName: backend.name,
          reasons: loadResult.reasons,
        },
      });
    }
  }

  approveRepair(): void {
    if (!this.pendingRepair) return;
    const { backend, stat, doc } = this.pendingRepair;
    this.pendingRepair = null;

    this.unsubscribeSession?.();
    this.session?.dispose();
    this.currentBackend = backend;
    this.session = new DocumentSession({
      backend,
      doc,
      baseline: stat,
      autosave: this._state.autosave,
      timers: this.deps.timers,
    });
    this.subscribeToSession();

    // 変更ありの状態にするため、作った直後に session.update({ ...doc }) を呼ぶ
    this.session.update({ ...doc });

    this.history.clear();
    this.updateState({
      screen: 'kuukans',
      view: null,
      doc: this.session.doc,
      fileName: backend.name,
      saveStatus: this.session.status,
      dirty: this.session.dirty,
      hasBackend: true,
      canOverwrite: backend.canOverwrite,
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
      dialog: null,
      detail: null,
      selection: new Set(),
    });

    void this.deps.addRecent(backend);
  }

  rejectRepair(): void {
    this.pendingRepair = null;
    this.updateState({ dialog: null });
  }

  apply(op: (doc: ArekokoDocument, ctx: OpContext) => OpResult): OpResult | null {
    if (!this._state.doc || !this.session) return null;
    try {
      return this.runOp(op);
    } catch (err: unknown) {
      if (err instanceof OpError) {
        this.showToast('error', err.message);
        return null;
      }
      throw err;
    }
  }

  /**
   * トーストを出さずに操作を試す。成功すれば apply と同じ（履歴・保存・ハイライト）。
   * 配置モードで、断られた理由を図の上の案内に出すため（詳細設計(シナリオ) 1章）。
   */
  tryApply(op: (doc: ArekokoDocument, ctx: OpContext) => OpResult):
    { ok: true; result: OpResult } | { ok: false; message: string } {
    if (!this._state.doc || !this.session) return { ok: false, message: 'ファイルが開かれていません' };
    try {
      return { ok: true, result: this.runOp(op) };
    } catch (err: unknown) {
      if (err instanceof OpError) return { ok: false, message: err.message };
      throw err;
    }
  }

  /** 操作をかけ、文書が変われば履歴に積んで差し替える。OpError はそのまま投げる。 */
  private runOp(op: (doc: ArekokoDocument, ctx: OpContext) => OpResult): OpResult {
    const doc = this._state.doc!;
    const result = op(doc, this.opContext());
    if (result.doc !== doc) {
      this.history.record(doc);
      this.commitDoc(result.doc, new Set(result.moved));
    }
    return result;
  }

  undo(): void {
    if (this._state.editor?.kind === 'draft') return this.draftUndo();
    if (!this._state.doc) return;
    const prev = this.history.undo(this._state.doc);
    if (prev) this.commitDoc(prev, new Set());
  }

  redo(): void {
    if (this._state.editor?.kind === 'draft') return this.draftRedo();
    if (!this._state.doc) return;
    const next = this.history.redo(this._state.doc);
    if (next) this.commitDoc(next, new Set());
  }

  /** 文書を差し替え、セッションへ渡し、消えたモノを詳細と選択から外す。 */
  private commitDoc(doc: ArekokoDocument, highlights: ReadonlySet<Id>): void {
    if (!this.session) return;
    this.session.update(doc);
    const exists = new Set(doc.membership.items.map(it => it.id));
    const detail = this._state.detail !== null && exists.has(this._state.detail) ? this._state.detail : null;
    const selection = new Set([...this._state.selection].filter(id => exists.has(id)));
    const query = pruneQueryForDoc(doc, this._state.query);
    // 編集中のクウカンがなくなったら一覧へ
    const ed = this._state.editor;
    const editorGone = ed?.kind === 'kuukan' && !doc.membership.kuukans.some(k => k.id === ed.kuukan);
    this.updateState({
      ...this.viewAfterChange(doc),
      ...(editorGone ? { screen: 'kuukans' as const, editor: null, view: null } : {}),
      doc,
      query,
      saveStatus: this.session.status,
      dirty: this.session.dirty,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      highlights,
      detail,
      selection,
    });
  }

  /** 文書が変わった後の view。開いているクウカンが消えたら一覧へ、エリアやフォーカスが消えたら外す。 */
  private viewAfterChange(doc: ArekokoDocument): Partial<AppState> {
    const v = this._state.view;
    if (!v) return {};
    if (!doc.membership.kuukans.some(k => k.id === v.kuukan)) {
      return this._state.screen === 'view' ? { screen: 'kuukans', view: null } : { view: null };
    }
    const area = isValidLeafArea(doc, v.kuukan, v.area) ? v.area : null;
    const focus = v.focus !== null && doc.membership.items.some(it => it.id === v.focus) ? v.focus : null;
    // 描画がなくなったら配置モードを終える
    const placing = v.placing && doc.drawing.kuukans.some(d => d.kuukan === v.kuukan);
    if (area === v.area && focus === v.focus && placing === v.placing) return {};
    return { view: { ...v, area, focus, placing } };
  }

  confirm(d: Omit<ConfirmDialog, 'kind'>): void {
    const originalOnConfirm = d.onConfirm;
    const secondary = d.secondary;
    this.updateState({
      dialog: {
        kind: 'confirm',
        ...d,
        onConfirm: () => {
          this.closeDialog();
          originalOnConfirm();
        },
        ...(secondary
          ? {
              secondary: {
                label: secondary.label,
                onSelect: () => {
                  this.closeDialog();
                  secondary.onSelect();
                },
              },
            }
          : {}),
      },
    });
  }

  /** 外での変更のダイアログをもう一度出す（閉じた後に、上部の保存の状態から開く）。 */
  openConflictDialog(): void {
    if (this.session?.status === 'conflict') this.updateState({ dialog: { kind: 'conflict' } });
  }

  closeDialog(): void {
    this.updateState({ dialog: null });
  }

  showToast(
    kind: 'info' | 'error',
    text: string,
    action?: { label: string; onClick: () => void },
  ): void {
    this.updateState({ toast: { kind, text, ...(action ? { action } : {}) } });
  }

  setHighlights(ids: readonly Id[]): void {
    if (!this._state.doc) return;
    const exists = new Set(this._state.doc.membership.items.map((it) => it.id));
    const filtered = new Set(ids.filter((id) => exists.has(id)));
    this.updateState({ highlights: filtered });
  }

  dismissToast(): void {
    this.updateState({ toast: null });
  }

  async save(): Promise<void> {
    if (this._state.tutorial) return;
    if (!this.session) return;
    if (!this.currentBackend) {
      const backend = await this.deps.pickFileToSave(this._state.fileName ?? 'arekoko.json');
      if (!backend) return;
      const stat = await backend.stat();
      this.currentBackend = backend;
      this.session.attach(backend, stat);
      await this.session.save();
      await this.deps.addRecent(backend);
      this.updateState({
        fileName: backend.name,
        hasBackend: true,
        canOverwrite: backend.canOverwrite,
        saveStatus: this.session.status,
        dirty: this.session.dirty,
      });
      return;
    }
    await this.session.save();
  }

  async saveAs(): Promise<void> {
    if (!this.session) return;
    const suggestedName = this._state.fileName ?? 'arekoko.json';
    const backend = await this.deps.pickFileToSave(suggestedName);
    if (!backend) return;
    const stat = await backend.stat();
    this.currentBackend = backend;
    this.session.attach(backend, stat);
    await this.session.save();
    await this.deps.addRecent(backend);
    this.updateState({
      fileName: backend.name,
      hasBackend: true,
      canOverwrite: backend.canOverwrite,
      saveStatus: this.session.status,
      dirty: this.session.dirty,
    });
  }

  async flush(): Promise<void> {
    if (this.session) {
      await this.session.flush();
    }
  }

  setAutosave(on: boolean): void {
    const settings = this.deps.loadSettings();
    this.deps.saveSettings({ ...settings, autosave: on });
    this.session?.setAutosave(on);
    this.updateState({
      autosave: on,
      saveStatus: this.session?.status ?? this._state.saveStatus,
      dirty: this.session?.dirty ?? this._state.dirty,
    });
  }

  setTheme(theme: ThemeMode): void {
    const settings = this.deps.loadSettings();
    this.deps.saveSettings({ ...settings, theme });
    this.applyTheme(theme);
    this.updateState({ theme });
  }

  setDefaultWarnDays(days: number): void {
    if (!Number.isFinite(days)) return;
    const normalized = Math.max(1, Math.min(365, Math.floor(days)));
    const settings = this.deps.loadSettings();
    this.deps.saveSettings({ ...settings, defaultWarnDays: normalized });
    this.updateState({ defaultWarnDays: normalized });
  }

  setAiSettings(ai: AiSettings): void {
    const next: AiSettings = { ...ai };
    const settings = this.deps.loadSettings();
    this.deps.saveSettings({ ...settings, ai: next });
    this.updateState({ ai: next });
  }

  saveSearchPreset(name: string, query: SearchQuery): Id | null {
    const trimmed = name.trim();
    if (!trimmed || !this._state.doc) return null;
    let createdId: Id | null = null;
    this.apply((doc, ctx) => {
      const res = addSavedSearch(doc, { name: trimmed, query }, ctx);
      createdId = res.created[0] ?? null;
      return res;
    });
    if (createdId) {
      this.showToast('info', `検索条件「${trimmed}」を保存しました`);
    }
    return createdId;
  }

  deleteSearchPreset(id: string): void {
    if (!this._state.doc) return;
    if (!(this._state.doc.savedSearches ?? []).some((s) => s.id === id)) return;
    this.apply((doc) => deleteSavedSearch(doc, id));
  }

  openAttentionInSearch(mode: 'expiring' | 'low'): void {
    this.setQuery(
      mode === 'expiring'
        ? { expiry: 'expired-or-soon', sort: 'expiry-asc' }
        : { stock: 'low', sort: 'qty-asc' },
    );
    this.setScreen('search');
  }

  private applyTheme(theme: ThemeMode): void {
    if (typeof document !== 'undefined') {
      if (theme === 'system') {
        delete document.documentElement.dataset.theme;
      } else {
        document.documentElement.dataset.theme = theme;
      }
    }
  }

  async resolveConflict(choice: 'reload' | 'overwrite' | 'saveAs'): Promise<void> {
    if (!this.session) return;
    this.closeDialog();

    if (choice === 'overwrite') {
      await this.session.resolveConflict('overwrite');
      this.updateState({
        saveStatus: this.session.status,
        dirty: this.session.dirty,
      });
      return;
    }

    if (choice === 'saveAs') {
      await this.saveAs();
      return;
    }

    if (choice === 'reload') {
      const result = await this.session.resolveConflict('reload');
      const ctx: LoadContext = {
        newId: () => this.deps.newId(),
        now: () => this.deps.now(),
      };
      const loadResult = analyzeDocument(result.text, ctx);

      if (loadResult.kind === 'ok') {
        this.session.reset(loadResult.doc, result);
        this.history.clear();
        this.updateState({
          ...this.viewAfterChange(loadResult.doc),
          doc: loadResult.doc,
          saveStatus: this.session.status,
          dirty: this.session.dirty,
          canUndo: false,
          canRedo: false,
          highlights: new Set(),
        });
      } else if (loadResult.kind === 'repair') {
        this.session.reset(loadResult.doc, result);
        this.session.update({ ...loadResult.doc });
        this.history.clear();
        this.showToast('info', '外部での変更を修復して読み込みました');
        this.updateState({
          ...this.viewAfterChange(this.session.doc),
          doc: this.session.doc,
          saveStatus: this.session.status,
          dirty: this.session.dirty,
          canUndo: false,
          canRedo: false,
          highlights: new Set(),
        });
      } else if (loadResult.kind === 'refused') {
        this.showToast('error', '外部で変更されたファイル形式が不正なため、読み込めませんでした');
      }
    }
  }

  /** 最初の画面へ。自動保存の待ちの途中なら、捨てずに書いてから閉じる。 */
  async closeDocument(): Promise<void> {
    if (this._state.tutorial) {
      this.exitTutorial('restore');
      return;
    }
    if (this._state.editor?.kind === 'draft') {
      this.confirmDiscardDraft(() => {
        this.updateState({ editor: null });
        void this.closeDocument();
      });
      return;
    }
    await this.flush();
    if (this._state.dirty) {
      this.confirm({
        title: '変更を保存せずに閉じますか？',
        message: '保存していない変更があります。このまま閉じると変更は失われます。',
        details: [],
        confirmLabel: '閉じる',
        danger: true,
        onConfirm: () => {
          this.doCloseDocument();
        },
      });
      return;
    }
    this.doCloseDocument();
  }

  private doCloseDocument(): void {
    this.unsubscribeSession?.();
    this.unsubscribeSession = null;
    this.session?.dispose();
    this.session = null;
    this.currentBackend = null;
    this.history.clear();
    this.pendingRepair = null;

    this.updateState({
      screen: 'start',
      doc: null,
      fileName: null,
      saveStatus: null,
      dirty: false,
      hasBackend: false,
      canOverwrite: false,
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
      dialog: null,
      toast: null,
      query: {},
      grouping: 'none',
      detail: null,
      selection: new Set(),
      editor: null,
      view: null,
      isSample: false,
      sampleBannerDismissed: false,
    });
    this.draftHistory.clear();

    void this.deps.listRecent().then((recent) => {
      this.updateState({ recent });
    }).catch(() => {
      // ignore
    });
  }

  setScreen(s: Exclude<Screen, 'start' | 'editor'>): void {
    const ed = this._state.editor;
    if (ed?.kind === 'draft') {
      this.confirmDiscardDraft(() => this.doSetScreen(s));
      return;
    }
    if (ed?.kind === 'kuukan' && this.askRelocateBeforeLeaving(ed.kuukan, () => this.doSetScreen(s))) return;
    this.doSetScreen(s);
  }

  private doSetScreen(s: Exclude<Screen, 'start' | 'editor'>): void {
    this.history.clear();
    this.draftHistory.clear();
    const view = s === 'view' ? this.viewAfterReturn() : null;
    this.updateState({
      screen: s === 'view' && !view ? 'kuukans' : s,
      view,
      editor: null,
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
      selection: new Set(),
      detail: null,
    });
  }

  /** クウカン編集から戻るときの view。開いていたクウカンが消えていたら null。 */
  private viewAfterReturn(): ViewTarget | null {
    const v = this._state.view;
    const doc = this._state.doc;
    if (!v || !doc || !doc.membership.kuukans.some(k => k.id === v.kuukan)) return null;
    const next = { ...v, ...(this.viewAfterChange(doc).view ?? {}) };
    return next;
  }

  // ---- ヘルプ（詳細設計 レビュー1 1章） ----

  /** 今の画面に合うヘルプの項目。 */
  helpTopicForScreen(): HelpTopic {
    const st = this._state;
    switch (st.screen) {
      case 'start': return 'start';
      case 'kuukans': return 'kuukans';
      case 'view': return st.view?.kuukan === NIL_ID ? 'unset' : st.view?.placing ? 'placing' : 'view';
      case 'editor': return st.editor?.kind === 'draft' ? 'draft' : 'editor';
      case 'search': return 'search';
      case 'manage': return 'manage';
      case 'settings': return 'settings';
    }
  }

  openHelp(topic?: HelpTopic): void {
    this.updateState({ help: topic ?? this.helpTopicForScreen() });
  }

  closeHelp(): void {
    if (this._state.help !== null) this.updateState({ help: null });
  }

  // ---- クウカンビュー（詳細設計 段階6 5章） ----

  /** クウカンビューを開く。別のクウカンに変わるときは履歴を消す（設計 10章）。 */
  openView(kuukan: Id, opts: { area?: Id | null; quick?: string; focus?: Id | null } = {}): void {
    if (this._state.editor?.kind === 'draft') {
      this.confirmDiscardDraft(() => this.doOpenView(kuukan, opts));
      return;
    }
    this.doOpenView(kuukan, opts);
  }

  private doOpenView(kuukan: Id, opts: { area?: Id | null; quick?: string; focus?: Id | null }): void {
    const doc = this._state.doc;
    if (!doc || !doc.membership.kuukans.some(k => k.id === kuukan)) return;
    const area = opts.area != null && isValidLeafArea(doc, kuukan, opts.area) ? opts.area : null;
    const same = this._state.screen === 'view' && this._state.view?.kuukan === kuukan;
    if (!same) {
      this.history.clear();
      this.draftHistory.clear();
    }
    this.updateState({
      screen: 'view',
      editor: null,
      view: { kuukan, area, quick: opts.quick ?? '', focus: opts.focus ?? null, placing: false },
      detail: null,
      selection: new Set(),
      ...(same ? {} : { canUndo: false, canRedo: false, highlights: new Set() }),
    });
  }

  selectViewArea(area: Id | null): void {
    const v = this._state.view;
    const doc = this._state.doc;
    if (!v || v.area === area) return;
    if (area !== null && doc && !isValidLeafArea(doc, v.kuukan, area)) return;
    this.updateState({ view: { ...v, area } });
  }

  setQuick(text: string): void {
    const v = this._state.view;
    if (!v || v.quick === text) return;
    this.updateState({ view: { ...v, quick: text, focus: null } });
  }

  setPlacing(on: boolean): void {
    const v = this._state.view;
    const doc = this._state.doc;
    if (!v || !doc || v.placing === on) return;
    if (on && !doc.drawing.kuukans.some(d => d.kuukan === v.kuukan)) return;
    this.updateState({
      view: { ...v, placing: on },
      ...(on ? { detail: null } : {}),
    });
  }

  /** 簡易検索の続きをサガシモノで（設計 8.8：文字と置き場を引き継ぐ）。 */
  searchFromView(): void {
    const v = this._state.view;
    if (!v) return;
    const text = v.quick.trim();
    this.setQuery({ ...(text ? { text } : {}), place: v.kuukan });
    this.setScreen('search');
  }

  /** サガシモノの結果からクウカンビューへ（設計 8.8：名前を簡易検索の文字に入れ、そのモノを強めにハイライト）。 */
  showInView(item: Id): void {
    const doc = this._state.doc;
    const it = doc?.membership.items.find(i => i.id === item);
    if (!doc || !it) return;
    const kuukan = kuukanOfPlace(doc, it.place);
    this.openView(kuukan, { area: it.place !== kuukan ? it.place : null, quick: it.name, focus: it.id });
  }

  setQuery(q: SearchQuery): void {
    this.updateState({ query: q });
  }

  setGrouping(g: Grouping): void {
    this.updateState({ grouping: g });
  }

  showDetail(id: Id | null): void {
    this.updateState({ detail: id });
  }

  setSelection(ids: Iterable<Id>): void {
    this.updateState({ selection: new Set(ids) });
  }

  toggleSelection(id: Id): void {
    const next = new Set(this._state.selection);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    this.updateState({ selection: next });
  }

  // ---- クウカン編集（詳細設計 段階5 7章） ----

  /** 下書きを作って、クウカン編集を開く。 */
  openDraft(origin: DraftOrigin, input: { name?: string } = {}): void {
    const doc = this._state.doc;
    if (!doc) return;
    const ctx = this.opContext();
    let draft: Draft;
    try {
      switch (origin.kind) {
        case 'new':
          draft = newDraft({ name: input.name ?? '新しいクウカン' }, ctx);
          break;
        case 'template':
          draft = templateDraft(origin.template, ctx);
          break;
        case 'duplicate':
          draft = duplicateDraft(doc, origin.source, ctx);
          break;
        case 'storage':
          draft = storageDraft(doc, origin.item, ctx);
          break;
        case 'redraw':
          draft = redrawDraft(doc, origin.source, ctx);
          break;
      }
    } catch (err: unknown) {
      if (err instanceof OpError) {
        this.showToast('error', err.message);
        return;
      }
      throw err;
    }
    this.rememberReturnScreen();
    this.history.clear();
    this.draftHistory.clear();
    this.updateState({
      screen: 'editor',
      editor: { kind: 'draft', draft, canUndo: false, canRedo: false },
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
    });
  }

  /** 確定したクウカンの編集を開く。表示するクウカンが変わるので履歴を消す（設計 10章）。 */
  openKuukanEditor(kuukan: Id): void {
    if (!this._state.doc?.membership.kuukans.some(k => k.id === kuukan)) return;
    this.rememberReturnScreen();
    this.history.clear();
    this.draftHistory.clear();
    this.updateState({
      screen: 'editor',
      editor: { kind: 'kuukan', kuukan },
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
    });
  }

  /** クウカン編集から、開いた元の画面へ戻る（下書きなら捨てるか確認し、確定したクウカンならずれのモノの置き場を変えるか聞く。setScreen と同じ）。 */
  leaveEditor(): void {
    this.setScreen(this.editorReturnScreen);
  }

  /**
   * 確定したクウカンの編集を出る前に、描画とずれているモノがあれば、描画に合わせて置き場を変えるかを聞く。聞いたら true。
   * 所属は描画から自動では変わらない（設計 3章 原則2）ので、利用者が選んだときだけ変える。
   * 「編集を終了」でも上のタブでも、どの出方でも聞く（TRS 付録B I-15）。
   */
  private askRelocateBeforeLeaving(kuukan: Id, leave: () => void): boolean {
    const doc = this._state.doc;
    if (!doc) return false;
    const res = autoAssignItemPlaces(doc, kuukan);
    if (res.relocations.length === 0) return false;
    const total = res.relocations.reduce((sum, r) => sum + r.items.length, 0);
    this.confirm({
      title: '配置に合わせて置き場を変えますか？',
      message: `配置の位置と置き場がずれているモノが ${total}件あります。配置に合わせて置き場を変えると、次のように移ります。編集を出た後は「元に戻す」で戻せません。`,
      details: describeRelocations(doc, res.relocations),
      confirmLabel: '置き場を変えて出る',
      danger: false,
      secondary: { label: '変えずに出る', onSelect: leave },
      onConfirm: () => {
        this.apply(() => ({ doc: res.doc, moved: res.relocations.flatMap(r => r.items), created: [] }));
        leave();
      },
    });
    return true;
  }

  /** 下書きの文書に操作をかける。OpError は toast。 */
  draftApply(op: (doc: ArekokoDocument, ctx: OpContext) => OpResult): OpResult | null {
    const ed = this._state.editor;
    if (ed?.kind !== 'draft') return null;
    let result: OpResult;
    try {
      result = op(ed.draft.doc, this.opContext());
    } catch (err: unknown) {
      if (err instanceof OpError) {
        this.showToast('error', err.message);
        return null;
      }
      throw err;
    }
    if (result.doc !== ed.draft.doc) this.commitDraft({ ...ed.draft, doc: result.doc }, true);
    return result;
  }

  /** 下書きの外形を付け替える。仕切りと矛盾すれば受け付けず、理由を出す（E2）。 */
  draftSetOutline(outline: Point[]): boolean {
    const ed = this._state.editor;
    if (ed?.kind !== 'draft') return false;
    return this.draftReplace(setDraftOutline(ed.draft, outline));
  }

  /** 下書きを丸ごと差し替える（外形を付ける・外すなど、draft.ts の関数の結果）。 */
  draftReplace(next: Draft | { error: string }): boolean {
    if (this._state.editor?.kind !== 'draft') return false;
    if ('error' in next) {
      this.showToast('error', next.error);
      return false;
    }
    this.commitDraft(next, true);
    return true;
  }

  draftUndo(): void {
    const ed = this._state.editor;
    if (ed?.kind !== 'draft') return;
    const prev = this.draftHistory.undo(ed.draft.doc);
    if (prev) this.commitDraft({ ...ed.draft, doc: prev }, false);
  }

  draftRedo(): void {
    const ed = this._state.editor;
    if (ed?.kind !== 'draft') return;
    const next = this.draftHistory.redo(ed.draft.doc);
    if (next) this.commitDraft({ ...ed.draft, doc: next }, false);
  }

  planDraftConfirm(mode: ConfirmMode): { removedAreas: Id[]; relocations: Relocation[] } | null {
    const ed = this._state.editor;
    if (ed?.kind !== 'draft' || !this._state.doc) return null;
    return planConfirm(this._state.doc, ed.draft, mode);
  }

  /**
   * 下書きを文書に確定し、確定したクウカンの編集へ移る。
   * 確定は下書きの画面から確定したクウカンの画面へまたぐ操作なので、元に戻すでは取り消せない。
   * 確定した時点で文書の履歴も消す（A-03、TRS 付録B I-06）。
   */
  confirmDraft(mode: ConfirmMode): void {
    const ed = this._state.editor;
    if (ed?.kind !== 'draft') return;
    const draft = ed.draft;
    const result = this.apply((doc, ctx) => confirmDraftOp(doc, draft, mode, ctx));
    if (!result) return;
    const kuukan = result.created[0] ?? draft.kuukan;
    this.draftHistory.clear();
    this.history.clear();
    this.updateState({ screen: 'editor', editor: { kind: 'kuukan', kuukan }, canUndo: false, canRedo: false });
  }

  /** 下書きを捨てて、開いた元の画面へ戻る。 */
  cancelDraft(): void {
    if (this._state.editor?.kind !== 'draft') return;
    this.draftHistory.clear();
    this.updateState({ screen: this.editorReturnScreen, editor: null, canUndo: false, canRedo: false });
  }

  // ---- 利用者の操作（画面の判断をここに集める。詳細設計(シナリオ) 1章） ----

  /**
   * クウカンビューの「＋モノを追加」。置き場は選んでいるエリア、なければ開いているクウカン（V2）。
   * place を渡すと、その置き場に足す（作るときに置き場を選んだとき）。
   */
  addItemInView(name: string, place?: Id): Id | null {
    const v = this._state.view;
    const trimmed = name.trim();
    if (!v || !trimmed) return null;
    const target = place ?? v.area ?? v.kuukan;
    const created = this.apply((doc, ctx) => addItem(doc, { name: trimmed, place: target }, ctx))?.created[0];
    if (created === undefined) return null;
    this.showDetail(created);
    return created;
  }

  /**
   * 1件の削除。ふつうのモノは確認しない（設計 8.4。元に戻すで補う）。
   * 収納のモノは、中のクウカンがなくなり中のモノが移るので、影響を見せて確認する（設計 7.5、TRS 付録B I-17）。
   * 消したら `onDone` を呼ぶ。
   */
  requestDeleteItem(id: Id, onDone?: () => void): void {
    const doc = this._state.doc;
    const it = doc?.membership.items.find(i => i.id === id);
    if (!doc || !it) return;
    const remove = () => {
      this.apply((d, ctx) => deleteItems(d, [id], ctx));
      onDone?.();
    };
    if (!doc.membership.kuukans.some(k => k.owner === id)) {
      remove();
      return;
    }
    const relocations = this.tryPlan(() => planDeleteItems(doc, [id]));
    if (!relocations) return;
    const total = relocations.reduce((sum, r) => sum + r.items.length, 0);
    this.confirm({
      title: 'モノを削除しますか？',
      message: total > 0
        ? `「${it.name}」は収納です。削除すると中のクウカンがなくなり、中のモノ ${total}件は「${formatPlacePath(doc, it.place)}」へ移ります。`
        : `「${it.name}」は収納です。削除すると中のクウカンがなくなります。`,
      details: describeRelocations(doc, relocations),
      confirmLabel: '削除する',
      danger: true,
      onConfirm: remove,
    });
  }

  /** 複数選択のまとめて削除。件数と影響を見せて確認する（設計 8.4）。 */
  requestDeleteSelection(): void {
    const doc = this._state.doc;
    const ids = [...this._state.selection];
    if (!doc || ids.length === 0) return;
    const relocations = this.tryPlan(() => planDeleteItems(doc, ids));
    if (!relocations) return;
    this.confirm({
      title: 'モノを削除しますか？',
      message: `${ids.length}件のモノを削除します。`,
      details: describeRelocations(doc, relocations),
      confirmLabel: '削除する',
      danger: true,
      onConfirm: () => {
        this.apply((d, ctx) => deleteItems(d, ids, ctx));
        this.setSelection([]);
      },
    });
  }

  /** 収納設定の削除。影響を見せて確認する（設計 7.5）。 */
  requestRemoveStorage(item: Id): void {
    const doc = this._state.doc;
    const it = doc?.membership.items.find(i => i.id === item);
    if (!doc || !it) return;
    const relocations = this.tryPlan(() => planRemoveStorage(doc, item));
    if (!relocations) return;
    const total = relocations.reduce((sum, r) => sum + r.items.length, 0);
    this.confirm({
      title: '収納設定を削除しますか？',
      message: `中のクウカンがなくなり、中のモノ ${total}件は「${formatPlacePath(doc, it.place)}」へ移ります。`,
      details: describeRelocations(doc, relocations),
      confirmLabel: '削除する',
      danger: true,
      onConfirm: () => {
        this.apply((d, ctx) => removeStorage(d, item, ctx));
      },
    });
  }

  /** どこにも置かれていないクウカンの削除。影響を見せて確認する（設計 7.8、詳細設計UI 5.3）。 */
  requestDeleteKuukan(kuukan: Id): void {
    const doc = this._state.doc;
    if (!doc) return;
    const relocations = this.tryPlan(() => planDeleteKuukan(doc, kuukan));
    if (!relocations) return;
    this.confirm({
      title: 'クウカンを削除しますか？',
      message: `クウカン「${displayName(doc, kuukan)}」を削除します。中のモノは未設定へ移ります。`,
      details: describeRelocations(doc, relocations),
      confirmLabel: '削除する',
      danger: true,
      onConfirm: () => {
        this.apply((d, ctx) => deleteKuukan(d, kuukan, ctx));
      },
    });
  }

  /** タグの削除。付いている件数を見せて確認する（設計 7.6）。 */
  requestDeleteTag(tag: Id): void {
    const doc = this._state.doc;
    const t = doc?.membership.tags.find(x => x.id === tag);
    if (!doc || !t) return;
    const count = getIndexes(doc).itemsByTag.get(tag)?.length ?? 0;
    this.confirm({
      title: 'タグを削除しますか？',
      message: `タグ「${t.name}」を削除します。付いている ${count}件のモノから外れます。`,
      details: [],
      confirmLabel: '削除する',
      danger: true,
      onConfirm: () => {
        this.apply((d, ctx) => deleteTag(d, tag, ctx));
      },
    });
  }

  /**
   * 仕切りの線を消す。確定したクウカンなら影響を見せて確認し、下書きなら確認せずに消す（詳細設計 段階5 8.4）。
   * from は、エリアの欄から消すか、選んだ線から消すか（確認の文言だけが違う）。message を渡すと確認の本文をそれにする（どの線を消してどこへ統合されるか）。
   */
  requestDeleteLine(node: Id, lineIndex: number, from: 'area' | 'line', onDone?: () => void, message?: string): void {
    const ed = this._state.editor;
    if (!ed) return;
    const op = (d: ArekokoDocument, ctx: OpContext) => deleteLine(d, node, lineIndex, ctx);
    if (ed.kind === 'draft') {
      if (this.draftApply(op)) onDone?.();
      return;
    }
    const doc = this._state.doc;
    if (!doc) return;
    const plan = this.tryPlan(() => planDeleteLine(doc, node, lineIndex));
    if (!plan) return;
    const isKuukan = doc.membership.kuukans.some((k) => k.id === node);
    this.confirm({
      title: '仕切りを削除しますか？',
      message: message ?? (
        from === 'area'
          ? isKuukan
            ? 'クウカン全体を分けている仕切りを削除します。'
            : 'このエリアを分けている仕切りを削除します。'
          : '選択した仕切りを削除します。'),
      details: describeRelocations(doc, plan.relocations),
      confirmLabel: '削除する',
      danger: true,
      onConfirm: () => {
        if (this.apply(op)) onDone?.();
      },
    });
  }

  /** 下書きの確定。置き換えなら、消えるエリアと影響を見せて確認する（設計 8.2）。 */
  requestConfirmDraft(mode: ConfirmMode): void {
    if (this._state.editor?.kind !== 'draft') return;
    if (mode !== 'replace') {
      this.confirmDraft(mode);
      return;
    }
    const doc = this._state.doc;
    if (!doc) return;
    const plan = this.tryPlan(() => this.planDraftConfirm('replace'));
    if (!plan) return;
    this.confirm({
      title: 'クウカンを置き換えますか？',
      message: '元のクウカンをこの下書きの内容で置き換えます。置き換えた後は「元に戻す」で戻せません。',
      details: [
        ...plan.removedAreas.map(a => `消えるエリア: ${displayName(doc, a)}`),
        ...describeRelocations(doc, plan.relocations),
      ],
      confirmLabel: '置き換える',
      danger: true,
      onConfirm: () => this.confirmDraft('replace'),
    });
  }

  /** クウカン編集の操作。下書きなら下書きに、確定したクウカンなら文書にかける。 */
  editorApply(op: (doc: ArekokoDocument, ctx: OpContext) => OpResult): OpResult | null {
    const ed = this._state.editor;
    if (!ed) return null;
    return ed.kind === 'draft' ? this.draftApply(op) : this.apply(op);
  }

  /** 影響の計算（plan〜）。前提を満たさなければトーストを出して null。 */
  private tryPlan<T>(plan: () => T): T | null {
    try {
      return plan();
    } catch (err: unknown) {
      if (err instanceof OpError) {
        this.showToast('error', err.message);
        return null;
      }
      throw err;
    }
  }

  private rememberReturnScreen(): void {
    const s = this._state.screen;
    if (s !== 'editor' && s !== 'start') this.editorReturnScreen = s;
  }

  private commitDraft(draft: Draft, record: boolean): void {
    const ed = this._state.editor;
    if (ed?.kind !== 'draft') return;
    if (record) this.draftHistory.record(ed.draft.doc);
    this.updateState({
      editor: { kind: 'draft', draft, canUndo: this.draftHistory.canUndo, canRedo: this.draftHistory.canRedo },
    });
  }

  private confirmDiscardDraft(then: () => void): void {
    this.confirm({
      title: '下書きを捨てますか？',
      message: '確定していない下書きの内容は失われます。',
      details: [],
      confirmLabel: '捨てる',
      danger: true,
      onConfirm: () => {
        this.draftHistory.clear();
        this.updateState({ editor: null });
        then();
      },
    });
  }

  // ---- チュートリアル ----

  openTutorialModal(): void {
    this.updateState({ tutorialModalOpen: true, help: null });
  }

  dismissSampleBanner(): void {
    this.updateState({ sampleBannerDismissed: true });
  }

  closeTutorialModal(): void {
    if (!this._state.tutorialModalOpen) return;
    this.updateState({ tutorialModalOpen: false });
  }

  async startTutorial(course: TutorialCourseId): Promise<void> {
    // 通常文書を開いている最中なら、保留中の自動保存をフラッシュしたうえでセッションを丸ごと退避する
    if (this._state.doc && !this._state.tutorial && !this.savedTutorialSession) {
      await this.flush();
      this.savedTutorialSession = {
        session: this.session,
        backend: this.currentBackend,
        history: this.history,
        draftHistory: this.draftHistory,
        editorReturnScreen: this.editorReturnScreen,
        doc: this._state.doc,
        fileName: this._state.fileName,
        saveStatus: this._state.saveStatus,
        dirty: this._state.dirty,
        hasBackend: this._state.hasBackend,
        canOverwrite: this._state.canOverwrite,
        canUndo: this._state.canUndo,
        canRedo: this._state.canRedo,
        screen: this._state.screen,
        view: this._state.view ? { ...this._state.view } : null,
        editor: this._state.editor,
        detail: this._state.detail,
        query: { ...this._state.query },
        grouping: this._state.grouping,
        selection: new Set(this._state.selection),
        highlights: new Set(this._state.highlights),
        isSample: this._state.isSample,
        sampleBannerDismissed: this._state.sampleBannerDismissed,
      };
      this.unsubscribeSession?.();
      this.unsubscribeSession = null;
      this.session = null;
      this.currentBackend = null;
      this.history = new History();
      this.draftHistory = new History();
    } else if (this._state.tutorial) {
      // 既にチュートリアル中（別コースへ切り替え等）は現在の見本セッションだけ破棄し、退避セッションは保持
      this.unsubscribeSession?.();
      this.unsubscribeSession = null;
      this.session?.dispose();
      this.session = null;
      this.currentBackend = null;
      this.history = new History();
      this.draftHistory = new History();
    }

    const doc = sampleDocument(new Date());
    const text = serializeDocument(doc);
    const backend = new MemoryBackend('チュートリアル.json', text, false);
    const stat: FileStat = { lastModified: Date.now() };
    this.currentBackend = backend;
    this.session = new DocumentSession({
      backend,
      doc,
      baseline: stat,
      autosave: false,
      timers: this.deps.timers,
    });
    this.subscribeToSession();
    this.pendingRepair = null;

    const baseline = buildTutorialBaseline(doc);
    const tutorial: TutorialState = {
      course,
      stepIndex: 0,
      completed: false,
      collapsed: false,
      manualHold: false,
      baseline,
      uiHint: { placingTarget: false, editorTool: 'select' },
      hadPreviousSession: this.savedTutorialSession !== null,
    };

    const startInRoomA = course === 'advanced' && baseline.roomAId !== null;
    this.editorReturnScreen = startInRoomA ? 'view' : 'kuukans';
    this.updateState({
      screen: startInRoomA ? 'view' : 'kuukans',
      view: startInRoomA
        ? { kuukan: baseline.roomAId!, area: null, quick: '', focus: null, placing: false }
        : null,
      editor: null,
      doc,
      fileName: 'チュートリアル.json',
      saveStatus: this.session.status,
      dirty: false,
      hasBackend: true,
      canOverwrite: false,
      canUndo: false,
      canRedo: false,
      highlights: new Set(),
      dialog: null,
      toast: null,
      query: {},
      grouping: 'none',
      detail: null,
      selection: new Set(),
      help: null,
      tutorialModalOpen: false,
      tutorial,
      isSample: false,
    });
  }

  setTutorialUiHint(partial: Partial<TutorialUiHint>): void {
    const tut = this._state.tutorial;
    if (!tut) return;
    const nextPlacing = partial.placingTarget ?? tut.uiHint.placingTarget;
    const nextTool = partial.editorTool ?? tut.uiHint.editorTool;
    if (nextPlacing === tut.uiHint.placingTarget && nextTool === tut.uiHint.editorTool) return;
    this.updateState({
      tutorial: {
        ...tut,
        uiHint: { placingTarget: nextPlacing, editorTool: nextTool },
      },
    });
  }

  tutorialNextStep(): void {
    const tut = this._state.tutorial;
    if (!tut || tut.completed) return;
    const course = getTutorialCourse(tut.course);
    const nextIndex = tut.stepIndex + 1;
    if (nextIndex >= course.steps.length) {
      this.updateState({
        tutorial: { ...tut, completed: true, collapsed: false, manualHold: false },
      });
    } else {
      this.updateState({
        tutorial: {
          ...tut,
          stepIndex: nextIndex,
          manualHold: false,
          uiHint: {
            placingTarget: false,
            editorTool: this._state.screen === 'editor' ? tut.uiHint.editorTool : 'select',
          },
        },
      });
    }
  }

  tutorialPrevStep(): void {
    const tut = this._state.tutorial;
    if (!tut) return;
    if (tut.completed) {
      const course = getTutorialCourse(tut.course);
      this.updateState({
        tutorial: {
          ...tut,
          completed: false,
          stepIndex: Math.max(0, course.steps.length - 1),
          manualHold: true,
        },
      });
      return;
    }
    if (tut.stepIndex <= 0) return;
    this.updateState({
      tutorial: {
        ...tut,
        stepIndex: tut.stepIndex - 1,
        manualHold: true,
        uiHint: {
          placingTarget: false,
          editorTool: this._state.screen === 'editor' ? tut.uiHint.editorTool : 'select',
        },
      },
    });
  }

  tutorialToggleCollapsed(): void {
    const tut = this._state.tutorial;
    if (!tut) return;
    this.updateState({
      tutorial: { ...tut, collapsed: !tut.collapsed },
    });
  }

  tutorialRecoverStep(): void {
    const tut = this._state.tutorial;
    if (!tut || tut.completed) return;
    const step = getCurrentTutorialStep(tut);
    if (!step) return;
    step.recover(
      {
        openKuukans: () => {
          this.updateState({
            screen: 'kuukans',
            view: null,
            editor: null,
            detail: null,
          });
        },
        openView: (kuukanId) => {
          this.updateState({
            screen: 'view',
            editor: null,
            detail: null,
            view: { kuukan: kuukanId, area: null, quick: '', focus: null, placing: false },
          });
        },
        openViewPlacing: (kuukanId) => {
          this.updateState({
            screen: 'view',
            editor: null,
            detail: null,
            view: { kuukan: kuukanId, area: null, quick: '', focus: null, placing: true },
          });
        },
        openKuukanEditor: (kuukanId) => {
          this.openKuukanEditor(kuukanId);
        },
        openSearch: () => {
          this.updateState({
            screen: 'search',
            editor: null,
            detail: null,
          });
        },
      },
      tut.baseline,
    );
  }

  exitTutorial(mode: 'restore' | 'keep-sample' = 'restore'): void {
    if (!this._state.tutorial) return;

    if (mode === 'keep-sample') {
      this.discardSavedTutorialSession();
      this.updateState({
        fileName: '見本.json',
        tutorial: null,
        tutorialModalOpen: false,
        isSample: true,
        sampleBannerDismissed: true,
      });
      return;
    }

    const saved = this.savedTutorialSession;
    this.savedTutorialSession = null;

    this.unsubscribeSession?.();
    this.unsubscribeSession = null;
    this.session?.dispose();
    this.session = null;
    this.currentBackend = null;

    if (saved) {
      this.session = saved.session;
      this.currentBackend = saved.backend;
      this.history = saved.history;
      this.draftHistory = saved.draftHistory;
      this.editorReturnScreen = saved.editorReturnScreen;
      this.subscribeToSession();
      this.updateState({
        screen: saved.screen,
        doc: saved.doc,
        fileName: saved.fileName,
        saveStatus: saved.session ? saved.session.status : saved.saveStatus,
        dirty: saved.session ? saved.session.dirty : saved.dirty,
        hasBackend: saved.hasBackend,
        canOverwrite: saved.canOverwrite,
        canUndo: saved.canUndo,
        canRedo: saved.canRedo,
        view: saved.view,
        editor: saved.editor,
        detail: saved.detail,
        query: saved.query,
        grouping: saved.grouping,
        selection: saved.selection,
        highlights: saved.highlights,
        dialog: null,
        toast: null,
        help: null,
        tutorial: null,
        tutorialModalOpen: false,
        isSample: saved.isSample,
        sampleBannerDismissed: saved.sampleBannerDismissed,
      });
      return;
    }

    this.updateState({ tutorial: null, tutorialModalOpen: false });
    this.doCloseDocument();
  }

  private discardSavedTutorialSession(): void {
    if (!this.savedTutorialSession) return;
    this.savedTutorialSession.session?.dispose();
    this.savedTutorialSession = null;
  }

  private opContext(): OpContext {
    return { newId: () => this.deps.newId(), now: () => this.deps.now() };
  }
}
