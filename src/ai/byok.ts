// BYOK（ユーザー自身の API キーをブラウザから直接呼び出す）クライアント。
// 外部 SDK に依存せず、標準 fetch のみで Gemini / OpenAI / Anthropic に対応する。

import { formatPlacePath } from '../core/places';
import {
  formatExpiryLabel,
  getEarliestExpiry,
  getExpiryStatus,
  getTotalQty,
  isStockLow,
  summarizeAttention,
} from '../core/stock';
import type { ArekokoDocument } from '../core/types';
import {
  buildExternalAiPrompt,
  parsePatchText,
  type ParsedPatchResult,
} from './patch';

export type ByokProvider = 'gemini' | 'openai' | 'anthropic';

export type ByokThinkingLevel = '' | 'minimal' | 'low' | 'medium' | 'high';

export interface ByokConfig {
  provider: ByokProvider;
  apiKey: string;
  model?: string;
  thinkingLevel?: ByokThinkingLevel;
}

export interface ImageAttachment {
  mimeType: string;
  base64: string;
}

export interface ByokModelInfo {
  id: string;
  label?: string;
  supportsThinking?: boolean;
}

export const ASK_MAX_ITEMS = 300;

function extractProviderErrorDetail(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: string } | string;
      message?: string;
    };
    const msg =
      (typeof parsed.error === 'object' && parsed.error?.message) ||
      (typeof parsed.error === 'string' && parsed.error) ||
      parsed.message;
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim().slice(0, 300);
    }
  } catch {
    // 非 JSON は先頭のみ抜粋
  }
  return trimmed.slice(0, 200);
}

function formatProviderHttpError(
  providerLabel: string,
  status: number,
  body: string,
): string {
  if (status === 503) {
    return `${providerLabel} が一時的に混雑しています (503)。少し時間をおいて再試行するか、設定画面で別のモデルをお試しください。`;
  }
  if (status === 429) {
    return `${providerLabel} の利用上限（レート制限）に達しました (429)。少し時間をおいて再試行してください。`;
  }
  const detail = extractProviderErrorDetail(body);
  if (status === 401 || status === 403) {
    return `${providerLabel} の認証に失敗しました (${status})。設定画面で API キーと権限を確認してください。${detail ? `（${detail}）` : ''}`;
  }
  return `${providerLabel} API エラー (${status})${detail ? `: ${detail}` : ''}`;
}

