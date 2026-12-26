/**
 * Закрыты ли на этом Node уязвимости из последнего выпуска безопасности
 * Node.js — от 11.11.2026 (#286): HTTP/2 и TLS (CVE-2026-123863…123874),
 * llhttp, undici. Исправлены в 22.23.5, 24.22.3 и 26.13.1; эти же версии
 * включают выпуск от 21.10.2026 (#282). Нечётные ветки (23, 25) и 20.x
 * исправлений не получат. При новом выпуске — поднять пороги здесь, в
 * Dockerfile, .nvmrc и CI-конвейере одним коммитом.
 */
type Version = readonly [number, number, number];

const FIXED_IN: Readonly<Record<number, Version>> = {
  22: [22, 23, 5],
  24: [24, 22, 3],
  26: [26, 13, 1],
};
const NEWEST_KNOWN_MAJOR = 26;

function parse(version: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function atLeast([a, b, c]: Version, [ma, mb, mc]: Version): boolean {
  if (a !== ma) return a > ma;
  if (b !== mb) return b > mb;
  return c >= mc;
}

export function nodeIsPatched(version: string): boolean {
  const v = parse(version);
  if (!v) return false;
  if (v[0] > NEWEST_KNOWN_MAJOR) return true;
  const min = FIXED_IN[v[0]];
  return min != null && atLeast(v, min);
}

export interface RuntimeInfo { node: string; patched: boolean }

export function runtimeInfo(): RuntimeInfo {
  const node = process.versions.node;
  return { node, patched: nodeIsPatched(node) };
}
