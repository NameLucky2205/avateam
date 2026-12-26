// «Что нового» для конкретного сотрудника: что он ещё не видел и пора ли
// показать окно само.
//
// Окно всплывает само не чаще раза в AUTO_OPEN_GAP_HOURS и только если есть
// новинка или вышла версия: выкладок бывает до десяти в день, и окно на каждую
// человек закрывал бы по нескольку раз. Одни исправления — тихая отметка у
// пункта меню, без окна (решение владельца 22.11.2026).

import { t } from '@avateam/shared';
import { requestLocale } from '../client-locale.js';
import { pool, type Db } from '../db.js';
import type { Role } from '../auth/sessions.js';
import { LAST_PAST_VERSION, type ChangeKind } from './entries.js';
import { compareVersions } from './versioning.js';

/** Не чаще раза в сутки; 20 часов — чтобы утренний вход на следующий день не попал «рано». */
export const AUTO_OPEN_GAP_HOURS = 20;
/** Сколько последних версий показывает страница «О программе». */
export const HISTORY_RELEASES = 50;

export interface ChangelogViewer {
  userId: number;
  role: Role;
  isStaff: boolean;
}

export interface WhatsNewEntry {
  slug: string;
  section: string;
  kind: ChangeKind;
  text: string;
  deployedAt: string;
  /** Версия, в которую вошла запись; null — обновление после текущей версии. */
  version: string | null;
}

export interface WhatsNewRelease {
  version: string;
  releasedAt: string;
}

export interface WhatsNewState {
  /** Момент, по который показано всё: вернуть в markSeen, чтобы не «увидеть» выложенное позже. */
  asOf: string;
  current: WhatsNewRelease | null;
  /** Версии, вышедшие с прошлого просмотра. */
  newReleases: WhatsNewRelease[];
  /** Невиденные записи. */
  entries: WhatsNewEntry[];
  /** Показать окно само. */
  autoOpen: boolean;
}

export interface ChangelogHistory {
  current: WhatsNewRelease | null;
  releases: (WhatsNewRelease & { entries: WhatsNewEntry[] })[];
  /** Обновления после текущей версии, ещё не вошедшие ни в одну. */
  pending: WhatsNewEntry[];
}

const ENTRY_COLUMNS = `slug, section, kind, text, deployed_at AS "deployedAt", release_version AS "version"`;
/** Запись видна роли: без ограничения или роль в списке. $N — роль. */
const visibleTo = (param: string): string => `(cardinality(roles) = 0 OR ${param} = ANY(roles))`;

const iso = (v: unknown): string => new Date(v as string | Date).toISOString();
const toEntry = (r: Record<string, unknown>): WhatsNewEntry => ({
  slug: String(r.slug), section: String(r.section), kind: r.kind as ChangeKind, text: String(r.text),
  deployedAt: iso(r.deployedAt), version: r.version == null ? null : String(r.version),
});
const toRelease = (r: Record<string, unknown>): WhatsNewRelease => ({ version: String(r.version), releasedAt: iso(r.releasedAt) });

async function currentRelease(db: Db): Promise<WhatsNewRelease | null> {
  const row = (await db.query(
    `SELECT version, released_at AS "releasedAt" FROM app_releases ORDER BY released_at DESC, version DESC LIMIT 1`
  )).rows[0] as Record<string, unknown> | undefined;
  return row ? toRelease(row) : null;
}

interface SeenRow { asOf: string; firstLook: boolean; mayOpen: boolean }

/**
 * asOf — момент последней уже выложенной записи или версии, а не «сейчас».
 * Перенос записей при старте идёт транзакцией, и deployed_at у них — её
 * начало: прочитай мы «сейчас», пока транзакция не закрыта, отметка «видел»
 * встала бы позже ещё не видимых записей, и они пропали бы у этого человека.
 *
 * Отдаётся строкой с микросекундами, и отметка «видел» сравнивается только в
 * базе: Date в JavaScript точен до миллисекунд, и отметка, прошедшая через
 * него, вставала бы чуть РАНЬШЕ записей — окно показывало бы их бесконечно
 * (поймано тестом на живой базе в CI).
 */
