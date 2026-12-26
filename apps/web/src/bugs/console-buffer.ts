// Кольцевой буфер последних событий консоли и сетевых запросов для багрепорта (#349):
// при нажатии «Снять баг» разработчик получает хвост логов/ошибок и статусы API за 2 минуты.
// Секреты (токены, пароли, куки, query) вырезаются ДО попадания в память буфера.

import { diagnosticNetworkArea, safeDiagnosticText } from '@avateam/shared';

export interface ConsoleEntry {
  time: string; // ISO
  kind: 'console.log' | 'console.info' | 'console.error' | 'console.warn' | 'window.error' | 'unhandledrejection';
  text: string;
}

export interface NetworkEntry {
  at: number;
  method: string;
  area: string;
  status: number;
  duration: number;
}

const MAX_CONSOLE_ENTRIES = 60;
const MAX_NETWORK_ENTRIES = 30;
const NETWORK_WINDOW_MS = 120_000;

const buffer: ConsoleEntry[] = [];
const netBuffer: NetworkEntry[] = [];

function push(kind: ConsoleEntry['kind'], text: string): void {
  buffer.push({ time: new Date().toISOString(), kind, text: safeDiagnosticText(text) });
  if (buffer.length > MAX_CONSOLE_ENTRIES) buffer.shift();
}

function pushNetwork(method: string, rawUrl: string, status: number, durationMs: number): void {
  let url: URL;
  try { url = new URL(rawUrl, location.href); } catch { return; }
  if (!url.pathname.startsWith('/api/')) return;
  const now = Date.now();
  netBuffer.push({
    at: now,
    method: method.toUpperCase().slice(0, 8),
    area: diagnosticNetworkArea(url.pathname),
    status: Number.isInteger(status) ? status : 0,
    duration: Math.max(0, Math.round(durationMs)),
  });
  while (netBuffer.length > MAX_NETWORK_ENTRIES || (netBuffer[0] && now - netBuffer[0].at > NETWORK_WINDOW_MS)) {
    netBuffer.shift();
  }
}

function stringify(args: unknown[]): string {
  return args
    .map((a) => {
      if (a instanceof Error) return `${a.message}\n${a.stack ?? ''}`;
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    })
    .join(' ');
}

/** Снимок хвоста консоли (копия — буфер продолжает жить своей жизнью). */
export function consoleTail(): ConsoleEntry[] {
  return [...buffer];
}

/** Последние запросы к API за 2 минуты (без query, заголовков и тел). */
export function networkTail(): Array<{ method: string; area: string; status: number; duration: number }> {
  const cutoff = Date.now() - NETWORK_WINDOW_MS;
  return netBuffer
    .filter((entry) => entry.at >= cutoff)
    .map(({ method, area, status, duration }) => ({ method, area, status, duration }));
}

/** Только для тестов: очищает кольцевые буферы. */
export function resetConsoleBufferForTests(): void {
  buffer.length = 0;
  netBuffer.length = 0;
}

let installed = false;

/** Перехват console.{log,info,warn,error}, глобальных ошибок и fetch за последние 2 мин. Идемпотентно. */
export function installConsoleBuffer(): void {
  if (installed) return;
  installed = true;

  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    push('console.error', stringify(args));
    origError(...args);
  };
  const origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    push('console.warn', stringify(args));
    origWarn(...args);
  };
  const origInfo = console.info.bind(console);
  console.info = (...args: unknown[]) => {
    push('console.info', stringify(args));
    origInfo(...args);
  };
  const origLog = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    push('console.log', stringify(args));
    origLog(...args);
  };

  window.addEventListener('error', (e) => {
    push('window.error', `${e.message} @ ${e.filename ?? ''}:${e.lineno ?? 0}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    push('unhandledrejection', r instanceof Error ? `${r.message}\n${r.stack ?? ''}` : String(r));
  });

  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const started = performance.now();
      const rawUrl = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
      const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
      try {
        const res = await origFetch(input, init);
        pushNetwork(method, rawUrl, res.status, performance.now() - started);
        return res;
      } catch (err) {
        pushNetwork(method, rawUrl, 0, performance.now() - started);
        throw err;
      }
    };
  }
}
