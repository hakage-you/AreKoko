// アプリの設定（localStorage）。
// 詳細設計UI 2.4、設計 8.7、原則7。

import type { SearchQuery } from '../search/search';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface SearchPreset {
  id: string;
  name: string;
  query: SearchQuery;
}

export interface AiSettings {
  diffPatch: boolean;
  byok: boolean;
  mcp: boolean;
  byokProvider?: 'gemini' | 'openai' | 'anthropic';
  byokApiKey?: string;
  byokModel?: string;
  byokThinking?: '' | 'minimal' | 'low' | 'medium' | 'high';
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  diffPatch: false,
  byok: false,
  mcp: false,
  byokThinking: '',
};

export interface AppSettings {
  autosave: boolean;
  theme?: ThemeMode;
  defaultWarnDays?: number;
  searchPresets?: SearchPreset[];
  ai?: AiSettings;
}

const SETTINGS_KEY = 'arekoko.settings';

export const DEFAULT_SETTINGS: AppSettings = {
  autosave: true,
  theme: 'system',
};

function resolveStorage(storage?: Storage): Storage | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // プライベートブラウジング等で localStorage アクセス自体が拒否される場合
  }
  return null;
}

/**
 * アプリ設定を読み込む。失敗した場合は初期値を返す。
 */
export function loadSettings(storage?: Storage): AppSettings {
  try {
    const s = resolveStorage(storage);
    if (!s) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = s.getItem(SETTINGS_KEY);
    if (!raw) {
      return { ...DEFAULT_SETTINGS };
    }
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.autosave === 'boolean'
    ) {
      const theme: ThemeMode =
        parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
          ? parsed.theme
          : 'system';
      const result: AppSettings = { autosave: parsed.autosave, theme };
      if (
        typeof parsed.defaultWarnDays === 'number' &&
        Number.isInteger(parsed.defaultWarnDays) &&
        parsed.defaultWarnDays >= 1
      ) {
        result.defaultWarnDays = parsed.defaultWarnDays;
      }
      if (Array.isArray(parsed.searchPresets)) {
        const validPresets = parsed.searchPresets.filter(
          (p: unknown): p is SearchPreset =>
            !!p &&
            typeof p === 'object' &&
            typeof (p as SearchPreset).id === 'string' &&
            typeof (p as SearchPreset).name === 'string' &&
            !!(p as SearchPreset).query &&
            typeof (p as SearchPreset).query === 'object',
        );
        if (validPresets.length > 0) {
          result.searchPresets = validPresets;
        }
      }
      if (parsed.ai && typeof parsed.ai === 'object') {
        const aiObj = parsed.ai as Record<string, unknown>;
        if (
          typeof aiObj.diffPatch === 'boolean' &&
          typeof aiObj.byok === 'boolean' &&
          typeof aiObj.mcp === 'boolean'
        ) {
          const ai: AiSettings = {
            diffPatch: aiObj.diffPatch,
            byok: aiObj.byok,
            mcp: aiObj.mcp,
          };
          if (
            aiObj.byokProvider === 'gemini' ||
            aiObj.byokProvider === 'openai' ||
            aiObj.byokProvider === 'anthropic'
          ) {
            ai.byokProvider = aiObj.byokProvider;
          }
          if (typeof aiObj.byokApiKey === 'string' && aiObj.byokApiKey.length > 0) {
            ai.byokApiKey = aiObj.byokApiKey;
          }
          if (typeof aiObj.byokModel === 'string' && aiObj.byokModel.length > 0) {
            ai.byokModel = aiObj.byokModel;
          }
          if (
            aiObj.byokThinking === '' ||
            aiObj.byokThinking === 'minimal' ||
            aiObj.byokThinking === 'low' ||
            aiObj.byokThinking === 'medium' ||
            aiObj.byokThinking === 'high'
          ) {
            ai.byokThinking = aiObj.byokThinking;
          }
          result.ai = ai;
        }
      }
      return result;
    }
    return { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * アプリ設定を保存する。失敗しても例外を投げない。
 */
export function saveSettings(s: AppSettings, storage?: Storage): void {
  try {
    const target = resolveStorage(storage);
    if (!target) {
      return;
    }
    target.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // 容量超過やアクセス制限等の失敗時も何もしない
  }
}
