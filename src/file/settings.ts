// アプリの設定（localStorage）。
// 詳細設計UI 2.4、設計 8.7、原則7。

import type { SearchQuery } from '../search/search';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface SearchPreset {
  id: string;
  name: string;
  query: SearchQuery;
}

export type ByokProviderId = 'gemini' | 'openai' | 'anthropic';
export type ByokThinkingSetting = '' | 'minimal' | 'low' | 'medium' | 'high';

export interface ByokProviderProfile {
  apiKey?: string;
  model?: string;
  thinking?: ByokThinkingSetting;
}

export interface AiSettings {
  diffPatch: boolean;
  byok: boolean;
  mcp: boolean;
  byokProvider?: ByokProviderId;
  byokApiKey?: string;
  byokModel?: string;
  byokThinking?: ByokThinkingSetting;
  byokProfiles?: Partial<Record<ByokProviderId, ByokProviderProfile>>;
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
          if (aiObj.byokProfiles && typeof aiObj.byokProfiles === 'object') {
            const rawProfiles = aiObj.byokProfiles as Record<string, unknown>;
            const validProfiles: Partial<Record<ByokProviderId, ByokProviderProfile>> = {};
            const providers: ByokProviderId[] = ['gemini', 'openai', 'anthropic'];
            for (const p of providers) {
              const entry = rawProfiles[p];
              if (!entry || typeof entry !== 'object') continue;
              const eObj = entry as Record<string, unknown>;
              const prof: ByokProviderProfile = {};
              if (typeof eObj.apiKey === 'string' && eObj.apiKey.length > 0) {
                prof.apiKey = eObj.apiKey;
              }
              if (typeof eObj.model === 'string' && eObj.model.length > 0) {
                prof.model = eObj.model;
              }
              if (
                eObj.thinking === '' ||
                eObj.thinking === 'minimal' ||
                eObj.thinking === 'low' ||
                eObj.thinking === 'medium' ||
                eObj.thinking === 'high'
              ) {
                prof.thinking = eObj.thinking;
              }
              if (prof.apiKey || prof.model || prof.thinking) {
                validProfiles[p] = prof;
              }
            }
            if (Object.keys(validProfiles).length > 0) {
              ai.byokProfiles = validProfiles;
            }
          }
          // 旧データ移行: byokProfiles がまだ無い場合は現在のアクティブ設定をシードしておく
          const activeProvider: ByokProviderId = ai.byokProvider ?? 'gemini';
          if (
            (!ai.byokProfiles || !ai.byokProfiles[activeProvider]) &&
            (ai.byokApiKey || ai.byokModel || ai.byokThinking)
          ) {
            ai.byokProfiles = {
              ...(ai.byokProfiles ?? {}),
              [activeProvider]: {
                ...(ai.byokApiKey ? { apiKey: ai.byokApiKey } : {}),
                ...(ai.byokModel ? { model: ai.byokModel } : {}),
                ...(ai.byokThinking ? { thinking: ai.byokThinking } : {}),
              },
            };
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
