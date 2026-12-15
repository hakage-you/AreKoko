import { describe, expect, it } from 'vitest';
import type { FileBackend, FileStat } from '../../src/file/backend';
import type { RecentEntry } from '../../src/file/recent';
import { DEFAULT_AI_SETTINGS, type AppSettings } from '../../src/file/settings';
import { DEFAULT_WARN_DAYS } from '../../src/core/stock';
import { serializeDocument } from '../../src/core/serialize';
import { createEmptyDocument } from '../../src/core/document';
import { createKuukan } from '../../src/core/ops/kuukans';
import { addItem } from '../../src/core/ops/items';
import { setItemDrawing } from '../../src/core/ops/itemDrawings';
import { splitEven } from '../../src/core/ops/areas';
import { addMarker } from '../../src/core/ops/markers';
import { AppStore, type AppDeps } from '../../src/app/store';
import {
  TUTORIAL_COURSES,
  computeSearchResultCount,
  getCurrentTutorialStep,
} from '../../src/app/tutorial';

class SpyBackend implements FileBackend {
  name: string;
  canOverwrite: boolean;
  text: string;
  lastModified: number;
  writeCount = 0;

  constructor(name: string, text: string, canOverwrite = true) {
    this.name = name;
    this.text = text;
    this.canOverwrite = canOverwrite;
    this.lastModified = 1000;
  }

  async read(): Promise<{ text: string } & FileStat> {
    return { text: this.text, lastModified: this.lastModified };
  }

  async stat(): Promise<FileStat> {
    return { lastModified: this.lastModified };
  }

  async write(text: string): Promise<FileStat> {
    this.writeCount += 1;
    this.text = text;
    this.lastModified += 100;
    return { lastModified: this.lastModified };
  }
}

function createTestStore(backend?: SpyBackend) {
  let seq = 0;
  const recentAdded: string[] = [];
  const deps: AppDeps = {
    async pickFileToOpen() {
      if (!backend) return null;
      return { backend, text: backend.text, stat: { lastModified: backend.lastModified } };
    },
    async pickFileToSave() {
      return null;
    },
    supportsFileSystemAccess: () => true,
    async listRecent(): Promise<RecentEntry[]> {
      return [];
    },
    async addRecent(b: FileBackend) {
      recentAdded.push(b.name);
    },
    async openRecent() {
      return null;
    },
    async removeRecent() {},
    loadSettings(): AppSettings {
      return {
        autosave: false,
        theme: 'system',
        defaultWarnDays: DEFAULT_WARN_DAYS,
        ai: { ...DEFAULT_AI_SETTINGS },
      };
    },
    saveSettings() {},
    newId: () => `01900000-0000-7000-8000-${String(++seq).padStart(12, '0')}`,
    now: () => '2026-12-09T00:00:00.000Z',
  };
  const store = new AppStore(deps);
  return { store, recentAdded };
}

