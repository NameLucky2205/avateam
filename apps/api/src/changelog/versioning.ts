import { t } from '@avateam/shared';
// Когда выходит новая версия.
//
// Решение владельца 22.11.2026: номер версии меняется не на каждой выкладке —
// выкладок бывает до десяти в день, — а когда с прошлой версии накопилось
// NEW_PER_VERSION новинок или FIX_PER_VERSION исправлений. Выкладка до порога —
// «обновление» текущей версии: сотрудник видит его в «Что нового», номер прежний.
//
// Номер — MAJOR.MINOR.PATCH. Минор — тема с мерилом (выпуски GitLab «0.1.0 —
// права на сервере» и далее, docs/tracker.md): его поднимают вручную в
// package.json, когда тема закрыта, и сервер выпускает эту версию при первой
// же выкладке. По порогу растёт патч: 0.0.5, 0.0.6…, после темы — 0.1.1, 0.1.2…

/** Сколько новинок накапливается до новой версии. */
export const NEW_PER_VERSION = 5;
/** Сколько исправлений накапливается до новой версии. */
export const FIX_PER_VERSION = 15;

export interface PendingCounts {
  new: number;
  fix: number;
}

type Triple = [number, number, number];

function parseVersion(v: string): Triple {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  if (!m) throw new Error(t('Номер версии «{v0}» — не MAJOR.MINOR.PATCH', { v0: v }));
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Сравнить номера как числа: 0.0.10 новее 0.0.9. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  }
  return 0;
}

function latestOf(versions: readonly string[]): string | null {
  return versions.reduce<string | null>((best, v) => (best === null || compareVersions(v, best) > 0 ? v : best), null);
}

/** Набралась ли порция на новую версию. */
export function portionIsFull(pending: PendingCounts): boolean {
  return pending.new >= NEW_PER_VERSION || pending.fix >= FIX_PER_VERSION;
}

/**
 * Какую версию выпустить сейчас, или null — выкладка остаётся обновлением.
 * base — номер из package.json; issued — уже выпущенные; pending — сколько
 * новинок и исправлений вышло после последней версии.
 */
export function planRelease(input: { base: string; issued: readonly string[]; pending: PendingCounts }): string | null {
  const latest = latestOf(input.issued);
  // Тему подняли вручную — выпускаем именно её, порог не нужен.
  if (!input.issued.includes(input.base) && (latest === null || compareVersions(input.base, latest) > 0)) {
    return input.base;
  }
  if (!portionIsFull(input.pending)) return null;
  const ref = latest !== null && compareVersions(latest, input.base) > 0 ? latest : input.base;
  const [major, minor, refPatch] = parseVersion(ref);
  const patches = input.issued
    .map(parseVersion)
    .filter(([M, m]) => M === major && m === minor)
    .map(([, , p]) => p);
  return `${major}.${minor}.${Math.max(refPatch, ...patches) + 1}`;
}