const AS_OF_SQL = `to_char(COALESCE(GREATEST(
    (SELECT max(deployed_at) FROM app_changes),
    (SELECT max(released_at) FROM app_releases),
    (SELECT max(published_at) FROM changelog_entries WHERE account_id = (SELECT account_id FROM users WHERE id = $1))
  ), now())
  AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Отметка «видел» этого сотрудника ($N — id) — без выхода в JavaScript. */
const seenAtOf = (param: string): string => `(SELECT changelog_seen_at FROM users WHERE id = ${param})`;
const ACCOUNT_ENTRY_COLUMNS = `slug, section, kind,
  CASE WHEN length(btrim(body)) > 0 THEN title || E'\\n' || body ELSE title END AS text,
  published_at AS "deployedAt", version`;

const CYRILLIC_RE = /[А-Яа-яЁё]/;

/**
 * In non-Russian locales (e.g. EN Community Edition), translate known changelog
 * entries via the i18n catalog and omit untranslated internal Russian notes so
 * English users never see Cyrillic walls in What's New or F1 Help updates.
 */
function localizeEntriesForRequest(entries: WhatsNewEntry[]): WhatsNewEntry[] {
  const locale = requestLocale();
  if (locale === 'ru') return entries;
  const result: WhatsNewEntry[] = [];
  for (const entry of entries) {
    const localizedText = t(entry.text, undefined, locale);
    if (CYRILLIC_RE.test(localizedText)) continue;
    const localizedSection = t(entry.section, undefined, locale);
    result.push({
      ...entry,
      section: CYRILLIC_RE.test(localizedSection) ? entry.section : localizedSection,
      text: localizedText,
    });
  }
  return result;
}

/** Что сотрудник ещё не видел. Клиентам кабинета окно не показывается. */
export async function whatsNew(viewer: ChangelogViewer, db: Db = pool): Promise<WhatsNewState> {
  const seen = (await db.query(
    `SELECT ${AS_OF_SQL} AS "asOf", changelog_seen_at IS NULL AS "firstLook",
            (changelog_shown_at IS NULL OR changelog_shown_at < now() - make_interval(hours => $2)) AS "mayOpen"
       FROM users WHERE id = $1`,
    [viewer.userId, AUTO_OPEN_GAP_HOURS]
  )).rows[0] as SeenRow | undefined;
  const asOf = seen?.asOf ?? new Date().toISOString();
  const current = await currentRelease(db);
  if (!seen || !viewer.isStaff) return { asOf, current, newReleases: [], entries: [], autoOpen: false };

  // Ни разу не смотрел (заведён до окна) — текущая версия и обновления после неё.
  // Версия до окна (0.0.4 и раньше) — уже прошлое, её состав описан задним
  // числом: на свежей базе, пока 0.0.5 не вышла, окно не должно подавать его
  // как новинки (поймано ревью 21.11.2026). Её место — «О программе».
  const currentIsPast = current != null && compareVersions(current.version, LAST_PAST_VERSION) <= 0;
  const firstLookVersion = currentIsPast ? null : current?.version ?? null;
  const appEntries = seen.firstLook
    ? (await db.query(
      `SELECT ${ENTRY_COLUMNS} FROM app_changes
        WHERE (release_version IS NULL OR release_version = $1) AND ${visibleTo('$2')}
        ORDER BY deployed_at DESC, slug`,
      [firstLookVersion, viewer.role]
    )).rows.map(toEntry)
    : (await db.query(
      `SELECT ${ENTRY_COLUMNS} FROM app_changes
        WHERE deployed_at > ${seenAtOf('$1')} AND ${visibleTo('$2')}
        ORDER BY deployed_at DESC, slug`,
      [viewer.userId, viewer.role]
    )).rows.map(toEntry);
  const accountEntries = seen.firstLook
    ? (await db.query(
      `SELECT ${ACCOUNT_ENTRY_COLUMNS} FROM changelog_entries
        WHERE account_id = (SELECT account_id FROM users WHERE id = $1)
        ORDER BY published_at DESC, id DESC LIMIT 50`,
      [viewer.userId],
    )).rows.map(toEntry)
    : (await db.query(
      `SELECT ${ACCOUNT_ENTRY_COLUMNS} FROM changelog_entries
        WHERE account_id = (SELECT account_id FROM users WHERE id = $1)
          AND published_at > ${seenAtOf('$1')}
        ORDER BY published_at DESC, id DESC LIMIT 50`,
      [viewer.userId],
    )).rows.map(toEntry);
  const rawEntries = [...appEntries, ...accountEntries]
    .sort((a, b) => b.deployedAt.localeCompare(a.deployedAt) || a.slug.localeCompare(b.slug));
  const entries = localizeEntriesForRequest(rawEntries);
  const rawNewReleases = seen.firstLook
    ? (current && !currentIsPast ? [current] : [])
    : (await db.query(
      `SELECT version, released_at AS "releasedAt" FROM app_releases
        WHERE released_at > ${seenAtOf('$1')} ORDER BY released_at DESC`,
      [viewer.userId]
    )).rows.map(toRelease);
  const newReleases = requestLocale() === 'ru' || entries.length > 0 ? rawNewReleases : [];
  const worthOpening = entries.some((e) => e.kind === 'new') || newReleases.length > 0;
  return { asOf, current, newReleases, entries, autoOpen: seen.mayOpen && worthOpening };
}

/** Последние версии с их записями и обновления после текущей — для «Все версии». */
export async function changelogHistory(viewer: ChangelogViewer, db: Db = pool): Promise<ChangelogHistory> {
  const current = await currentRelease(db);
  if (!viewer.isStaff) return { current, releases: [], pending: [] };
  const releases = (await db.query(
    `SELECT version, released_at AS "releasedAt" FROM app_releases ORDER BY released_at DESC, version DESC LIMIT $1`,
    [HISTORY_RELEASES]
  )).rows.map(toRelease);
  const appEntries = (await db.query(
    `SELECT ${ENTRY_COLUMNS} FROM app_changes
      WHERE (release_version IS NULL OR release_version = ANY($1::text[])) AND ${visibleTo('$2')}
      ORDER BY deployed_at DESC, slug`,
    [releases.map((r) => r.version), viewer.role]
  )).rows.map(toEntry);
  const accountEntries = (await db.query(
    `SELECT ${ACCOUNT_ENTRY_COLUMNS} FROM changelog_entries
      WHERE account_id = (SELECT account_id FROM users WHERE id = $1)
      ORDER BY published_at DESC, id DESC LIMIT 100`,
    [viewer.userId],
  )).rows.map(toEntry);
  const releaseVersions = new Set(releases.map((r) => r.version));
  const rawEntries = [...appEntries, ...accountEntries]
    .sort((a, b) => b.deployedAt.localeCompare(a.deployedAt) || a.slug.localeCompare(b.slug));
  const entries = localizeEntriesForRequest(rawEntries);
  const mappedReleases = releases.map((r) => ({ ...r, entries: entries.filter((e) => e.version === r.version) }));
  return {
    current,
    releases: requestLocale() === 'ru' ? mappedReleases : mappedReleases.filter((r) => r.entries.length > 0),
    pending: entries.filter((e) => e.version === null || !releaseVersions.has(e.version)),
  };
}

/**
 * Человек посмотрел всё по asOf. Позже, чем «сейчас», отметить нельзя, назад —
 * тоже (две вкладки закрывают окно в разном порядке). shown — окно открылось
 * само: следующее само откроется не раньше чем через AUTO_OPEN_GAP_HOURS.
 * asOf — строка из whatsNew как есть: через Date она потеряла бы микросекунды.
 */
export async function markChangelogSeen(viewer: ChangelogViewer, asOf: string, shown: boolean, db: Db = pool): Promise<void> {
  await db.query(
    `UPDATE users
        SET changelog_seen_at = GREATEST(COALESCE(changelog_seen_at, '-infinity'::timestamptz), LEAST($2::timestamptz, now())),
            changelog_shown_at = CASE WHEN $3 THEN now() ELSE changelog_shown_at END
      WHERE id = $1`,
    [viewer.userId, asOf, shown]
  );
}
