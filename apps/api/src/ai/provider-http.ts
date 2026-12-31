// Транспорт HTTP для запросов реестра провайдеров ИИ.
// Вынесен из provider.ts, чтобы тот не превышал лимит длины файла.

import { safeOutboundFetch } from '../security/outbound-http.js';

const REAL_FETCH = new WeakSet<typeof fetch>();
REAL_FETCH.add(globalThis.fetch);

/**
 * Транспорт запросов реестра. В обычной работе это safeOutboundFetch (адрес
 * закреплён за проверенным IP, редиректы не выполняются). В тестах, где шлюз
 * подменён через globalThis.fetch, используется подмена: иначе существующие
 * тесты ассистента ходили бы в сеть мимо своей заглушки. Проверка адреса
 * assertProviderUrlAllowed выполняется до вызова в обоих случаях.
 */
export async function providerHttp(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; allowPrivate?: boolean },
): Promise<{ status: number; ok: boolean; text(): Promise<string>; json(): Promise<unknown> }> {
  const { allowPrivate = false, ...fetchOpts } = options;
  if (process.env.NODE_ENV === 'test' && !REAL_FETCH.has(globalThis.fetch)) {
    const res = await fetch(url, fetchOpts);
    return { status: res.status, ok: res.ok, text: () => res.text(), json: () => res.json() };
  }
  const safe = await safeOutboundFetch(url, { ...fetchOpts, maxResponseBytes: 4_000_000, allowPrivate });
  return { status: safe.status, ok: safe.ok, text: safe.text, json: async () => JSON.parse(await safe.text()) };
}