export async function fetchAvailableModels(
  provider: ByokProvider,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ByokModelInfo[]> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('API キーが設定されていません。');
  }

  if (provider === 'gemini') {
    const list: ByokModelInfo[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 5; page++) {
      const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100${tokenParam}`;
      const res = await fetchImpl(url, { method: 'GET' });
      if (!res.ok) {
        throw new Error(formatProviderHttpError('Gemini', res.status, await res.text()));
      }
      const data = (await res.json()) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
          thinking?: boolean;
        }>;
        nextPageToken?: string;
      };
      for (const m of data.models ?? []) {
        if (!m.name) continue;
        if (
          Array.isArray(m.supportedGenerationMethods) &&
          !m.supportedGenerationMethods.includes('generateContent')
        ) {
          continue;
        }
        const id = m.name.replace(/^models\//, '');
        list.push({
          id,
          ...(m.displayName ? { label: m.displayName } : {}),
          ...(m.thinking === true ? { supportsThinking: true } : {}),
        });
      }
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
    return list;
  }

  if (provider === 'openai') {
    const res = await fetchImpl('https://api.openai.com/v1/models', {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!res.ok) {
      throw new Error(formatProviderHttpError('OpenAI', res.status, await res.text()));
    }
    const data = (await res.json()) as {
      data?: Array<{ id?: string }>;
    };
    const allIds = (data.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => Boolean(id));
    const EXCLUDED_SUBSTRINGS = [
      'embedding',
      'tts',
      'whisper',
      'dall-e',
      'audio',
      'realtime',
      'moderation',
      'transcribe',
      'sora',
      'babbage',
      'davinci',
      'instruct',
      'codex',
      'computer-use',
      'search',
    ];
    const chatIds = allIds.filter((id) => {
      const lower = id.toLowerCase();
      return !EXCLUDED_SUBSTRINGS.some((sub) => lower.includes(sub));
    });
    const selected = (chatIds.length > 0 ? chatIds : allIds).sort();
    return selected.map((id) => ({ id }));
  }

  // Anthropic
  const res = await fetchImpl('https://api.anthropic.com/v1/models', {
    method: 'GET',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
  });
  if (!res.ok) {
    throw new Error(formatProviderHttpError('Anthropic', res.status, await res.text()));
  }
  const data = (await res.json()) as {
    data?: Array<{ id?: string; display_name?: string }>;
  };
  return (data.data ?? [])
    .filter((m): m is { id: string; display_name?: string } => Boolean(m.id))
    .map((m) => ({
      id: m.id,
      ...(m.display_name ? { label: m.display_name } : {}),
    }));
}

async function invokeTextProvider(
  config: ByokConfig,
  prompt: string,
  images: readonly ImageAttachment[],
  expectJson: boolean,
  fetchImpl: typeof fetch,
): Promise<string> {
  const apiKey = config.apiKey.trim();
  if (!apiKey) {
    throw new Error('API キーが設定されていません。設定画面から入力してください。');
  }
  const model = config.model?.trim();
  if (!model) {
    throw new Error('モデルが選択されていません。設定画面でモデルを選択してください。');
  }

  if (config.provider === 'gemini') {
    const parts: Record<string, unknown>[] = [{ text: prompt }];
    for (const img of images) {
      parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig: Record<string, unknown> = {};
    if (expectJson) {
      generationConfig.responseMimeType = 'application/json';
    }
    if (config.thinkingLevel) {
      generationConfig.thinkingConfig = {
        thinkingLevel: config.thinkingLevel.toUpperCase(),
      };
    }
    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    };
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(formatProviderHttpError('Gemini', res.status, await res.text()));
    }
    const data = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const text = data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? '')
      .join('');
    if (!text) throw new Error('Gemini API から空の応答が返りました。');
    return text;
  }

  if (config.provider === 'openai') {
    const content: Record<string, unknown>[] = [{ type: 'text', text: prompt }];
    for (const img of images) {
      content.push({
        type: 'image_url',
        image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
      });
    }
    const body: Record<string, unknown> = {
      model,
      messages: [{ role: 'user', content }],
    };
    const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(formatProviderHttpError('OpenAI', res.status, await res.text()));
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error('OpenAI API から空の応答が返りました。');
    return text;
  }

  // Anthropic
  const content: Record<string, unknown>[] = [];
  for (const img of images) {
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: img.mimeType,
        data: img.base64,
      },
    });
  }
  content.push({ type: 'text', text: prompt });

  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      messages: [{ role: 'user', content }],
    }),
  });
  if (!res.ok) {
    throw new Error(formatProviderHttpError('Anthropic', res.status, await res.text()));
  }
  const data = (await res.json()) as {
    content?: { type?: string; text?: string }[];
  };
  const text = data.content
    ?.filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('');
  if (!text) throw new Error('Anthropic API から空の応答が返りました。');
  return text;
}

/**
 * メモ・画像から差分パッチを生成してパース結果として返す。
 */
export async function callByokForPatch(
  doc: ArekokoDocument,
  config: ByokConfig,
  input: { text: string; images?: ImageAttachment[]; defaultPlaceId?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ParsedPatchResult> {
  const basePrompt = buildExternalAiPrompt(
    doc,
    new Date(),
    input.text,
    input.defaultPlaceId,
  );
  const fullPrompt = `${basePrompt}\n\n【ユーザーからの入力メモ】\n${input.text.trim() || '（添付画像から読み取ってください）'}`;
  const raw = await invokeTextProvider(
    config,
    fullPrompt,
    input.images ?? [],
    true,
    fetchImpl,
  );
  return parsePatchText(doc, raw, input.defaultPlaceId);
}

/**
 * 現在の持ち物・期限・在庫状況をもとに質問へ回答する。
 */
export async function callByokForAsk(
  doc: ArekokoDocument,
  config: ByokConfig,
  question: string,
  opts?: { defaultWarnDays?: number; now?: Date },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const now = opts?.now ?? new Date();
  const warnDays = opts?.defaultWarnDays;
  const summary = summarizeAttention(doc.membership.items, warnDays, now);

  // 期限切れ → 期限間近 → 要補充 → 消耗品・期限管理中 → その他の優先順で並べてから上限件数で切る
  const priorityOf = (it: ArekokoDocument['membership']['items'][number]): number => {
    const exp = getExpiryStatus(it, warnDays, now);
    let score = 0;
    if (exp === 'expired') score += 100;
    else if (exp === 'soon') score += 80;
    if (isStockLow(it)) score += 60;
    if (it.stock?.managed || (it.lots && it.lots.length > 0)) score += 20;
    return score;
  };
  const prioritized = [...doc.membership.items].sort((a, b) => priorityOf(b) - priorityOf(a));

  const itemLines = prioritized.slice(0, ASK_MAX_ITEMS).map((it) => {
    const place = formatPlacePath(doc, it.place) || '未設定';
    const qty = getTotalQty(it);
    const earliest = getEarliestExpiry(it);
    const expStatus = getExpiryStatus(it, warnDays, now);
    const low = isStockLow(it);
    const parts: string[] = [it.name, `置き場:${place}`];
    if (qty !== null) parts.push(`残:${qty}`);
    if (earliest) parts.push(`期限:${formatExpiryLabel(earliest, now)}(${expStatus})`);
    if (low) parts.push('要補充');
    if (it.summary) parts.push(`メモ:${it.summary}`);
    return `- ${parts.join(' / ')}`;
  });

  const prompt = `あなたは家庭内の持ち物・備蓄整理のアシスタントです。以下の持ち物一覧とサマリーのみを根拠に、日本語で簡潔・実用的に回答してください。

【状態サマリー】
登録総数: ${doc.membership.items.length}件（期限切れ: ${summary.expired}件、期限間近: ${summary.soon}件、要補充: ${summary.lowStock}件）

【持ち物一覧（先頭最大${ASK_MAX_ITEMS}件）】
${itemLines.join('\n') || '（登録なし）'}

【質問】
${question.trim()}`;

  return invokeTextProvider(config, prompt, [], false, fetchImpl);
}