describe('対話型チュートリアル (tutorial.ts / AppStore)', () => {
  it('基本編: 全7ステップが自動完了検知で完走できる', async () => {
    const { store } = createTestStore();
    await store.startTutorial('basic');

    expect(store.state.screen).toBe('kuukans');
    expect(store.state.tutorial?.course).toBe('basic');
    expect(store.state.tutorial?.stepIndex).toBe(0);

    const baseline = store.state.tutorial!.baseline;
    expect(baseline.roomAId).not.toBeNull();
    expect(baseline.tanaA1ItemId).not.toBeNull();
    expect(baseline.tanaA1KuukanId).not.toBeNull();

    // Step 1: Room A を開く
    store.openView(baseline.roomAId!);
    expect(store.state.tutorial?.stepIndex).toBe(1);

    // Step 2: エリアで絞り込む
    const firstArea = store.state.doc!.membership.areas.find(
      (a) => a.kuukan === baseline.roomAId && a.name === 'デスク周り',
    )!;
    store.selectViewArea(firstArea.id);
    expect(store.state.tutorial?.stepIndex).toBe(2);

    // Step 3 異常系確認: 棚A1の詳細ペインを開くと「中を見る」へ追従する
    store.showDetail(baseline.tanaA1ItemId!);
    const step3 = getCurrentTutorialStep(store.state.tutorial!)!;
    const ctx3 = {
      state: store.state,
      tutorial: store.state.tutorial!,
      isMobile: false,
      searchResultCount: 0,
    };
    expect(step3.resolveTargetSelector(ctx3)).toBe('[data-tutorial="detail-open-storage-btn"]');
    expect(step3.resolveCopy(ctx3).title).toContain('中を開く');

    // Step 3 完了: 棚A1を開く
    store.openView(baseline.tanaA1KuukanId!);
    expect(store.state.tutorial?.stepIndex).toBe(3);

    // Step 4: モノを追加
    store.addItemInView('テスト用マグカップ');
    expect(store.state.tutorial?.stepIndex).toBe(4);

    // Step 5: サガシモノを開く
    store.setScreen('search');
    expect(store.state.tutorial?.stepIndex).toBe(5);

    // Step 6 異常系確認: 0件検索では完了せず動的ヒントが出る
    store.setQuery({ text: 'でんち存在しない語' });
    expect(store.state.tutorial?.stepIndex).toBe(5);
    const step6 = getCurrentTutorialStep(store.state.tutorial!)!;
    const copy0 = step6.resolveCopy({
      state: store.state,
      tutorial: store.state.tutorial!,
      isMobile: false,
      searchResultCount: computeSearchResultCount(store.state),
    });
    expect(copy0.hint).toContain('一致するモノがありません');

    // Step 6 完了: 漢字で「電池」を検索
    store.setQuery({ text: '電池' });
    expect(store.state.tutorial?.stepIndex).toBe(6);

    // Step 7: 「クウカンで見る」でジャンプ
    const battery = store.state.doc!.membership.items.find((it) => it.name.includes('電池'))!;
    store.showInView(battery.id);
    expect(store.state.tutorial?.completed).toBe(true);
  });

  it('応用編: 全7ステップが2段階誘導つきで完走し、脱線・スキップ時も復帰できる', async () => {
    const { store } = createTestStore();
    await store.startTutorial('advanced');

    const baseline = store.state.tutorial!.baseline;
    expect(store.state.screen).toBe('view');
    expect(store.state.view?.kuukan).toBe(baseline.roomAId);
    expect(store.state.tutorial?.stepIndex).toBe(0);

    // Step 1: 配置モードに入る
    store.setPlacing(true);
    expect(store.state.tutorial?.stepIndex).toBe(1);

    // Step 2: 2段階誘導（未選択 -> リストボタン、選択後 -> キャンバス）
    const step2 = getCurrentTutorialStep(store.state.tutorial!)!;
    expect(
      step2.resolveTargetSelector({
        state: store.state,
        tutorial: store.state.tutorial!,
        isMobile: false,
        searchResultCount: 0,
      }),
    ).toBe('[data-tutorial="view-place-item-btn"]');

    store.setTutorialUiHint({ placingTarget: true });
    expect(
      step2.resolveTargetSelector({
        state: store.state,
        tutorial: store.state.tutorial!,
        isMobile: false,
        searchResultCount: 0,
      }),
    ).toBe('[data-tutorial="view-canvas"]');

    // 未配置モノ（ウェットティッシュ）を配置して Step 2 完了
    const unplaced = store.state.doc!.membership.items.find((it) => it.name === 'ウェットティッシュ')!;
    store.apply((d, ctx) =>
      setItemDrawing(d, unplaced.id, { shape: { type: 'point', at: [2000, 2000] } }, ctx),
    );
    expect(store.state.tutorial?.stepIndex).toBe(2);

    // Step 3 をスキップして Step 4 へ進んだ場合（配置モード残存） -> offTrack 検知 & 復帰で配置モード解除
    store.tutorialNextStep();
    expect(store.state.tutorial?.stepIndex).toBe(3);
    const step4 = getCurrentTutorialStep(store.state.tutorial!)!;
    expect(
      step4.isOffTrack({
        state: store.state,
        tutorial: store.state.tutorial!,
        isMobile: false,
        searchResultCount: 0,
      }),
    ).toBe(true);
    store.tutorialRecoverStep();
    expect(store.state.view?.placing).toBe(false);
    expect(store.state.screen).toBe('view');

    // Step 4: クウカン編集を開く
    store.openKuukanEditor(baseline.roomAId!);
    expect(store.state.tutorial?.stepIndex).toBe(4);

    // Step 5: 2段階誘導（ツール未選択 -> 分割ツール、splitX選択後 -> キャンバス）
    const step5 = getCurrentTutorialStep(store.state.tutorial!)!;
    expect(
      step5.resolveTargetSelector({
        state: store.state,
        tutorial: store.state.tutorial!,
        isMobile: false,
        searchResultCount: 0,
      }),
    ).toBe('[data-tutorial="editor-split-tools"]');
    store.setTutorialUiHint({ editorTool: 'splitX' });
    expect(
      step5.resolveTargetSelector({
        state: store.state,
        tutorial: store.state.tutorial!,
        isMobile: false,
        searchResultCount: 0,
      }),
    ).toBe('[data-tutorial="editor-canvas"]');

    // フリースペースを分割して Step 5 完了
    const freeArea = store.state.doc!.membership.areas.find((a) => a.name === 'フリースペース')!;
    store.editorApply((d, ctx) => splitEven(d, freeArea.id, 'x', 2, ctx));
    expect(store.state.tutorial?.stepIndex).toBe(5);

    // Step 6: マーカーを追加
    store.setTutorialUiHint({ editorTool: 'markerPoint' });
    store.editorApply((d, ctx) =>
      addMarker(d, baseline.roomAId!, { name: 'コンセント', shape: { type: 'point', at: [5000, 5000] } }, ctx),
    );
    expect(store.state.tutorial?.stepIndex).toBe(6);

    // Step 7: 編集を終了
    store.leaveEditor();
    expect(store.state.tutorial?.completed).toBe(true);
  });

  it('実データ保護 (Charter #1): 編集中ファイルが一時退避され、終了後に完全復元され書き込み0回', async () => {
    const baseDoc = createEmptyDocument();
    const r1 = createKuukan(baseDoc, { name: 'マイ書斎' }, { newId: () => '01900000-0000-7000-8000-0000000000aa', now: () => '2026-12-09T00:00:00.000Z' });
    const myKuukanId = r1.created[0]!;
    const backend = new SpyBackend('my-home.json', serializeDocument(r1.doc), true);

    const { store, recentAdded } = createTestStore(backend);
    await store.init();
    await store.openFile();
    store.openView(myKuukanId);

    // 未保存変更＋Undo履歴を作る
    store.apply((d, ctx) => addItem(d, { name: '大事な契約書', place: myKuukanId }, ctx));
    expect(store.state.dirty).toBe(true);
    expect(store.state.canUndo).toBe(true);
    const writesBefore = backend.writeCount;
    const recentsBefore = recentAdded.length;

    // ヘルプ経由でチュートリアル起動
    await store.startTutorial('basic');
    expect(store.state.fileName).toBe('チュートリアル.json');
    expect(store.state.tutorial?.hadPreviousSession).toBe(true);

    // チュートリアル上で変更・保存呼び出しを行っても実バックエンドへ一切書き込まれない
    store.openView(store.state.tutorial!.baseline.roomAId!);
    store.addItemInView('チュートリアルの一時アイテム');
    await store.save();
    expect(backend.writeCount).toBe(writesBefore);
    expect(recentAdded.length).toBe(recentsBefore);

    // 途中終了すると元の文書・未保存状態・Undo履歴・画面が完全復元される
    store.exitTutorial('restore');
    expect(store.state.tutorial).toBeNull();
    expect(store.state.fileName).toBe('my-home.json');
    expect(store.state.screen).toBe('view');
    expect(store.state.view?.kuukan).toBe(myKuukanId);
    expect(store.state.dirty).toBe(true);
    expect(store.state.canUndo).toBe(true);
    expect(store.state.doc?.membership.items.map((i) => i.name)).toEqual(['大事な契約書']);
    expect(backend.writeCount).toBe(writesBefore);
  });

  it('戻る・折り畳み・このまま見本を触る が破綻なく動作する', async () => {
    const { store } = createTestStore();
    await store.startTutorial('basic');

    // Step 1 -> 2 へ進めてから「戻る」を押しても即座に再進行しない (manualHold)
    store.openView(store.state.tutorial!.baseline.roomAId!);
    expect(store.state.tutorial?.stepIndex).toBe(1);
    store.tutorialPrevStep();
    expect(store.state.tutorial?.stepIndex).toBe(0);
    expect(store.state.tutorial?.manualHold).toBe(true);

    // 折り畳みトグル
    store.tutorialToggleCollapsed();
    expect(store.state.tutorial?.collapsed).toBe(true);
    store.tutorialToggleCollapsed();
    expect(store.state.tutorial?.collapsed).toBe(false);

    // 「このまま見本を自由に触る」でチュートリアル終了後も文書が維持される
    store.exitTutorial('keep-sample');
    expect(store.state.tutorial).toBeNull();
    expect(store.state.fileName).toBe('見本.json');
    expect(store.state.doc).not.toBeNull();
  });

  it('UI規約 (Charter #2): チュートリアル定義文言にカラー絵文字が混入していない', () => {
    const emojiRe = /\p{Extended_Pictographic}/u;
    for (const course of Object.values(TUTORIAL_COURSES)) {
      expect(emojiRe.test(course.title)).toBe(false);
      expect(emojiRe.test(course.subtitle)).toBe(false);
      expect(emojiRe.test(course.summary)).toBe(false);
      for (const step of course.steps) {
        expect(emojiRe.test(step.shortLabel)).toBe(false);
      }
    }
  });
});
